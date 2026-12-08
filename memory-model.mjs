// @ts-check
// 王朝独立记忆核心：M0–M4 分层协议、五类语义、版本/冲突/锁定判定与轻量检索（纯函数）。
//
// 设计边界：
//  - 只定义逻辑语义，不复制原始会话正文；M0 只存证据引用（sessionId + seq / summary version）。
//  - 模型生成的主张/假设只能是 candidate，不得自动升级为 active/verified。
//  - 锁定记录不能被新版本静默覆盖；冲突只登记，不自动裁决。
//  - 索引是可重建派生数据，不是权威来源。

export const MEMORY_LAYERS = Object.freeze(['M0', 'M1', 'M2', 'M3', 'M4']);
export const MEMORY_TYPES = Object.freeze(['Fact', 'Claim', 'Hypothesis', 'Decision', 'Rule']);
/** 正交语义：kind 是信息类型，与验证/生命周期/审批解耦。 */
export const MEMORY_KINDS = Object.freeze(['Claim', 'Fact', 'Hypothesis', 'Decision', 'Verdict', 'Rule']);
export const VERIFICATION_STATES = Object.freeze(['Unverified', 'Supported', 'Verified', 'Refuted', 'Disputed']);
export const LIFECYCLE_STATES = Object.freeze(['Draft', 'Active', 'Superseded', 'Expired', 'Archived']);
export const APPROVAL_STATES = Object.freeze(['Pending', 'Approved', 'Rejected', 'NotRequired']);
export const MEMORY_STATUSES = Object.freeze(['candidate', 'active', 'superseded', 'archived', 'invalid']);
export const VERIFY_STATES = Object.freeze(['unverified', 'verified', 'disputed']);
export const ACTORS = Object.freeze(['user', 'model', 'system']);
export const SOURCE_KINDS = Object.freeze(['session_ref', 'summary_version', 'project_fact', 'task', 'idea', 'rule', 'manual']);
/** 单条内容上限（字符）。长文应留在原始证据里，记忆只存索引性描述。 */
export const MAX_CONTENT_CHARS = 2000;
export const MAX_TITLE_CHARS = 160;

/** 旧三态 → 新正交枚举（向后兼容）。 */
export function lifecycleOfStatus(status) {
  return ({ candidate: 'Draft', active: 'Active', superseded: 'Superseded', archived: 'Archived', invalid: 'Expired' })[status] ?? 'Draft';
}
export function statusOfLifecycle(lifecycle) {
  return ({ Draft: 'candidate', Active: 'active', Superseded: 'superseded', Archived: 'archived', Expired: 'invalid' })[lifecycle] ?? 'candidate';
}
export function verificationOfLegacy(verified) {
  return ({ unverified: 'Unverified', verified: 'Verified', disputed: 'Disputed' })[verified] ?? 'Unverified';
}
export function legacyOfVerification(verification) {
  return ({ Unverified: 'unverified', Supported: 'unverified', Verified: 'verified', Refuted: 'disputed', Disputed: 'disputed' })[verification] ?? 'unverified';
}

const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

export function memoryFail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** 层级与类型的合法组合：M0 只放证据引用（Fact/Claim），M4 只放 Rule；其余按 MEMORY_KINDS 放行。 */
export function layerAllowsType(layer, type) {
  if (!MEMORY_LAYERS.includes(layer) || !MEMORY_KINDS.includes(type)) return false;
  if (layer === 'M0') return type === 'Fact' || type === 'Claim';
  if (layer === 'M4') return type === 'Rule';
  if (layer === 'M3') return type !== 'Rule';
  return true;
}
/** 归一化来源引用；不接受路径/正文，只接受稳定定位字段。 */
export function normalizeSource(src) {
  if (!obj(src) || !SOURCE_KINDS.includes(src.kind)) throw memoryFail('INVALID', '来源类型无效');
  const out = { kind: src.kind };
  if (str(src.sessionId)) out.sessionId = str(src.sessionId).slice(0, 120);
  if (int(src.seq) !== null) out.seq = int(src.seq);
  if (str(src.versionId)) out.versionId = str(src.versionId).slice(0, 120);
  if (str(src.projectId)) out.projectId = str(src.projectId).slice(0, 120);
  if (str(src.taskId)) out.taskId = str(src.taskId).slice(0, 120);
  if (str(src.ideaId)) out.ideaId = str(src.ideaId).slice(0, 120);
  if (str(src.ref)) out.ref = str(src.ref).slice(0, 160);
  if (str(src.note)) out.note = str(src.note).slice(0, 200);
  return out;
}

