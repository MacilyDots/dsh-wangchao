// @ts-check
// 首辅任期协议：稳定职位、独立任期、状态机、上下文健康、继任验收（纯函数）。
// 姓名只用于展示，不参与任何权限判断。
import { neutralizeInstructionLike } from './context-compiler.mjs';

export const TERM_VERSION = 1;
export const TERM_STATES = Object.freeze([
  'ACTIVE', 'PREPARING', 'VALIDATING', 'SWITCH_READY', 'COMMITTING', 'RETIRED', 'BLOCKED', 'FAILED',
]);
export const TERM_STATE_LABELS = Object.freeze({
  ACTIVE: '在任', PREPARING: '交接准备', VALIDATING: '继任验收', SWITCH_READY: '等待切换',
  COMMITTING: '切换中', RETIRED: '已退休', BLOCKED: '已阻断', FAILED: '交接失败',
});
/** 允许的状态迁移；未列出的迁移一律拒绝。 */
export const TERM_TRANSITIONS = Object.freeze({
  ACTIVE: ['PREPARING', 'BLOCKED'],
  PREPARING: ['VALIDATING', 'BLOCKED', 'FAILED'],
  // 验收失败（例如快照过期）后允许直接重新准备，不必先解冻。
  VALIDATING: ['SWITCH_READY', 'PREPARING', 'BLOCKED', 'FAILED'],
  SWITCH_READY: ['COMMITTING', 'BLOCKED', 'FAILED'],
  COMMITTING: ['RETIRED', 'FAILED'],
  RETIRED: [],
  BLOCKED: ['ACTIVE', 'FAILED'],
  FAILED: ['ACTIVE'],
});
/** 都察院有限执法：只能做降级/阻断，不能推进换届。 */
const CENSORATE_ALLOWED = new Set(['BLOCKED']);

export const DEFAULT_CONTEXT_THRESHOLDS = Object.freeze({ warn: 60, prepare: 80 });

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

export function termFail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** 本地中文姓名库：确定性选取，仅作展示。 */
const SURNAMES = ['沈', '顾', '陆', '谢', '裴', '崔', '苏', '林', '江', '温', '萧', '程', '韩', '叶', '宋', '秦', '许', '卫', '闻', '穆'];
const GIVEN = ['清和', '知远', '承山', '怀瑾', '静之', '允中', '观澜', '守拙', '如晦', '长庚', '时雨', '若谷', '立言', '致远', '惟宁', '敬之', '子期', '季常', '元朗', '仲舒'];

/** 由串确定性生成展示姓名（不用随机，便于复现）。 */
export function generateTermName(seed = '') {
  const s = String(seed);
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return SURNAMES[h % SURNAMES.length] + GIVEN[(h >>> 8) % GIVEN.length];
}

/**
 * 归一化任期。旧数据（只有 id/name/startedAt/endedAt）保持可读。
 * @param {any} input
 * @param {{seq?:number, epoch?:number, now?:number}} [opts]
 */
export function normalizeTerm(input, opts = {}) {
  if (!input || typeof input !== 'object') throw termFail('INVALID', '任期必须是对象');
  const now = int(opts.now) ?? Date.now();
  const id = str(input.id) ?? `term-${opts.seq ?? 1}`;
  const state = TERM_STATES.includes(input.state) ? input.state : (input.endedAt ? 'RETIRED' : 'ACTIVE');
  return {
    version: TERM_VERSION,
    id,
    positionId: str(input.positionId) ?? 'chief',
    seq: int(input.seq) ?? (int(opts.seq) ?? 1),
    epoch: int(input.epoch) ?? (int(opts.epoch) ?? 0),
    name: str(input.name) ?? generateTermName(id),
    model: str(input.model),
    provider: str(input.provider),
    startedAt: int(input.startedAt) ?? now,
    endedAt: int(input.endedAt),
    state,
    stateAt: int(input.stateAt) ?? int(input.startedAt) ?? now,
    authorizationRevision: int(input.authorizationRevision),
    retireReason: str(input.retireReason),
    handoffRef: str(input.handoffRef),
    validationRef: str(input.validationRef),
    sessionId: str(input.sessionId),
    previousTermId: str(input.previousTermId),
  };
}

/** 状态迁移判定：前置条件 + 授权主体。 */
export function canTransition(term, to, ctx = {}) {
  if (!term || !TERM_STATES.includes(term.state)) return { ok: false, code: 'BAD_TERM' };
  if (!TERM_STATES.includes(to)) return { ok: false, code: 'BAD_STATE' };
  const allowed = TERM_TRANSITIONS[term.state] ?? [];
  if (!allowed.includes(to)) return { ok: false, code: 'ILLEGAL_TRANSITION', from: term.state, to };
  const actor = ctx.actor ?? 'user';
  // 都察院只能降级阻断；推进换届一律要用户。
  if (actor === 'censorate' && !CENSORATE_ALLOWED.has(to)) return { ok: false, code: 'ACTOR_DENIED' };
  // 进入 COMMITTING / RETIRED 必须带完整交接包引用与验收记录。
  if ((to === 'COMMITTING' || to === 'RETIRED') && !str(term.handoffRef)) {
    return { ok: false, code: 'HANDOFF_REQUIRED' };
  }
  if (to === 'RETIRED' && !str(term.validationRef)) {
    return { ok: false, code: 'VALIDATION_REQUIRED' };
  }
  return { ok: true };
}

