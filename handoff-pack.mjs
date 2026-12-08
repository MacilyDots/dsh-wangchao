// @ts-check
// 标准接力包：机械锚点与模型摘要分开记录，原文只走证据引用。
// 纯函数：不读盘、不调模型；授权过滤由调用方在收集阶段完成。

import crypto from 'node:crypto';

export const RELAY_PACK_VERSION = 1;
export const RELAY_LIMITS = Object.freeze({ facts: 40, decisions: 20, changes: 20, tasks: 30, risks: 20, evidence: 60, anchors: 40, summaries: 20 });

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const arr = (v) => (Array.isArray(v) ? v : []);

/** 证据引用只保留稳定定位字段，不含路径/正文。 */
function evidenceRef(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const out = {};
  if (str(ev.kind)) out.kind = str(ev.kind).slice(0, 24);
  if (str(ev.sessionId)) out.sessionId = str(ev.sessionId).slice(0, 120);
  if (Number.isSafeInteger(ev.seq) && ev.seq >= 0) out.seq = ev.seq;
  if (str(ev.versionId)) out.versionId = str(ev.versionId).slice(0, 120);
  if (str(ev.ref)) out.ref = str(ev.ref).slice(0, 160);
  return Object.keys(out).length ? out : null;
}

/**
 * 组装接力包。
 * @param {{
 *   goal?:string|null,
 *   instructions?:string[],
 *   facts?:any[],
 *   decisions?:any[],
 *   changes?:any[],
 *   openTasks?:any[],
 *   risks?:any[],
 *   evidence?:any[],
 *   anchors?:any[],
 *   summaries?:any[],
 *   scope?:any,
 *   now?:number,
 * }} input
 */
export function buildRelayPack(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const facts = arr(input.facts).slice(0, RELAY_LIMITS.facts).map((f) => ({
    id: str(f?.id), type: 'Fact', statement: str(f?.statement ?? f?.content), verified: f?.verified === 'verified',
    evidence: arr(f?.evidence).map(evidenceRef).filter(Boolean).slice(0, 6),
  })).filter((f) => f.id && f.statement);
  const decisions = arr(input.decisions).slice(0, RELAY_LIMITS.decisions).map((d) => ({
    id: str(d?.id), type: 'Decision', statement: str(d?.content ?? d?.statement),
    reason: str(d?.changeReason ?? d?.reason), at: Number.isFinite(d?.updatedAt) ? d.updatedAt : null,
    supersedes: str(d?.supersedes), evidence: arr(d?.evidence).map(evidenceRef).filter(Boolean).slice(0, 6),
  })).filter((d) => d.id && d.statement);
  const openTasks = arr(input.openTasks).slice(0, RELAY_LIMITS.tasks).map((t) => ({
    id: str(t?.id), title: str(t?.content ?? t?.title), status: str(t?.status),
  })).filter((t) => t.id);
  const risks = arr(input.risks).slice(0, RELAY_LIMITS.risks).map((r) => ({
    code: str(r?.code), detail: str(r?.detail ?? r?.title), severity: str(r?.severity),
  })).filter((r) => r.code || r.detail);
  const changes = arr(input.changes).slice(0, RELAY_LIMITS.changes).map((c) => ({
    id: str(c?.id), at: Number.isFinite(c?.updatedAt) ? c.updatedAt : null, reason: str(c?.changeReason), summary: str(c?.summary ?? c?.title),
  })).filter((c) => c.id);
  // 机械锚点与模型摘要必须分栏，不能混成一段。
  const anchors = arr(input.anchors).slice(0, RELAY_LIMITS.anchors).map((a) => ({
    sessionId: str(a?.sessionId), seq: Number.isSafeInteger(a?.seq) ? a.seq : null, kind: str(a?.kind),
  })).filter((a) => a.sessionId);
  const summaries = arr(input.summaries).slice(0, RELAY_LIMITS.summaries).map((s) => ({
    sessionId: str(s?.sessionId), versionId: str(s?.versionId), fromSeq: Number.isSafeInteger(s?.fromSeq) ? s.fromSeq : null,
    toSeq: Number.isSafeInteger(s?.toSeq) ? s.toSeq : null, model: str(s?.model),
  })).filter((s) => s.sessionId);
  const evidence = arr(input.evidence).map(evidenceRef).filter(Boolean).slice(0, RELAY_LIMITS.evidence);
  const gaps = [];
  if (!str(input.goal)) gaps.push('goal-missing');
  if (facts.length === 0) gaps.push('facts-empty');
  if (anchors.length === 0) gaps.push('anchors-empty');
  if (summaries.length === 0) gaps.push('summaries-empty');
  if (!Number.isSafeInteger(input.authorizationRevision)) gaps.push('authorization-revision-missing');
  // 原始事件水位：取锚点最大 seq；没有锚点就是 null（不猜）。
  const seqs = anchors.map((a) => a.seq).filter((n) => Number.isSafeInteger(n));
  const watermark = seqs.length ? Math.max(...seqs) : null;
  const openHypotheses = entriesOfKind(input.openHypotheses);
  const ruleIds = arr(input.ruleIds).map((x) => str(x)).filter(Boolean).slice(0, 40);
  const decisionIds = arr(input.decisionIds).map((x) => str(x)).filter(Boolean).slice(0, 40);
  const core = {
    version: RELAY_PACK_VERSION,
    generatedAt: now,
    scope: input.scope && typeof input.scope === 'object' ? { ...input.scope } : null,
    goal: str(input.goal),
    instructions: arr(input.instructions).map((s) => str(s)).filter(Boolean).slice(0, 20),
    facts,
    decisions,
    changes,
    openTasks,
    openHypotheses,
    risks,
    anchors,
    summaries,
    evidence,
    watermark,
    ruleIds,
    decisionIds,
    authorizationRevision: Number.isSafeInteger(input.authorizationRevision) ? input.authorizationRevision : null,
    gaps,
    note: '接力包只读：机械锚点与模型摘要分栏；摘要不覆盖原始证据；不含路径与正文。',
  };
  return { ...core, integrity: integrityOf(core) };
}

function entriesOfKind(list) {
  return arr(list).slice(0, 20).map((h) => ({
    id: str(h?.id), statement: str(h?.content ?? h?.statement), verification: str(h?.verification) ?? 'Unverified',
  })).filter((h) => h.id && h.statement);
}

/** 稳定 canonical JSON：递归按键排序，保证同一内容哈希一致。 */
function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** 内容哈希：用于交接前完整性校验（不覆盖鉴权/签名语义）。 */
export function integrityOf(pack) {
  return crypto.createHash('sha256').update(canonicalJson(pack)).digest('hex').slice(0, 32);
}

/** 校验接力包完整性：重算哈希必须一致。 */
export function verifyRelayPackIntegrity(pack) {
  if (!pack || typeof pack !== 'object') return false;
  const { integrity, ...rest } = pack;
  return typeof integrity === 'string' && integrity === integrityOf(rest);
}

/** 结构校验：防止把任意对象冒充接力包。 */
export function validateRelayPack(pack) {
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) throw new Error('接力包不是对象');
  if (pack.version !== RELAY_PACK_VERSION) throw new Error('接力包版本不匹配');
  for (const k of ['facts', 'decisions', 'changes', 'openTasks', 'risks', 'anchors', 'summaries', 'evidence']) {
    if (!Array.isArray(pack[k])) throw new Error(`接力包缺数组字段：${k}`);
  }
  return true;
}