/** 归一化一条记忆（写入路径）。 */
export function normalizeEntry(input, now = Date.now()) {
  if (!obj(input)) throw memoryFail('INVALID', '记忆必须是对象');
  const layer = str(input.layer);
  const kindRaw = str(input.kind) ?? str(input.type);
  if (!MEMORY_LAYERS.includes(layer)) throw memoryFail('INVALID', `层级无效：${layer}`);
  if (!MEMORY_KINDS.includes(kindRaw)) throw memoryFail('INVALID', `类型无效：${kindRaw}`);
  if (!layerAllowsType(layer, kindRaw)) throw memoryFail('INVALID', `层级 ${layer} 不允许类型 ${kindRaw}`);
  const content = str(input.content);
  if (!content) throw memoryFail('INVALID', '记忆缺 content');
  const actor = ACTORS.includes(input.actor) ? input.actor : 'user';
  const source = normalizeSource(input.source ?? { kind: 'manual', by: actor });
  const title = (str(input.title) ?? content).slice(0, MAX_TITLE_CHARS);
  const at = int(input.createdAt) ?? now;
  // 正交字段：模型产出只能是 Draft/Unverified/Pending；人工写入可显式指定。
  const lifecycle = actor === 'model'
    ? 'Draft'
    : (LIFECYCLE_STATES.includes(input.lifecycle) ? input.lifecycle
      : (MEMORY_STATUSES.includes(input.status) ? lifecycleOfStatus(input.status) : 'Active'));
  const verification = actor === 'model'
    ? 'Unverified'
    : (VERIFICATION_STATES.includes(input.verification) ? input.verification
      : (VERIFY_STATES.includes(input.verified) ? verificationOfLegacy(input.verified) : 'Unverified'));
  const approval = actor === 'model'
    ? 'Pending'
    : (APPROVAL_STATES.includes(input.approval) ? input.approval : 'NotRequired');
  return {
    id: str(input.id) ?? null,
    logicalId: str(input.logicalId) ?? null,
    layer,
    kind: kindRaw,
    type: kindRaw,
    projectId: str(input.projectId),
    sessionId: str(input.sessionId),
    taskId: str(input.taskId),
    title,
    content: content.slice(0, MAX_CONTENT_CHARS),
    source,
    actor,
    lifecycle,
    verification,
    approval,
    status: statusOfLifecycle(lifecycle),
    verified: legacyOfVerification(verification),
    version: Number.isSafeInteger(input.version) && input.version > 0 ? input.version : 1,
    supersedes: str(input.supersedes),
    supersededBy: str(input.supersededBy),
    locked: input.locked === true,
    lockedBy: str(input.lockedBy),
    lockedAt: int(input.lockedAt),
    // 双时态：validAt/invalidAt 是业务有效时间；createdAt/expiredAt 是系统记录时间。
    validAt: int(input.validAt) ?? at,
    invalidAt: int(input.invalidAt) ?? null,
    createdAt: at,
    expiredAt: int(input.expiredAt) ?? null,
    updatedAt: int(input.updatedAt) ?? at,
    archiveReason: str(input.archiveReason),
    changeReason: str(input.changeReason),
  };
}

