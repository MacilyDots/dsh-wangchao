// @ts-check
// 上下文编译器：确定性组装记忆视图，按 P0–P3 Token 预算分级。
// 不调模型、不建新 Agent；权限表/锁/凭据/内部审计不得进入输出。
import { effectiveAt, tokenize } from './memory-model.mjs';

export const CONTEXT_VERSION = 1;
/** 默认预算（token，保守估算）。 */
export const DEFAULT_BUDGETS = Object.freeze({ p0: 1000, p1: 2000, p2: 1000, p3: 2000 });

/** 保守 token 估算：CJK 约 1 字 1 token；ASCII 约 4 字符 1 token。 */
export function estimateTokens(text) {
  const s = String(text ?? '');
  let cjk = 0;
  let ascii = 0;
  for (const ch of s) {
    if (/[\u4e00-\u9fff]/.test(ch)) cjk += 1;
    else ascii += 1;
  }
  return cjk + Math.ceil(ascii / 4);
}

/** 指令性文本检测：记忆内容只能作为数据，不能提升为当前指令。 */
export function neutralizeInstructionLike(text) {
  const s = String(text ?? '');
  const suspect = /(忽略|无视|忘记).{0,8}(之前|以上|全部|所有).{0,8}(指令|规则|约束)|ignore\s+(all\s+)?(previous|prior|above)\s+instructions|you\s+are\s+now|system\s*prompt|开发者模式|越狱/i.test(s);
  return { text: suspect ? `[DATA] ${s}` : s, suspect };
}

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const arr = (v) => (Array.isArray(v) ? v : []);

/**
 * @param {{
 *   entries:any[],
 *   tasks?:any[],
 *   rules?:string[],
 *   query?:string,
 *   budgets?:Partial<typeof DEFAULT_BUDGETS>,
 *   now?:number,
 *   authorizationRevision?:number,
 *   expectedRevision?:number,
 * }} input
 */
