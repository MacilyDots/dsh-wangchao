// @ts-check
// 任期持久化与状态转换执行：写 state.terms + 审计；不新建平行存储。
// 所有转换都经过 canTransition；旧任期写入按 termId/epoch 拒绝。
import {
  normalizeTerm, canTransition, TERM_STATES, TERM_STATE_LABELS,
} from './term-model.mjs';

export const MAX_TERM_AUDIT = 200;

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * @param {{getState:()=>any, persistState:()=>{ok:boolean,error?:string}, now?:()=>number}} deps
 */
export function createTermStore({ getState, persistState, now = Date.now }) {
  if (typeof getState !== 'function' || typeof persistState !== 'function') {
    throw new Error('任期存储依赖不全');
  }
  const state = () => getState();

  /** 把旧结构补齐为任期协议（幂等，不写盘）。 */
  function terms() {
    const list = Array.isArray(state().terms) ? state().terms : [];
    return list.map((t, i) => normalizeTerm(t, { seq: i + 1, epoch: i, now: int(t?.startedAt) ?? now() }));
  }

  function current() {
    const list = terms();
    return list.find((t) => t.state !== 'RETIRED' && t.state !== 'FAILED') ?? list.find((t) => t.endedAt === null) ?? null;
  }

  function list() { return terms(); }

  function history() {
    return terms().filter((t) => t.state === 'RETIRED' || t.state === 'FAILED');
  }

  const auditAppend = (cur, action, detail) => {
    const prev = Array.isArray(state().termAudit) ? state().termAudit : [];
    return [...prev, { at: now(), action, detail: detail ?? null, termIdBy: cur?.id ?? null }].slice(-MAX_TERM_AUDIT);
  };

  function write(nextTerms, auditRecord, prevTerms) {
    const s = state();
    const prevAudit = s.termAudit;
    s.terms = nextTerms;
    if (auditRecord) s.termAudit = auditRecord;
    const w = persistState();
    if (!w.ok) {
      s.terms = prevTerms;
      s.termAudit = prevAudit;
      return { ok: false, error: w.error ?? '任期写入失败' };
    }
    return { ok: true };
  }

  /** 建立首个任期（仅在没有任何任期时允许）。 */
  function begin({ name = null, model = null, provider = null, sessionId = null, authorizationRevision = null, actor = 'user' } = {}) {
    const prev = terms();
    if (prev.length > 0) return { ok: false, code: 'TERM_EXISTS', error: '已有任期，不能重复建立首任' };
    const at = now();
    const t = normalizeTerm({
      id: 'term-1', seq: 1, epoch: 0, name, model, provider, sessionId,
      startedAt: at, state: 'ACTIVE', authorizationRevision,
    }, { seq: 1, epoch: 0, now: at });
    const rec = auditAppend(null, 'begin', `首任 ${t.id}（${t.name}）${actor !== 'user' ? `（${actor}）` : ''}`);
    const w = write([t], rec, prev);
    if (!w.ok) return w;
    return { ok: true, term: t };
  }

  /** 状态迁移（不含新建任期）。 */
  function transition({ to, actor = 'user', reason = null, handoffRef = null, validationRef = null } = {}) {
    const cur = current();
    if (!cur) return { ok: false, code: 'NO_TERM', error: '当前没有有效任期' };
    if (!TERM_STATES.includes(to)) return { ok: false, code: 'BAD_STATE' };
    const check = canTransition({ ...cur, handoffRef: handoffRef ?? cur.handoffRef, validationRef: validationRef ?? cur.validationRef }, to, { actor });
    if (!check.ok) return { ok: false, ...check, error: `不允许从 ${TERM_STATE_LABELS[cur.state]} 迁移到 ${TERM_STATE_LABELS[to] ?? to}` };
    const prev = terms();
    const next = prev.map((t) => (t.id === cur.id ? {
      ...t, state: to, stateAt: now(),
      handoffRef: handoffRef ?? t.handoffRef,
      validationRef: validationRef ?? t.validationRef,
      retireReason: to === 'RETIRED' ? (str(reason) ?? t.retireReason) : t.retireReason,
    } : t));
    const rec = auditAppend(cur, 'transition', `${cur.state}->${to}${reason ? `：${str(reason)}` : ''}${actor !== 'user' ? `（${actor}）` : ''}`);
    const w = write(next, rec, prev);
    if (!w.ok) return w;
    return { ok: true, term: next.find((t) => t.id === cur.id), from: cur.state, to };
  }

  /** 启动交接准备：ACTIVE -> PREPARING，并绑定交接包引用。 */
  function prepare({ actor = 'user', handoffRef = null } = {}) {
    return transition({ to: 'PREPARING', actor, handoffRef });
  }

  /** 继任验收：PREPARING -> VALIDATING；验收通过再 -> SWITCH_READY。 */
  function validate({ actor = 'user', validationRef = null, passed = false } = {}) {
    const cur = current();
    if (!cur) return { ok: false, code: 'NO_TERM' };
    if (cur.state === 'PREPARING') {
      const r = transition({ to: 'VALIDATING', actor });
      if (!r.ok) return r;
    }
    if (!passed) return { ok: false, code: 'VALIDATION_FAILED', error: '继任验收未通过，不能进入等待切换' };
    return transition({ to: 'SWITCH_READY', actor, validationRef });
  }

  /**
   * 正式切换：SWITCH_READY/COMMITTING -> 旧任期 RETIRED + 新任期 ACTIVE。
   * 旧任期写入此后按 termId 拒绝。
   */
  function switchTerm({ actor = 'user', reason = null, newChief = null } = {}) {
    const cur = current();
    if (!cur) return { ok: false, code: 'NO_TERM' };
    if (cur.state !== 'SWITCH_READY' && cur.state !== 'COMMITTING') {
      return { ok: false, code: 'NOT_READY', error: '必须先完成继任验收（SWITCH_READY）' };
    }
    // 入口强校验：没有交接包或验收记录，不得切换。
    if (!str(cur.handoffRef)) return { ok: false, code: 'HANDOFF_REQUIRED', error: '当前任期缺少交接包引用' };
    if (!str(cur.validationRef)) return { ok: false, code: 'VALIDATION_REQUIRED', error: '当前任期缺少验收记录引用' };
    const prev = terms();
    const at = now();
    const seq = Math.max(0, ...prev.map((t) => t.seq)) + 1;
    const epoch = Math.max(0, ...prev.map((t) => t.epoch)) + 1;
    const newTerm = normalizeTerm({
      id: `term-${seq}`,
      seq,
      epoch,
      name: newChief?.name ?? null,
      model: newChief?.model ?? null,
      provider: newChief?.provider ?? null,
      sessionId: newChief?.sessionId ?? null,
      startedAt: at,
      state: 'ACTIVE',
      authorizationRevision: int(newChief?.authorizationRevision),
      previousTermId: cur.id,
    }, { seq, epoch, now: at });
    const next = prev.map((t) => (t.id === cur.id
      ? { ...t, state: 'RETIRED', stateAt: at, endedAt: at, retireReason: str(reason) ?? '换届退休' }
      : t)).concat([newTerm]);
    const rec = auditAppend(cur, 'switch', `retire ${cur.id} -> ${newTerm.id}（${newTerm.name}）`);
    const w = write(next, rec, prev);
    if (!w.ok) return w;
    return { ok: true, retired: next.find((t) => t.id === cur.id), current: newTerm };
  }

  /** 写入门禁：旧任期/过期 epoch 一律拒绝。 */
  function assertCurrent({ termId, epoch } = {}) {
    const cur = current();
    if (!cur) return { ok: false, code: 'NO_TERM' };
    if (str(termId) && termId !== cur.id) return { ok: false, code: 'STALE_TERM', current: cur.id };
    if (int(epoch) !== null && epoch !== cur.epoch) return { ok: false, code: 'STALE_EPOCH', current: cur.epoch };
    if (cur.state !== 'ACTIVE') return { ok: false, code: 'TERM_NOT_ACTIVE', state: cur.state };
    return { ok: true, term: cur };
  }

  function audit() {
    return Array.isArray(state().termAudit) ? state().termAudit.slice() : [];
  }

  return { begin, current, list, history, transition, prepare, validate, switchTerm, assertCurrent, audit };
}
