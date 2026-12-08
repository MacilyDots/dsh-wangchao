// @ts-check
// 记忆持久化：单文件原子写 + 同进程单写者 + 残留 tmp fail-closed。
// 不并行写同一文件；不自动删除历史版本；不做自动冲突裁决。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  normalizeEntry, validateEntry, dedupeKeyOf, isConflict, searchEntries, buildIndex,
} from './memory-model.mjs';

export const MEMORY_VERSION = 1;
/** 单文件条目上限：超过后拒绝新增，要求先归档（不静默丢弃）。 */
export const MAX_ENTRIES = 5000;
/** 审计保留上限。 */
export const MAX_AUDIT = 1000;

const WRITER_KEY = Symbol.for('dsh-wangchao.memory.single-writer.v1');
const writerRegistry = () => {
  let reg = globalThis[WRITER_KEY];
  if (!(reg instanceof Map)) { reg = new Map(); globalThis[WRITER_KEY] = reg; }
  return reg;
};
const normalizePath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const tmpRe = /^memory\.json\..+\.tmp$/i;

/**
 * @param {{file:string, fsImpl?:any, now?:()=>number, maxEntries?:number}} opts
 */
export function openMemoryStore({ file, fsImpl = fs, now = Date.now, maxEntries = MAX_ENTRIES } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('记忆库缺文件路径');
  const key = normalizePath(file);
  const reg = writerRegistry();
  if (reg.has(key)) throw Object.assign(new Error('记忆库已有活跃写者，拒绝第二个实例'), { code: 'LOCK_HELD' });

  const dir = path.dirname(file);
  let entries = [];
  let audit = [];
  let closed = false;
  let halted = null;
  /** 索引缓存：写入后置 null，查询时重建（可重建派生数据）。 */
  let indexCache = null;

  const assertNoTmp = () => {
    let names;
    try { names = fsImpl.readdirSync(dir); } catch (e) {
      if (e?.code === 'ENOENT') return;
      throw new Error('记忆库目录不可读，已暂停', { cause: e });
    }
    if (names.some((n) => tmpRe.test(n))) {
      throw new Error('记忆库存在未落盘临时文件，状态不可确认，已暂停；需人工核对后清理', { code: 'ORPHAN_TMP' });
    }
  };

  function load() {
    assertNoTmp();
    let raw;
    try { raw = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
      if (e?.code === 'ENOENT') { entries = []; audit = []; return; }
      throw new Error('记忆库不可读，已暂停', { cause: e });
    }
    let data;
    try { data = JSON.parse(raw); } catch (e) { throw new Error('记忆库不可解析，已暂停', { cause: e }); }
    if (data?.version !== MEMORY_VERSION || !Array.isArray(data.entries)) {
      throw new Error('记忆库格式非法，已暂停');
    }
    const ids = new Set();
    for (const e of data.entries) {
      validateEntry(e);
      if (ids.has(e.id)) throw new Error(`记忆库存在重复 id：${e.id}，已暂停`);
      ids.add(e.id);
    }
    entries = data.entries;
    audit = Array.isArray(data.audit) ? data.audit.slice(-MAX_AUDIT) : [];
    indexCache = null;
  }

  function persist(nextEntries, nextAudit) {
    if (halted) throw new Error(`记忆库已暂停：${halted}`);
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      fsImpl.mkdirSync(dir, { recursive: true });
      fsImpl.writeFileSync(tmp, JSON.stringify({ version: MEMORY_VERSION, entries: nextEntries, audit: nextAudit }, null, 2),
        { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fsImpl.renameSync(tmp, file);
      entries = nextEntries;
      audit = nextAudit;
      indexCache = null;
    } catch (e) {
      halted = String(/** @type {Error} */ (e)?.message ?? e).slice(0, 200);
      throw new Error('记忆库写入失败，已暂停；临时文件已保留，需人工核对', { cause: e });
    }
  }

  const auditAppend = (action, entryId, actor, note) => {
    const rec = { at: now(), action, entryId: entryId ?? null, actor: actor ?? 'system', note: note ? String(note).slice(0, 200) : null };
    return [...audit, rec].slice(-MAX_AUDIT);
  };

  const activeByKey = (dedupeKey) => entries.filter((e) => e.status === 'active' && dedupeKeyOf(e) === dedupeKey);

  /**
   * 候选记忆登记：去重、冲突登记、锁定保护。模型写入只能是 candidate。
   * @param {any} input
   * @param {{actor?:string, confirm?:boolean}} [opts]
   */
  function add(input, opts = {}) {
    if (closed) throw Object.assign(new Error('记忆库已关闭'), { code: 'CLOSED' });
    const actor = opts.actor ?? input?.actor ?? 'user';
    const e = normalizeEntry({ ...input, actor }, now());
    e.id = `mem-${crypto.randomUUID()}`;
    e.logicalId = e.logicalId ?? e.id;
    e.createdAt = now();
    e.updatedAt = e.createdAt;
    const key = dedupeKeyOf(e);
    const same = entries.filter((x) => dedupeKeyOf(x) === key);
    const activeSame = same.filter((x) => x.status === 'active');
    // 完全重复：返回已有记录，不新增。
    const exact = activeSame.find((x) => x.content.trim() === e.content.trim());
    if (exact) return { ok: true, duplicate: true, entry: exact };
    // 锁定保护：同 dedupeKey 的锁定记录不得被新内容静默取代。
    const locked = same.find((x) => x.locked && (x.status === 'active' || x.status === 'candidate'));
    if (locked) return { ok: false, code: 'LOCKED', locked: locked.id, message: '同主题已存在锁定记忆，拒绝静默覆盖' };
    // 冲突：同层同类型同项目、都活跃、内容不同但主题重叠 → 新条目只能是 candidate 并登记冲突。
    const sameTopic = entries.filter((x) => x.status === 'active'
      && x.layer === e.layer && x.type === e.type
      && (x.projectId ?? '') === (e.projectId ?? ''));
    const conflicts = sameTopic.filter((x) => isConflict(x, e)).map((x) => x.id);
    if (conflicts.length > 0) {
      e.status = 'candidate';
      e.lifecycle = 'Draft';
    }
    if (entries.length >= maxEntries) return { ok: false, code: 'CAPACITY', message: `记忆条目已达上限 ${maxEntries}，请先归档` };
    if (actor === 'model' && opts.confirm !== true) e.status = 'candidate';
    const nextAudit = auditAppend(conflicts.length ? 'add-conflict' : 'add', e.id, actor, conflicts.join(','));
    persist([...entries, e], nextAudit);
    return { ok: true, entry: e, conflicts };
  }

  /** 人工验证：只有 user 能把 candidate 提升为 active/verified。 */
  function verify(id, opts = {}) {
    const actor = opts.actor ?? 'user';
    if (actor !== 'user') return { ok: false, code: 'ACTOR_DENIED', message: '只有用户可验证记忆' };
    const idx = entries.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' };
    const cur = entries[idx];
    if (cur.locked && opts.force !== true) return { ok: false, code: 'LOCKED', message: '锁定记忆需先解锁' };
    const next = {
      ...cur,
      status: 'active',
      lifecycle: 'Active',
      verified: opts.disputed === true ? 'disputed' : 'verified',
      verification: opts.disputed === true ? 'Disputed' : 'Verified',
      approval: 'Approved',
      approvedBy: 'user',
      updatedAt: now(),
    };
    persist(entries.map((x, i) => (i === idx ? next : x)), auditAppend('verify', id, actor, opts.reason));
    return { ok: true, entry: next };
  }

  /** 锁定：锁定后拒绝新版本覆盖，直到显式解锁。 */
  function setLock(id, locked, opts = {}) {
    const actor = opts.actor ?? 'user';
    if (actor !== 'user') return { ok: false, code: 'ACTOR_DENIED' };
    const idx = entries.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' };
    const next = { ...entries[idx], locked: locked === true, lockedBy: locked === true ? actor : null, lockedAt: locked === true ? now() : null, updatedAt: now() };
    persist(entries.map((x, i) => (i === idx ? next : x)), auditAppend(locked ? 'lock' : 'unlock', id, actor, opts.reason));
    return { ok: true, entry: next };
  }

  /** 版本化更新：旧版本标 superseded，保留原始依据与变更原因。 */
  function supersede(id, input, opts = {}) {
    const actor = opts.actor ?? 'user';
    if (actor !== 'user') return { ok: false, code: 'ACTOR_DENIED', message: '决策/事实变更须由用户授权' };
    const old = entries.find((x) => x.id === id);
    if (!old) return { ok: false, code: 'NOT_FOUND' };
    if (old.locked) return { ok: false, code: 'LOCKED', message: '锁定记忆不得被覆盖，请先解锁' };
    const reason = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason.trim() : null;
    if (old.type === 'Decision' && !reason) return { ok: false, code: 'REASON_REQUIRED', message: '决策变更必须记录原因' };
    const e = normalizeEntry({ ...input, actor, supersedes: id, version: old.version + 1 }, now());
    e.id = `mem-${crypto.randomUUID()}`;
    e.logicalId = old.logicalId ?? old.id;
    e.status = 'active';
    e.lifecycle = 'Active';
    e.verified = 'verified';
    e.verification = 'Verified';
    e.approval = 'Approved';
    e.approvedBy = 'user';
    e.changeReason = reason;
    e.validAt = now();
    e.createdAt = now();
    e.updatedAt = e.createdAt;
    // 旧版本：superseded + 系统交付过期时间，业务有效区间的终点也同步。
    const nextOld = {
      ...old,
      status: 'superseded',
      lifecycle: 'Superseded',
      supersededBy: e.id,
      invalidAt: Number.isSafeInteger(old.invalidAt) ? old.invalidAt : now(),
      expiredAt: now(),
      updatedAt: now(),
    };
    const nextAudit = auditAppend('supersede', e.id, actor, reason);
    persist(entries.map((x) => (x.id === id ? nextOld : x)).concat([e]), nextAudit);
    return { ok: true, entry: e, previous: nextOld };
  }

  /** 归档：只改状态，不物理删除。 */
  function archive(id, opts = {}) {
    const actor = opts.actor ?? 'user';
    if (actor !== 'user') return { ok: false, code: 'ACTOR_DENIED' };
    const idx = entries.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' };
    if (entries[idx].locked) return { ok: false, code: 'LOCKED' };
    const next = {
      ...entries[idx],
      status: 'archived',
      lifecycle: 'Archived',
      expiredAt: now(),
      archiveReason: typeof opts.reason === 'string' ? opts.reason.slice(0, 200) : null,
      updatedAt: now(),
    };
    persist(entries.map((x, i) => (i === idx ? next : x)), auditAppend('archive', id, actor, opts.reason));
    return { ok: true, entry: next };
  }

  /** 失效：标记 invalid（保留证据），与归档/删除区分。 */
  function invalidate(id, opts = {}) {
    const actor = opts.actor ?? 'user';
    if (actor !== 'user') return { ok: false, code: 'ACTOR_DENIED' };
    const idx = entries.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, code: 'NOT_FOUND' };
    if (entries[idx].locked) return { ok: false, code: 'LOCKED' };
    const cur = entries[idx];
    const next = {
      ...cur,
      status: 'invalid',
      lifecycle: 'Expired',
      invalidAt: Number.isSafeInteger(cur.invalidAt) ? cur.invalidAt : now(),
      expiredAt: now(),
      archiveReason: typeof opts.reason === 'string' ? opts.reason.slice(0, 200) : null,
      updatedAt: now(),
    };
    persist(entries.map((x, i) => (i === idx ? next : x)), auditAppend('invalidate', id, actor, opts.reason));
    return { ok: true, entry: next };
  }

  /** 冲突列表：同去重键、不同内容、都活跃。 */
  function conflicts() {
    const out = [];
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        if (isConflict(entries[i], entries[j])) out.push({ a: entries[i].id, b: entries[j].id, key: dedupeKeyOf(entries[i]) });
      }
    }
    return out;
  }

  function list(filter = {}) {
    return searchEntries(entries, { ...filter, q: filter.q ?? '' });
  }

  function search(query = {}) {
    return searchEntries(entries, query);
  }

  function snapshot() {
    return {
      version: MEMORY_VERSION,
      file,
      entries: entries.length,
      audit: audit.length,
      counts: {
        active: entries.filter((e) => e.status === 'active').length,
        candidate: entries.filter((e) => e.status === 'candidate').length,
        superseded: entries.filter((e) => e.status === 'superseded').length,
        archived: entries.filter((e) => e.status === 'archived').length,
        invalid: entries.filter((e) => e.status === 'invalid').length,
        locked: entries.filter((e) => e.locked).length,
      },
      conflicts: conflicts(),
      lastAuditAt: audit.length ? audit[audit.length - 1].at : null,
      halted,
    };
  }

  /** 索引重建（派生数据，可随时丢弃）。 */
  function rebuildIndex() {
    indexCache = buildIndex(entries);
    return { tokens: indexCache.size, entries: entries.length };
  }

  function all() { return entries.slice(); }

  function close() {
    if (closed) return;
    closed = true;
    if (reg.get(key) === token) reg.delete(key);
  }

  const token = { file, openedAt: now() };
  reg.set(key, token);
  try { load(); } catch (e) { reg.delete(key); throw e; }
  return { add, verify, setLock, supersede, archive, invalidate, conflicts, list, search, snapshot, rebuildIndex, all, close };
}