/** 磁盘读回校验：形状 + 枚举 + 基本一致性。 */
export function validateEntry(e) {
  if (!obj(e)) throw memoryFail('CORRUPT', '记忆条目不是对象');
  if (!str(e.id)) throw memoryFail('CORRUPT', '缺 id');
  if (!MEMORY_LAYERS.includes(e.layer)) throw memoryFail('CORRUPT', `层级无效：${e.layer}`);
  if (!MEMORY_KINDS.includes(e.type)) throw memoryFail('CORRUPT', `类型无效：${e.type}`);
  if (!layerAllowsType(e.layer, e.type)) throw memoryFail('CORRUPT', `层级/类型不匹配：${e.layer}/${e.type}`);
  if (!str(e.content)) throw memoryFail('CORRUPT', '缺 content');
  if (!MEMORY_STATUSES.includes(e.status)) throw memoryFail('CORRUPT', `状态无效：${e.status}`);
  if (!VERIFY_STATES.includes(e.verified)) throw memoryFail('CORRUPT', `验证状态无效：${e.verified}`);
  if (!MEMORY_KINDS.includes(e.kind ?? e.type)) throw memoryFail('CORRUPT', `kind 无效：${e.kind ?? e.type}`);
  if (e.lifecycle !== undefined && !LIFECYCLE_STATES.includes(e.lifecycle)) throw memoryFail('CORRUPT', `lifecycle 无效：${e.lifecycle}`);
  if (e.verification !== undefined && !VERIFICATION_STATES.includes(e.verification)) throw memoryFail('CORRUPT', `verification 无效：${e.verification}`);
  if (e.approval !== undefined && !APPROVAL_STATES.includes(e.approval)) throw memoryFail('CORRUPT', `approval 无效：${e.approval}`);
  for (const k of ['validAt', 'invalidAt', 'createdAt', 'expiredAt', 'updatedAt']) {
    if (e[k] !== undefined && e[k] !== null && !Number.isSafeInteger(e[k])) throw memoryFail('CORRUPT', `${k} 必须是整数时间戳`);
  }
  // 模型生成的记忆默认只能是 Draft/Unverified/Pending；
  // 但经用户显式批准（approval=Approved 且 approvedBy=user）后，读回必须合法。
  const approvedByUser = e.approval === 'Approved' && e.approvedBy === 'user';
  if (e.actor === 'model' && !approvedByUser
    && (e.lifecycle === 'Active' || e.verification === 'Verified' || e.approval === 'Approved')) {
    throw memoryFail('CORRUPT', '未经用户批准的模型记忆不得为 Active/Verified/Approved');
  }
  if (e.approvedBy !== undefined && e.approvedBy !== null && !['user', 'system'].includes(e.approvedBy)) {
    throw memoryFail('CORRUPT', `approvedBy 无效：${e.approvedBy}`);
  }
  if (!ACTORS.includes(e.actor)) throw memoryFail('CORRUPT', `写入主体无效：${e.actor}`);
  if (!Number.isSafeInteger(e.version) || e.version < 1) throw memoryFail('CORRUPT', 'version 非法');
  if (typeof e.locked !== 'boolean') throw memoryFail('CORRUPT', 'locked 必须是布尔值');
  normalizeSource(e.source);
  if (e.actor === 'model' && !approvedByUser && (e.status === 'active' || e.verified === 'verified')) {
    throw memoryFail('CORRUPT', '未经用户批准的模型记忆不得为 active/verified');
  }
  if ((e.status === 'candidate' || e.status === 'archived') && e.verified === 'verified') {
    throw memoryFail('CORRUPT', `${e.status} 记忆不应带 verified`);
  }
  return true;
}

/** 去重键：同层、同类型、同项目、同规范内容。 */
export function dedupeKeyOf(e) {
  const norm = String(e?.content ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  return [e?.layer ?? '', e?.type ?? '', e?.projectId ?? '', norm].join('|');
}

/** 两个条目是否构成冲突：同层同类型同项目、都非终态、内容不同但主题词重叠。 */
export function isConflict(a, b) {
  if (!a || !b || a.id === b.id) return false;
  if (a.layer !== b.layer || a.type !== b.type) return false;
  if ((a.projectId ?? '') !== (b.projectId ?? '')) return false;
  if (a.logicalId && b.logicalId && a.logicalId === b.logicalId) {
    // 同一逻辑链的旧版本不算冲突（由 supersedes 表达）。
    return false;
  }
  if (a.status === 'superseded' || a.status === 'archived' || a.status === 'invalid') return false;
  if (b.status === 'superseded' || b.status === 'archived' || b.status === 'invalid') return false;
  if (a.content.trim() === b.content.trim()) return false;
  // 主题重叠：至少共享 2 个中/英 token，才视为同一主题的不同说法。
  const ta = new Set(tokenize(`${a.title ?? ''} ${a.content ?? ''}`));
  let shared = 0;
  for (const t of tokenize(`${b.title ?? ''} ${b.content ?? ''}`)) {
    if (ta.has(t)) shared += 1;
    if (shared >= 2) return true;
  }
  return false;
}

/** 中英文分词：中文按 2-gram + 单字，英文按词；去重后返回。 */
export function tokenize(text) {
  const s = String(text ?? '').toLowerCase();
  const tokens = new Set();
  for (const w of s.match(/[a-z0-9_][a-z0-9_-]*/g) ?? []) tokens.add(w);
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i < cjk.length; i += 1) {
    tokens.add(cjk[i]);
    if (i + 1 < cjk.length) tokens.add(cjk.slice(i, i + 2));
  }
  return [...tokens];
}

