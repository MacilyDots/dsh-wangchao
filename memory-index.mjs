// @ts-check
// 派生记忆索引：可删除重建，不承载权威事实。
// 支持双字中文、精确 ID、代码标识符、作用域过滤、有界关系边与双时态查询。
import { tokenize, effectiveAt, knownAt } from './memory-model.mjs';

export const INDEX_VERSION = 1;

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : '');
const has = (s, t) => typeof s === 'string' && s.toLowerCase().includes(t);

/**
 * 建索引。entries 必须是调用方已按授权过滤后的集合；索引不跨授权缓存。
 * @param {any[]} entries
 */
export function buildMemoryIndex(entries, { builtAt = Date.now(), authorizationRevision = null } = {}) {
  const tokens = new Map();
  const ids = new Map();
  const edges = new Map();
  let watermark = 0;
  for (const e of entries) {
    if (!e || !e.id) continue;
    ids.set(String(e.id).toLowerCase(), e.id);
    if (Number.isFinite(e.updatedAt) && e.updatedAt > watermark) watermark = e.updatedAt;
    const text = `${e.title ?? ''} ${e.content ?? ''} ${e.kind ?? e.type ?? ''} ${e.layer ?? ''} ${e.projectId ?? ''}`;
    for (const t of tokenize(text)) {
      if (!tokens.has(t)) tokens.set(t, new Set());
      tokens.get(t).add(e.id);
    }
    // 代码标识符/精确 ID：原样 token（保留 - _ . 等），用于精确召回。
    for (const w of String(text).match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) ?? []) {
      const k = `id:${w.toLowerCase()}`;
      if (!tokens.has(k)) tokens.set(k, new Set());
      tokens.get(k).add(e.id);
    }
    const neighbors = new Set();
    if (e.supersedes) neighbors.add(e.supersedes);
    if (e.supersededBy) neighbors.add(e.supersededBy);
    if (neighbors.size) edges.set(e.id, neighbors);
  }
  return { version: INDEX_VERSION, builtAt, watermark, entryCount: entries.length, authorizationRevision, tokens, ids, edges };
}

/** 索引是否过期：条目数、最新更新时间或授权版本变了都要重建。 */
export function indexIsStale(index, entries, { authorizationRevision } = {}) {
  if (!index || index.version !== INDEX_VERSION) return true;
  if (authorizationRevision !== undefined && index.authorizationRevision !== authorizationRevision) return true;
  if (index.entryCount !== entries.length) return true;
  let watermark = 0;
  for (const e of entries) if (e && Number.isFinite(e.updatedAt) && e.updatedAt > watermark) watermark = e.updatedAt;
  return watermark !== index.watermark;
}

/**
 * 查询：作用域 + 双时态 + 关键词/ID；可选一跳关系边。
 * 关系边扩展仍受作用域与授权集合约束（caller 传入的 entries 已过滤）。
 * @param {any[]} entries 已授权过滤
 * @param {ReturnType<typeof buildMemoryIndex>} index
 * @param {any} query
 */
export function queryIndex(entries, index, query = {}) {
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const at = Number.isSafeInteger(query.at) ? query.at : null;
  const mode = query.mode === 'known' ? 'known' : 'effective';
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  const byId = new Map(entries.map((e) => [e.id, e]));
  const scoped = (e) => {
    if (!e) return false;
    if (query.projectId && e.projectId !== query.projectId) return false;
    if (query.sessionId && e.sessionId !== query.sessionId && e.source?.sessionId !== query.sessionId) return false;
    if (query.taskId && e.taskId !== query.taskId) return false;
    if (query.kind && (e.kind ?? e.type) !== query.kind) return false;
    if (query.lifecycle && (e.lifecycle ?? e.status) !== query.lifecycle) return false;
    if (at !== null) {
      if (mode === 'known' ? !knownAt(e, at) : !effectiveAt(e, at)) return false;
    }
    return true;
  };
  let candidates;
  if (!q) {
    candidates = entries.filter(scoped);
  } else {
    const exact = byId.get(q) ? [byId.get(q)] : [];
    if (exact.length) {
      candidates = exact.filter(scoped);
    } else {
      const tokens = tokenize(q).filter((t) => t.length >= 2);
      const idLike = /^[A-Za-z][A-Za-z0-9_.-]{2,}$/.test(q) ? `id:${q.toLowerCase()}` : null;
      const hit = new Map();
      for (const t of tokens) for (const id of index.tokens.get(t) ?? []) hit.set(id, (hit.get(id) ?? 0) + 1);
      if (idLike) for (const id of index.tokens.get(idLike) ?? []) hit.set(id, (hit.get(id) ?? 0) + 2);
      const need = Math.min(2, tokens.length || 1);
      candidates = [...hit.entries()].filter(([, n]) => n >= need).map(([id]) => byId.get(id)).filter(Boolean).filter(scoped);
    }
  }
  // 一跳关系边扩展：只加入仍在 entries 内且通过作用域过滤的邻居。
  if (query.expandEdges === true) {
    const seen = new Set(candidates.map((e) => e.id));
    for (const e of [...candidates]) {
      for (const n of index.edges.get(e.id) ?? []) {
        if (seen.has(n)) continue;
        const ne = byId.get(n);
        if (ne && scoped(ne)) { candidates.push(ne); seen.add(n); }
      }
    }
  }
  candidates.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return candidates.slice(0, limit).map((e) => ({ ...e, indexHit: true }));
}