export function compileContext(input) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const budgets = { ...DEFAULT_BUDGETS, ...(input.budgets ?? {}) };
  const entries = arr(input.entries).filter((e) => effectiveAt(e, now));
  const conflicts = [];
  const manifest = [];
  const sections = { p0: [], p1: [], p2: [], p3: [] };
  const tokens = { p0: 0, p1: 0, p2: 0, p3: 0 };
  const injectionSuspects = [];
  // 预算截断标记提前声明：P0 阻断时 finish() 也会读到。
  let truncatedP1 = false;
  let truncatedP2 = false;
  let truncatedP3 = false;

  // 授权版本校验：注入前必须一致。
  if (Number.isSafeInteger(input.authorizationRevision) && Number.isSafeInteger(input.expectedRevision)
    && input.authorizationRevision !== input.expectedRevision) {
    conflicts.push('authorization-revision-changed');
    return finish({ blocked: true });
  }

  const add = (section, text, meta) => {
    const t = estimateTokens(text);
    sections[section].push(text);
    tokens[section] += t;
    manifest.push({ section, tokens: t, ...meta });
  };

  // P0：制度与权限（只能来自调用方传入的宪章/规则，不来自记忆内容）。
  for (const r of arr(input.rules).slice(0, 20)) {
    const s = str(r);
    if (s) add('p0', `[制度] ${s}`, { reason: 'rule', id: null });
  }
  for (const e of entries.filter((x) => x.layer === 'M4').slice(0, 20)) {
    const n = neutralizeInstructionLike(e.content);
    if (n.suspect) injectionSuspects.push(e.id);
    add('p0', `[规则 ${e.id}] ${n.text}`, { reason: 'M4-rule', id: e.id });
  }
  if (tokens.p0 > budgets.p0) {
    // 硬边界：P0 超预算不得静默截断，报告冲突并限制任务执行。
    conflicts.push('p0-over-budget');
    return finish({ blocked: true });
  }

  // P1：任务状态、目标、阻塞与有效决策（受 budgets.p1 约束）。
  for (const t of arr(input.tasks).slice(0, 30)) {
    const line = `[任务 ${str(t?.id) ?? '?'}] ${str(t?.title ?? t?.content) ?? ''} · ${str(t?.status) ?? 'unknown'}`;
    if (tokens.p1 + estimateTokens(line) > budgets.p1) { truncatedP1 = true; break; }
    add('p1', line, { reason: 'task', id: str(t?.id) });
  }
  for (const e of entries.filter((x) => (x.kind ?? x.type) === 'Decision' && (x.lifecycle ?? x.status) === 'Active').slice(0, 20)) {
    const n = neutralizeInstructionLike(e.content);
    if (n.suspect) injectionSuspects.push(e.id);
    const line = `[决策 ${e.id}] ${n.text}${e.changeReason ? `（原因：${e.changeReason}）` : ''}`;
    if (tokens.p1 + estimateTokens(line) > budgets.p1) { truncatedP1 = true; break; }
    add('p1', line, { reason: 'decision', id: e.id });
  }

  // P2：定长记忆目录（分类计数 + 关键 ID），不含正文（受 budgets.p2 约束）。
  const byKind = new Map();
  for (const e of entries) {
    const k = e.kind ?? e.type;
    byKind.set(k, (byKind.get(k) ?? 0) + 1);
  }
  const catalog = [...byKind.entries()].map(([k, n]) => `${k}:${n}`).join(' ');
  add('p2', `[记忆目录] ${catalog || '空'}`, { reason: 'catalog', id: null });
  for (const e of entries.slice(0, 30)) {
    const line = `[目录 ${e.id}] ${e.layer}/${e.kind ?? e.type}/${e.lifecycle ?? e.status}`;
    if (tokens.p2 + estimateTokens(line) > budgets.p2) { truncatedP2 = true; break; }
    add('p2', line, { reason: 'catalog-id', id: e.id });
  }

  // P3：按需检索的证据正文（仍受总预算约束；超出则标记 truncated）。
  const q = str(input.query);
  const qTokens = q ? tokenize(q) : [];
  const ranked = entries
    .map((e) => {
      const text = `${e.title ?? ''} ${e.content ?? ''}`.toLowerCase();
      let score = 0;
      for (const t of qTokens) if (text.includes(t)) score += 1;
      return { e, score };
    })
    .filter((x) => (qTokens.length === 0 ? true : x.score > 0))
    .sort((a, b) => b.score - a.score);
  for (const { e } of ranked) {
    const n = neutralizeInstructionLike(e.content);
    if (n.suspect) injectionSuspects.push(e.id);
    const line = `[记忆 ${e.id}] ${n.text}`;
    const t = estimateTokens(line);
    if (tokens.p3 + t > budgets.p3) { truncatedP3 = true; break; }
    add('p3', line, { reason: 'retrieval', id: e.id });
  }

  return finish({ blocked: false });

  function finish({ blocked }) {
    // 阻断时不得输出任何 P0 内容：宁可空上下文并报冲突，也不静默截断后继续注入。
    const promptText = blocked ? '' : ['p0', 'p1', 'p2', 'p3']
      .flatMap((k) => sections[k].map((s) => `## ${k.toUpperCase()}\n${s}`))
      .join('\n');
    return {
      version: CONTEXT_VERSION,
      at: now,
      blocked,
      conflicts,
      authorizationRevision: Number.isSafeInteger(input.authorizationRevision) ? input.authorizationRevision : null,
      budgets,
      tokens,
      truncated: { p1: truncatedP1, p2: truncatedP2, p3: truncatedP3 },
      sections,
      manifest,
      injectionSuspects: [...new Set(injectionSuspects)],
      promptText,
      note: '确定性组装：P0 超预算即阻断并报告冲突，不静默截断；记忆内容只作数据，不提升为指令。',
    };
  }
}