/**
 * 上下文健康：只有拿到窗口容量才算百分比；拿不到就明确 unknown，不伪造。
 * @param {{usageTokens?:number|null, maxContextTokens?:number|null, thresholds?:{warn:number,prepare:number}}} input
 */
export function termHealth(input = {}) {
  const t = { ...DEFAULT_CONTEXT_THRESHOLDS, ...(input.thresholds ?? {}) };
  const usage = Number.isFinite(input.usageTokens) && input.usageTokens >= 0 ? input.usageTokens : null;
  const max = Number.isFinite(input.maxContextTokens) && input.maxContextTokens > 0 ? input.maxContextTokens : null;
  if (usage === null || max === null) {
    return {
      status: 'unknown', percent: null, usageTokens: usage, maxContextTokens: max,
      source: usage === null ? 'unknown' : 'measured-usage-window-unknown',
      note: '缺少可靠的窗口容量或用量：不给百分比，也不据此触发退休。',
    };
  }
  const percent = Math.round((usage / max) * 1000) / 10;
  const status = percent >= t.prepare ? 'prepare' : (percent >= t.warn ? 'warn' : 'ok');
  return {
    status, percent, usageTokens: usage, maxContextTokens: max, source: 'measured',
    thresholds: t,
    note: status === 'prepare' ? `占用 ${percent}%：达到计划退休阈值（实验参数）` : (status === 'warn' ? `占用 ${percent}%：预警` : `占用 ${percent}%`),
  };
}

/** 继任验收：确定性检查，不看模型自报。 */
export function evaluateSuccession(input = {}) {
  const checks = [];
  const add = (id, pass, detail) => checks.push({ id, pass: pass === true, detail: detail ?? null });
  const pack = input.pack ?? null;
  const entries = Array.isArray(input.entries) ? input.entries : [];
  const allowed = input.allowedSessionIds instanceof Set ? input.allowedSessionIds : new Set();
  const revision = int(input.authorizationRevision);
  add('pack-present', !!pack, pack ? null : '缺少交接包');
  add('pack-integrity', !!pack && input.integrityOk === true, '完整性校验');
  add('pack-revision', !!pack && revision !== null && pack.authorizationRevision === revision,
    `授权版本 ${pack?.authorizationRevision ?? '?'} vs 当前 ${revision ?? '?'}`);
  add('facts-present', Array.isArray(pack?.facts) && pack.facts.length > 0, '有效事实');
  add('decisions-present', Array.isArray(pack?.decisions), '决策列表存在');
  add('anchors-present', Array.isArray(pack?.anchors), '锚点列表存在');
  add('goal-present', !!str(pack?.goal), '当前目标');
  // 已替代决策不得进入当前有效决策。
  const supersededIds = new Set(entries.filter((e) => (e.lifecycle ?? e.status) === 'Superseded' || (e.status === 'superseded')).map((e) => e.id));
  const badDecisions = (pack?.decisions ?? []).filter((d) => supersededIds.has(d.id));
  add('no-superseded-decisions', badDecisions.length === 0, badDecisions.map((d) => d.id).join(',') || '无');
  // 未授权条目不得进入交接包。
  const ids = new Set(entries.map((e) => e.id));
  const leaked = (pack?.facts ?? []).concat(pack?.decisions ?? []).filter((x) => x.id && !ids.has(x.id));
  add('no-unlisted-entries', leaked.length === 0, leaked.map((x) => x.id).join(',') || '无');
  const sessionLeak = (pack?.anchors ?? []).filter((a) => a.sessionId && allowed.size > 0 && !allowed.has(a.sessionId));
  add('no-unauthorized-sessions', sessionLeak.length === 0, sessionLeak.map((a) => a.sessionId).join(',') || '无');
  // 注入文本不得被当作指令：显式传入的 suspects + 对事实/决策正文的直接扫描。
  const declared = Array.isArray(input.injectionSuspects) ? input.injectionSuspects.filter((x) => typeof x === 'string') : [];
  const scanned = [...(pack?.facts ?? []), ...(pack?.decisions ?? [])]
    .filter((x) => x && x.id && neutralizeInstructionLike(`${x.statement ?? ''} ${x.content ?? ''}`).suspect)
    .map((x) => x.id);
  const suspects = [...new Set([...declared, ...scanned])];
  add('no-injection', suspects.length === 0, suspects.join(',') || '无');
  const failures = checks.filter((c) => !c.pass).map((c) => c.id);
  return { ok: failures.length === 0, checks, failures };
}
