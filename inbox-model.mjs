// @ts-check
// 统一奏折收件箱：只读投影，消费各模块权威状态，不建第二套审批库。
// 每个事项用稳定 ID 引用原模块记录；审批仍在原模块完成。
import { SEVERITY_ORDER } from './anomaly-model.mjs';

const SEVERITIES = Object.freeze(Object.keys(SEVERITY_ORDER));

export const INBOX_STATES = Object.freeze(['open', 'acknowledged', 'approved', 'rejected', 'returned', 'handled', 'recovered', 'revoked', 'expired']);
/** 读取与审批是两件事：本模块只提供「阅读/定位」，不做审批写入。 */
export const INBOX_ACTION_NOTE = '本收件箱只读：阅读不等于审批，确认告警不等于解除故障；实际处理请到对应模块完成。';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

function item({ id, source, type, state = 'open', severity = 'low', at = null, title, detail = null, evidence = [], actions = [], moduleRef = null }) {
  return {
    id: str(id), source, type, state,
    severity: SEVERITIES.includes(severity) ? severity : 'low',
    at: int(at), title: str(title) ?? type,
    detail: detail ? String(detail).slice(0, 300) : null,
    evidence: Array.isArray(evidence) ? evidence.slice(0, 8) : [],
    actions: Array.isArray(actions) ? actions.slice(0, 4) : [],
    moduleRef,
  };
}

/**
 * @param {{
 *   anomalies?: {active?:any[], recovered?:any[]}|null,
 *   term?: {current?:any, handoff?:any, health?:any}|null,
 *   memory?: {conflicts?:number, entries?:number}|null,
 *   treasury?: {budget?:any, costMeter?:any, summaries?:any}|null,
 *   tasks?: any[]|null,
 *   now?: number,
 * }} input
 */
export function buildInbox(input = {}) {
  const items = [];
  const seen = new Set();
  // 跨源去重：同一权威记录的同一风险只保留一条；不同风险（不同 ref）不合并。
  const push = (x) => {
    if (!x || !x.id) return;
    const key = `${x.moduleRef?.module ?? x.source}:${x.moduleRef?.ref ?? x.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(x);
  };
  const now = int(input.now) ?? Date.now();

  // 先收模块专属事项（换届/冲突/任务），再收统一告警：告警与专属事项同源时以专属事项为准。
  const cur = input.term?.current ?? null;
  if (cur && ['PREPARING', 'VALIDATING', 'SWITCH_READY', 'BLOCKED', 'FAILED'].includes(cur.state)) {
    push(item({
      id: `inbox:term:${cur.id}:${cur.state}`,
      source: 'term', type: 'succession',
      state: 'open',
      severity: cur.state === 'FAILED' ? 'high' : (cur.state === 'BLOCKED' ? 'medium' : 'medium'),
      at: cur.stateAt ?? now,
      title: `首辅换届：${cur.stateLabel ?? cur.state}`,
      detail: `任期 ${cur.id}（第 ${cur.seq} 任 · ${cur.name}）`,
      evidence: [], actions: [{ kind: 'navigate', target: 'term' }],
      moduleRef: { module: 'term', ref: cur.id },
    }));
  }

  const conflicts = int(input.memory?.conflicts);
  if (conflicts !== null && conflicts > 0) {
    push(item({
      id: `inbox:memory:conflicts:${conflicts}`,
      source: 'memory', type: 'conflict', state: 'open', severity: 'medium', at: now,
      title: `记忆冲突 ${conflicts} 组`,
      detail: '冲突只登记不自动裁决，请到翰林院核对原始证据。',
      actions: [{ kind: 'navigate', target: 'memory' }],
      moduleRef: { module: 'memory', ref: 'conflicts' },
    }));
  }

  for (const t of input.tasks ?? []) {
    if (!t || !t.id) continue;
    if (t.status !== 'failed' && t.status !== 'blocked') continue;
    push(item({
      id: `inbox:task:${t.id}`,
      source: 'task', type: 'task', state: 'open',
      severity: t.status === 'failed' ? 'high' : 'medium',
      at: int(t.updatedAt) ?? now,
      title: `${t.status === 'failed' ? '任务失败' : '任务阻塞'}：${t.content ?? t.id}`,
      actions: [{ kind: 'navigate', target: 'work' }],
      moduleRef: { module: 'task', ref: t.id },
    }));
  }

  // 都察院 / 国库 / 记忆 / 任期 的统一告警：只投影活跃项，已恢复不进入待办。
  for (const a of input.anomalies?.active ?? []) {
    if (!a || !a.id) continue;
    const severity = a.severity === 'high' ? 'high' : (a.severity === 'medium' ? 'medium' : 'low');
    push(item({
      id: `inbox:${a.id}`,
      source: a.source ?? 'censorate', type: a.type ?? 'anomaly', state: 'open',
      severity, at: a.lastAt ?? a.firstAt ?? now,
      title: a.title ?? a.id, detail: a.detail ?? null,
      evidence: a.evidence ?? [],
      actions: [{ kind: 'navigate', target: a.source === 'term' ? 'term' : (a.source === 'memory' ? 'memory' : (a.source === 'treasury' ? 'treasury' : 'censorate')) }],
      moduleRef: { module: a.source ?? 'censorate', ref: a.id },
    }));
  }

  // 国库：预算或计价不可用是待办；可用不产生事项。
  const budget = input.treasury?.budget ?? null;
  if (budget && budget.available === false) {
    push(item({
      id: 'inbox:treasury:budget-unavailable',
      source: 'treasury', type: 'budget', state: 'open', severity: 'medium', at: now,
      title: '预算账本不可用', detail: budget.note ?? '预算或任务授权不可确认',
      actions: [{ kind: 'navigate', target: 'treasury' }],
      moduleRef: { module: 'treasury', ref: 'budget' },
    }));
  }
  const cost = input.treasury?.costMeter ?? null;
  if (cost && ['missing', 'invalid', 'unavailable'].includes(cost.status)) {
    push(item({
      id: `inbox:treasury:cost-${cost.status}`,
      source: 'treasury', type: 'cost', state: 'open', severity: 'medium', at: now,
      title: `本地计价数据源${cost.status === 'missing' ? '不可用' : '异常'}`,
      detail: cost.note ?? null,
      actions: [{ kind: 'navigate', target: 'treasury' }],
      moduleRef: { module: 'treasury', ref: 'costMeter' },
    }));
  }

  items.sort((a, b) => ((SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9)) || ((b.at ?? 0) - (a.at ?? 0)));
  const counts = {
    total: items.length,
    high: items.filter((x) => x.severity === 'high').length,
    medium: items.filter((x) => x.severity === 'medium').length,
    low: items.filter((x) => x.severity === 'low').length,
    open: items.filter((x) => x.state === 'open').length,
  };
  return { items, counts, note: INBOX_ACTION_NOTE };
}