/** 业务有效时间：t 时点该记忆是否实际有效（不受记录时间影响）。 */
export function effectiveAt(entry, t) {
  if (!entry) return false;
  if (entry.lifecycle === 'Superseded' || entry.status === 'superseded') return false;
  if (entry.lifecycle === 'Archived' || entry.lifecycle === 'Expired' || entry.status === 'archived' || entry.status === 'invalid') return false;
  if (Number.isSafeInteger(entry.invalidAt) && t >= entry.invalidAt) return false;
  if (Number.isSafeInteger(entry.expiredAt) && t >= entry.expiredAt) return false;
  return Number.isSafeInteger(entry.validAt) ? entry.validAt <= t : true;
}

/** 历史认知时间：t 时点系统是否已经知道这条记录（createdAt <= t）。 */
export function knownAt(entry, t) {
  return !!entry && Number.isSafeInteger(entry.createdAt) && entry.createdAt <= t;
}

/**
 * 双时态查询：mode=effective 查「t 时点实际有效的事实」；mode=known 查「t 时点首辅能知道什么」。
 * known 只看系统记录轴：createdAt <= t 且未被系统标记过期（expiredAt），不混用业务 invalidAt。
 */
export function queryAsOf(entries, t, mode = 'effective') {
  if (!Number.isSafeInteger(t)) return [];
  if (mode === 'known') {
    return entries.filter((e) => knownAt(e, t)
      && !(Number.isSafeInteger(e.expiredAt) && e.expiredAt <= t));
  }
  return entries.filter((e) => effectiveAt(e, t));
}
export function buildIndex(entries) {
  const inverted = new Map();
  for (const e of entries) {
    const text = `${e.title ?? ''} ${e.content ?? ''} ${e.projectId ?? ''} ${e.type} ${e.layer}`;
    for (const t of tokenize(text)) {
      if (!inverted.has(t)) inverted.set(t, new Set());
      inverted.get(t).add(e.id);
    }
  }
  return inverted;
}

/**
 * 检索：关键词（中英）、项目/会话/任务、类型、状态、层级、时间范围。
 * 返回按相关度排序的条目；不做授权过滤（由调用方先过滤）。
 * @param {any[]} entries 已授权过滤的条目
 * @param {{q?:string, projectId?:string, sessionId?:string, taskId?:string, type?:string, status?:string, layer?:string, from?:number, to?:number, limit?:number}} query
 */
export function searchEntries(entries, query = {}) {
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const q = str(query.q);
  const tokens = q ? tokenize(q) : [];
  const scored = [];
  for (const e of entries) {
    if (query.projectId && e.projectId !== query.projectId) continue;
    if (query.sessionId && e.sessionId !== query.sessionId && e.source?.sessionId !== query.sessionId) continue;
    if (query.taskId && e.taskId !== query.taskId) continue;
    if (query.type && e.type !== query.type) continue;
    if (query.status && e.status !== query.status) continue;
    if (query.layer && e.layer !== query.layer) continue;
    if (Number.isFinite(query.from) && e.updatedAt < query.from) continue;
    if (Number.isFinite(query.to) && e.updatedAt > query.to) continue;
    let score = 0;
    if (tokens.length > 0) {
      const text = `${e.title ?? ''} ${e.content ?? ''}`.toLowerCase();
      for (const t of tokens) if (text.includes(t)) score += 1;
      // 至少命中 2 个 token（短查询按 token 数封顶），减少 2-gram 带来的宽召回噪声。
      if (score < Math.min(2, tokens.length)) continue;
    } else {
      score = 1;
    }
    // 已确认/有效记录优先，候选其次；锁定记录略加分（权威性）。
    if (e.status === 'active') score += 2;
    if (e.verified === 'verified') score += 2;
    if (e.locked) score += 1;
    scored.push({ entry: e, score });
  }
  scored.sort((a, b) => (b.score - a.score) || (b.entry.updatedAt - a.entry.updatedAt));
  return scored.slice(0, limit).map((x) => ({ ...x.entry, score: x.score }));
}
