// @ts-check
// 国库只读数据源：cost-meter 本地计价（估算）、既有预算实例快照、摘要 usage 线索。
// 不读凭据、不发网络、不写账本；quota-pill 由前端同源直连，本模块不重复实现。
import fs from 'node:fs';
import path from 'node:path';

const COUNTERS = ['cost', 'apiCost', 'costCny', 'apiCostCny', 'calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'];
const STATUSES = ['reserved', 'settled', 'unknown'];
const TRUST = { costMeter: 'local-estimate', budgets: 'local-gate', summaries: 'local-estimate' };
const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const sumOrNull = (values) => values.every((v) => num(v) !== null) ? values.reduce((a, b) => a + b, 0) : null;
const localDay = (time) => {
  const d = new Date(time);
  if (!Number.isFinite(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 授权范围：函数、Set、数组都接受；未注入返回 null（不读账本、不把未授权当 0）。 */
function scopeFilter(scope) {
  if (typeof scope === 'function') return scope;
  if (scope instanceof Set) return (id) => scope.has(id);
  if (Array.isArray(scope)) { const set = new Set(scope); return (id) => set.has(id); }
  if (obj(scope) && typeof scope.isAllowed === 'function') return scope.isAllowed;
  const ids = obj(scope) ? (scope.allowedSessionIds ?? scope.sessions) : null;
  if (ids instanceof Set) return (id) => ids.has(id);
  if (Array.isArray(ids)) { const set = new Set(ids); return (id) => set.has(id); }
  return null;
}

/**
 * @param {{stateDir:string,dshHome?:string,fsImpl?:any,now?:()=>number,cacheTtlMs?:number,maxLedgerBytes?:number}} options
 */
export function createTreasurySources({
  stateDir, dshHome = process.env.DSH_HOME ?? '', fsImpl = fs, now = Date.now, cacheTtlMs = 15_000, maxLedgerBytes = 64 * 1024 * 1024,
}) {
  const sources = [
    { id: 'costMeter', label: '本地规则计价（估算）', trust: TRUST.costMeter },
    { id: 'budgets', label: '预算占用（本地门禁）', trust: TRUST.budgets },
    { id: 'summaries', label: '摘要 usage 费用线索', trust: TRUST.summaries },
  ];
  /** @type {{key:string,at:number,value:any}|null} 单条有界缓存，不缓存投影。 */
  let ledgerCache = null;

  async function statOf(file) {
    try { return await fsImpl.promises.stat(file); } catch { return null; }
  }
  async function readText(file) {
    return fsImpl.promises.readFile(file, 'utf8');
  }
  async function readJson(file) {
    const stat = await statOf(file);
    if (!stat) return { status: 'missing', observedAt: null, value: null, mtimeMs: null, size: null, note: '数据文件不存在' };
    try {
      const raw = await readText(file);
      return { status: 'ok', observedAt: num(stat.mtimeMs), value: JSON.parse(String(raw)), mtimeMs: stat.mtimeMs, size: stat.size, note: null };
    } catch (error) {
      const invalid = error instanceof SyntaxError;
      return { status: invalid ? 'invalid' : 'error', observedAt: num(stat.mtimeMs), value: null,
        mtimeMs: null, size: stat.size, note: invalid ? '数据文件 JSON 损坏' : '数据文件不可读' };
    }
  }

  /** 单文件有界缓存：按 mtime+size+TTL 复用；超过上限直接降级，不整文件读入。 */
  async function readLedger() {
    const file = path.join(dshHome, 'storages', 'cost-meter', 'ledger.json');
    const stat = await statOf(file);
    if (!stat) return { status: 'missing', observedAt: null, value: null, note: 'cost-meter ledger 不存在' };
    if (stat.size > maxLedgerBytes) {
      return { status: 'too-large', observedAt: num(stat.mtimeMs), value: null, note: `ledger 超过有界读取上限（${maxLedgerBytes} B）` };
    }
    const key = `${stat.mtimeMs}:${stat.size}`;
    if (ledgerCache && ledgerCache.key === key && now() - ledgerCache.at <= cacheTtlMs) {
      return { status: 'ok', observedAt: num(stat.mtimeMs), value: ledgerCache.value, note: null, cached: true };
    }
    const loaded = await readJson(file);
    if (loaded.status === 'ok') ledgerCache = { key, at: now(), value: loaded.value };
    return { status: loaded.status, observedAt: loaded.observedAt, value: loaded.value, note: loaded.note };
  }

  /**
   * cost-meter：只按注入的授权范围从会话记录重算，不读日桶全局合计，也不投影会话明细。
   * @param {{scope?:any}} [opts]
   */
  async function costMeter({ scope } = {}) {
    const allowed = scopeFilter(scope);
    if (!allowed) return { status: 'unavailable', observedAt: new Date(now()).toISOString(), path: null, data: null,
      note: '未注入授权范围，未读取任何费用记录' };
    const loaded = await readLedger();
    const base = { status: loaded.status, observedAt: loaded.observedAt, path: null, data: null, note: loaded.note };
    if (loaded.status !== 'ok') return base;
    const ledger = loaded.value;
    if (!obj(ledger) || !obj(ledger.days)) return { ...base, status: 'invalid', note: 'ledger 缺少有效 days 对象' };
    const today = localDay(now());
    const todayStart = today ? Date.parse(`${today}T00:00:00`) : NaN;
    const rows = [];
    const counts = { allowed: 0, excluded: 0 };
    let incompleteDays = 0;
    let dayCount = 0;
    for (const [key, bucket] of Object.entries(ledger.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !obj(bucket)) continue;
      const delta = todayStart - Date.parse(`${key}T00:00:00`);
      if (!Number.isFinite(delta) || delta < 0 || delta >= 30 * 86400000) continue;
      dayCount += 1;
      if (!Array.isArray(bucket.sessions)) { incompleteDays += 1; continue; }
      for (const session of bucket.sessions) {
        if (!obj(session) || typeof session.id !== 'string') continue;
        if (!allowed(session.id)) { counts.excluded += 1; continue; }
        counts.allowed += 1;
        rows.push(session);
      }
    }
    const aggregate = (list) => Object.fromEntries(COUNTERS.map((key) => [key, sumOrNull(list.map((row) => row?.[key]))]));
    const notes = [];
    // 今日无账本桶 ≠ 今日花费为 0：没有记录就是 null，由展示层标注「今日无记录」。
    // 日桶顶层合计是全局值，不能用于授权范围统计；只认会话明细行。
    const todayBucket = today ? ledger.days[today] : null;
    let todayData = null;
    if (obj(todayBucket) && Array.isArray(todayBucket.sessions)) {
      const todayRows = todayBucket.sessions.filter((s) => obj(s) && typeof s.id === 'string' && allowed(s.id));
      todayData = aggregate(todayRows);
    } else if (obj(todayBucket)) {
      notes.push('今日账本缺少会话明细，今日合计为 null（不能用全局合计冒充授权范围）');
    }
    const last30 = incompleteDays || dayCount === 0 ? Object.fromEntries(COUNTERS.map((key) => [key, null])) : aggregate(rows);
    if (incompleteDays) notes.push(`有 ${incompleteDays} 天缺少会话记录，近 30 天合计为 null`);
    if (today && !obj(ledger.days[today])) notes.push('今日无账本记录，今日合计为 null（不是 0）');
    if (dayCount === 0) notes.push('近 30 天无账本记录，合计为 null');
    notes.push('仅统计注入授权范围内的会话；不是服务商账单');
    return { ...base, note: notes.join('；'),
      data: { date: today, today: todayData, last30Days: last30, last30DayCount: dayCount,
        authorizedSessionRecords: counts.allowed } };
  }

  async function entriesOf(execBudget) {
    if (Array.isArray(execBudget)) return execBudget;
    if (!obj(execBudget)) return null;
    const raw = typeof execBudget.auditEntries === 'function' ? await execBudget.auditEntries() : execBudget.auditEntries;
    return Array.isArray(raw) ? raw : null;
  }

  /**
   * 预算：只消费既有实例报告，不复刻校验、不打开 writer；没有实例就是 unavailable。
   * @param {{execBudget?:any,governance?:any,gate?:any}} [opts]
   */
  async function budgets({ execBudget = null, governance = null, gate = null } = {}) {
    const observedAt = new Date(now()).toISOString();
    const out = {};
    const summarize = (entries, kind, limitUsd) => {
      const counts = Object.fromEntries(STATUSES.map((s) => [s, entries.filter((e) => obj(e) && e.status === s).length]));
      const estimates = entries.map((e) => e?.estimateUsd);
      const actualKey = kind === 'exec' ? 'actualUsd' : 'actualEstimateUsd';
      const actuals = entries.filter((e) => obj(e) && e.status === 'settled').map((e) => e[actualKey]);
      const today = localDay(now());
      const notes = [];
      if (estimates.some((v) => num(v) === null)) notes.push('部分条目缺少估算金额，estimateUsd 合计为 null');
      if (actuals.some((v) => num(v) === null)) notes.push('部分已结算条目缺少实际金额，actualUsd 合计为 null');
      const unknown = entries.filter((e) => obj(e) && e.status === 'unknown');
      return {
        counts, estimateUsd: sumOrNull(estimates), actualUsd: sumOrNull(actuals),
        limitUsd: num(limitUsd),
        todayEntries: entries.filter((e) => obj(e) && localDay(e.createdAt) === today).length,
        unknownReasons: unknown.slice(0, 5).map((e) => typeof e.reason === 'string' ? e.reason : null),
        note: notes.length ? notes.join('；') : null,
      };
    };
    const execEntries = await entriesOf(execBudget);
    if (execEntries) {
      const data = summarize(execEntries, 'exec', execBudget?.limitUsd);
      out.execBudget = { status: 'ok', observedAt, path: null, data, note: data.note };
    } else {
      out.execBudget = { status: 'unavailable', observedAt, path: null, data: null, note: '未注入 exec-budget 实例（auditEntries）' };
    }
    let govSnapshot = null;
    if (obj(governance) && typeof governance.snapshot === 'function') {
      try { govSnapshot = await governance.snapshot(); }
      catch { out.governance = { status: 'error', observedAt, path: null, data: null, note: 'governance.snapshot 读取失败' }; }
    }
    if (!out.governance) {
      if (govSnapshot && Array.isArray(govSnapshot.entries)) {
        const data = summarize(govSnapshot.entries, 'gov', govSnapshot.limitUsd);
        data.usedEstimateUsd = num(govSnapshot.usedEstimateUsd);
        data.unknownCount = num(govSnapshot.unknownCount);
        out.governance = { status: 'ok', observedAt, path: null, data, note: data.note };
      } else {
        out.governance = { status: 'unavailable', observedAt, path: null, data: null, note: '未注入 governance.snapshot 或返回无效' };
      }
    }
    let gateState = null;
    if (typeof gate === 'function') { try { gateState = await gate(); } catch { gateState = null; } }
    else if (gate !== null && gate !== undefined) gateState = gate;
    out.gate = { status: gateState ? 'ok' : 'unavailable', observedAt, path: null,
      data: gateState && typeof gateState === 'object' ? gateState : null,
      note: gateState ? null : '未注入执行门禁状态' };
    return out;
  }

  /**
   * 摘要：只读当前 stateDir 的 state.json，只统计授权可见会话；不回退到其它实例目录。
   * 无 scope 时返回 unavailable，避免把全部会话的摘要元数据投影出去。
   * @param {{scope?:any}} [opts]
   */
  async function summaries({ scope } = {}) {
    const allowed = scopeFilter(scope);
    if (!allowed) return { status: 'unavailable', observedAt: new Date(now()).toISOString(), path: null, data: null,
      note: '未注入授权范围，未读取摘要记录' };
    const loaded = await readJson(path.join(stateDir, 'state.json'));
    const result = { status: loaded.status, observedAt: loaded.observedAt, path: null, data: null, note: loaded.note };
    if (loaded.status !== 'ok') return result;
    const state = loaded.value;
    if (!obj(state) || !obj(state.summaries)) return { ...result, status: 'invalid', note: 'state 缺少有效 summaries 对象' };
    const scoped = Object.entries(state.summaries).filter(([sid]) => allowed(sid));
    const versions = scoped.flatMap(([, v]) => Array.isArray(v) ? v : []);
    const withUsage = versions.filter((v) => obj(v) && (v.usage !== undefined || v.costUsd !== undefined));
    const costs = withUsage.map((v) => num(v.costUsd));
    const modelDistribution = {};
    const dateDistribution = {};
    for (const v of withUsage) {
      const provider = typeof v.model?.provider === 'string' ? v.model.provider : null;
      const model = typeof v.model?.model === 'string' ? v.model.model : null;
      if (provider && model) {
        const key = `${provider}:${model}`;
        modelDistribution[key] = (modelDistribution[key] ?? 0) + 1;
      }
      const day = Number.isFinite(v.at) ? localDay(v.at) : null;
      if (day) dateDistribution[day] = (dateDistribution[day] ?? 0) + 1;
    }
    const runs = obj(state.summaryRuns)
      ? Object.entries(state.summaryRuns).filter(([sid]) => allowed(sid)).flatMap(([, v]) => Array.isArray(v) ? v : [])
      : [];
    const summaryRuns = Object.fromEntries(['intent', 'sent', 'unknown'].map((stateName) => [stateName, runs.filter((r) => r?.state === stateName).length]));
    const notes = [];
    if (costs.some((v) => v === null)) notes.push('部分摘要缺少 costUsd，合计为 null');
    if (!obj(state.summaryRuns)) notes.push('summaryRuns 缺失，未知费用线索不可确认');
    result.note = notes.length ? notes.join('；') : null;
    result.data = {
      versionsWithUsageOrCost: withUsage.length,
      costUsd: sumOrNull(costs), modelDistribution, dateDistribution, summaryRuns,
      note: 'intent/sent/unknown 是已发出但结果未知的费用线索，不是 0',
    };
    return result;
  }

  /**
   * 四源快照。scope 必须由调用方按当前授权范围注入；预算实例由调用方注入。
   * @param {{scope?:any,execBudget?:any,governance?:any,gate?:any}} [opts]
   */
  async function snapshot({ scope, execBudget = null, governance = null, gate = null } = {}) {
    const [c, b, s] = await Promise.all([
      costMeter({ scope }), budgets({ execBudget, governance, gate }), summaries({ scope }),
    ]);
    const budgetStatus = Object.values(b).every((x) => x.status === 'ok') ? 'ok'
      : Object.values(b).some((x) => x.status === 'error' || x.status === 'invalid') ? 'error' : 'partial';
    const budgetNote = Object.values(b).filter((x) => x.note).map((x) => x.note).join('；') || null;
    return {
      generatedAt: new Date(now()).toISOString(),
      revision: typeof scope?.revision === 'function' ? num(scope.revision()) : null,
      costMeter: { ...c, trust: TRUST.costMeter },
      budgets: { status: budgetStatus, observedAt: new Date(now()).toISOString(), note: budgetNote, trust: TRUST.budgets, data: b },
      summaries: { ...s, trust: TRUST.summaries },
    };
  }

  return { sources: () => sources.map((x) => ({ ...x })), costMeter, budgets, summaries, snapshot };
}
