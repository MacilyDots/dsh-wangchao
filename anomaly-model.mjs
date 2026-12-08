// @ts-check
// 都察院统一告警模型（纯函数）：把各来源的只读状态归一为可展示的告警，
// 并提供内存去重/状态跟踪（首次、最近、已恢复）。
//
// 边界：
//  - 只做归类与投影，不读盘、不发网络、不调用模型；
//  - 不自动执法、不自动恢复、不自动清锁；
//  - 缺证据记 unknown，不显示为正常；
//  - 已恢复的异常不留在活跃列表。

export const SEVERITY_ORDER = Object.freeze({ high: 0, medium: 1, low: 2 });
/** 最多保留的已恢复记录数。 */
export const MAX_RECOVERED = 50;

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const arr = (v) => (Array.isArray(v) ? v : []);

/** 按 code 前缀归类到展示域。 */
export function typeOfCode(code) {
  const c = String(code ?? '');
  if (/^(guard|policy|lifecycle)\./.test(c)) return 'guard';
  if (/^coverage\./.test(c)) return 'summary';
  if (/^(budget|governance|task|writer)\./.test(c)) return 'budget';
  if (/^admission\./.test(c)) return 'admission';
  if (/^censorate\./.test(c)) return 'censorate';
  return 'other';
}

/** 规则码 → 人工处理建议。未知码给通用建议，不编造。 */
export function adviceOfCode(code) {
  const c = String(code ?? '');
  const table = {
    'guard.not-installed-with-inflight': '存在在途执行但守卫未安装：先停止派发，核查 root 守卫加载状态。',
    'guard.not-installed-idle': '当前无在途执行，守卫未安装可能是正常初始态；需要执行前再确认。',
    'guard.overreach-allowed': '越权子会话调用被放行：立即停止派发并核查守卫规则，不要解冻 Executor。',
    'policy.not-ok': '执行已启用但策略预检未通过：检查执行策略配置与目录权限。执行未启用时该状态是正常默认态，不是故障。',
    'lifecycle.restart-blocked': '存在未确认停止的执行记录：人工核对后再决定是否恢复派发。',
    'budget.gate-init-failed': '预算门禁初始化失败：检查预算配置与账本可读性，门禁未建立前不得派发。',
    'budget.halted': '预算账本已 fail-closed：人工核对账本后按维护流程恢复，不自动清锁。',
    'writer.fail-closed-with-reserved': '写者 fail-closed 但仍有未结算预留：人工核对账本与在途请求，不自动清锁。',
    'task.running-no-budget': '运行中任务缺少预算预留：检查任务派发链路是否绕过预算门禁。',
    'governance.dup-task': '同一任务存在多条预算记录：人工核对重复结算风险。',
  };
  return table[c] ?? '按规则码核查对应状态与证据；证据不足时不要当作已通过。';
}

/**
 * 归一化一条告警。所有字段都做白名单投影，不透出正文/路径/凭据。
 * @param {object} input
 * @returns {object|null}
 */
export function normalizeAnomaly(input) {
  if (!input || typeof input !== 'object') return null;
  const id = str(input.id);
  const source = str(input.source);
  const title = str(input.title);
  if (!id || !source || !title) return null;
  const severity = input.severity === 'high' || input.severity === 'medium' || input.severity === 'low'
    ? input.severity : 'medium';
  const evidence = [];
  for (const e of arr(input.evidence).slice(0, 8)) {
    if (!e || typeof e !== 'object') continue;
    const item = {};
    if (str(e.kind)) item.kind = str(e.kind).slice(0, 24);
    if (str(e.ref)) item.ref = str(e.ref).slice(0, 120);
    if (int(e.seq) !== null) item.seq = int(e.seq);
    if (str(e.at)) item.at = str(e.at).slice(0, 40);
    if (Object.keys(item).length) evidence.push(item);
  }
  return {
    id: id.slice(0, 160),
    source: source.slice(0, 24),
    type: str(input.type)?.slice(0, 24) ?? 'other',
    severity,
    title: title.slice(0, 160),
    detail: str(input.detail)?.slice(0, 300) ?? null,
    status: input.status === 'recovered' ? 'recovered' : 'active',
    evidence: evidence.length ? evidence : null,
    advice: str(input.advice)?.slice(0, 300) ?? null,
  };
}

/**
 * 从各来源状态生成原始告警（未去重）。
 * 每个来源都可以整体缺失；缺失时只生成一条「不可用」，不伪造正常。
 * @param {{censorate?:any, treasury?:any, model?:any, writer?:any, guard?:any, rescue?:any, now?:number}} input
 */
export function buildAnomalies(input = {}) {
  const out = [];
  const push = (a) => { const n = normalizeAnomaly(a); if (n) out.push(n); };

  // ---- 都察院巡检（已由调用方做授权投影） ----
  const censorate = input.censorate;
  if (censorate && Array.isArray(censorate.findings)) {
    for (const f of censorate.findings) {
      if (!f || typeof f !== 'object') continue;
      const code = str(f.code);
      if (!code) continue;
      const ids = arr(f.ids).filter((x) => typeof x === 'string');
      // 「正常默认态」不应按中等告警刷屏：执行未启用时策略未配置是预期状态，降为信息级。
      const isDefaultState = /正常默认态/.test(str(f.detail) ?? '');
      const sev = f.severity === 'violation' ? 'high' : (isDefaultState ? 'low' : 'medium');
      push({
        id: `censorate:${code}:${ids.join('|')}`,
        source: 'censorate',
        type: typeOfCode(code),
        severity: sev,
        title: isDefaultState ? `${str(f.detail) ?? code}（未验证，非故障）` : (str(f.detail) ?? code),
        detail: code,
        evidence: arr(f.records).map((r) => ({ kind: 'ledger', ref: str(r?.source) ?? 'ledger', seq: int(r?.seq) })),
        advice: adviceOfCode(code),
      });
    }
    if (censorate.scopeIncomplete === true) {
      push({
        id: 'censorate:scope-incomplete',
        source: 'censorate', type: 'admission', severity: 'low',
        title: '授权范围不完整，部分结论为「未验证」',
        detail: 'scopeIncomplete',
        advice: '补齐授权范围或按当前可见范围解读巡检结果；不要把未验证当正常。',
      });
    }
  } else if (censorate === null || censorate === undefined) {
    push({
      id: 'censorate:not-ready', source: 'censorate', type: 'censorate', severity: 'medium',
      title: '巡检报告未就绪', detail: 'no-report',
      advice: '等待下一次巡检或检查服务端日志；未就绪不等于通过。',
    });
  }

  // ---- 国库异常 ----
  const t = input.treasury;
  if (t && typeof t === 'object') {
    const cm = t.costMeter ?? null;
    if (cm && (cm.status === 'missing' || cm.status === 'invalid' || cm.status === 'too-large' || cm.status === 'error')) {
      push({
        id: `treasury:cost-meter:${cm.status}`, source: 'treasury', type: 'cost', severity: 'medium',
        title: `本地计价数据源不可用（${cm.status}）`, detail: str(cm.note),
        advice: '检查 cost-meter 账本是否存在/可读；不要把缺失当 0 花费。',
      });
    }
    const budget = t.budget ?? null;
    if (budget && budget.available === false) {
      push({
        id: `treasury:budget:${str(budget.status) ?? 'unavailable'}`, source: 'treasury', type: 'budget', severity: 'low',
        title: `预算账本不可用（${str(budget.status) ?? 'unknown'}）`,
        advice: '确认预算门禁是否已配置；未配置时不得派发真实执行。',
      });
    }
    const unknownCount = int(budget?.unknownCount);
    if (unknownCount !== null && unknownCount > 0) {
      push({
        id: 'treasury:budget:unknown', source: 'treasury', type: 'budget', severity: 'high',
        title: `存在 ${unknownCount} 笔未知费用`, detail: 'unknown-cost',
        advice: '人工核对未知费用来源；未知不是 0，暂停新的真实调用。',
      });
    }
    const observed = t.attribution?.observed ?? null;
    const withoutUsage = int(observed?.withoutUsage);
    if (withoutUsage !== null && withoutUsage > 0) {
      push({
        id: 'treasury:usage-missing', source: 'treasury', type: 'cost', severity: 'medium',
        title: `有 ${withoutUsage} 次调用未取得 usage`, detail: 'usage-missing',
        advice: '这些调用费用不可确认；不要按 0 结算，核对供应商账单。',
      });
    }
    const summaries = t.summaries ?? null;
    if (summaries && (summaries.status === 'invalid' || summaries.status === 'error')) {
      push({
        id: `treasury:summaries:${summaries.status}`, source: 'treasury', type: 'cost', severity: 'low',
        title: '摘要 usage 线索不可读', detail: str(summaries.note),
        advice: '检查 state.json 是否可读；不要把不可读当无费用。',
      });
    }
  }

  // ---- 模型就绪 ----
  const m = input.model;
  if (m && typeof m === 'object') {
    if (m.credentialPresent === true && m.routeVerified !== true) {
      push({
        id: 'model:credential-present-unverified', source: 'model', type: 'model', severity: 'medium',
        title: '凭据存在但路由未验证',
        detail: 'credential-present 不等于供应商鉴权成功',
        advice: '需要一次最小真实调用才能确认鉴权；未获授权前保持「未验证」。',
      });
    }
    if (m.routeVerified === true && m.callSucceeded === false) {
      push({
        id: 'model:call-failed', source: 'model', type: 'model', severity: 'high',
        title: '模型调用失败', detail: str(m.lastError),
        advice: '检查供应商状态与凭据有效性；不要自动重试。',
      });
    }
    if (m.configured === false) {
      push({
        id: 'model:not-configured', source: 'model', type: 'model', severity: 'low',
        title: '未配置真实模型', detail: 'not-configured',
        advice: '只读功能不受影响；需要真实模型时再配置。',
      });
    }
  }

  // ---- Writer Fencing ----
  const w = input.writer;
  if (w && typeof w === 'object') {
    if (w.failClosed) {
      push({
        id: 'writer:fail-closed', source: 'writer', type: 'writer', severity: 'high',
        title: '预算写者已 fail-closed', detail: str(w.failClosed),
        advice: '人工核对账本与锁文件后按维护流程恢复；不要自动清锁或改 epoch。',
      });
    }
    if (w.lockState === 'stale') {
      push({
        id: 'writer:lock-stale', source: 'writer', type: 'writer', severity: 'medium',
        title: '疑似残留写锁', detail: 'lock-present-no-writer',
        advice: '确认没有活动写者后，用维护脚本处理；不要手工删除锁文件。',
      });
    } else if (w.lockState === 'unknown') {
      push({
        id: 'writer:lock-unknown', source: 'writer', type: 'writer', severity: 'medium',
        title: '写锁身份不确定', detail: 'lock-identity-unknown',
        advice: '不要接管写锁；先核对进程与维护脚本输出。',
      });
    }
    if (w.epochState === 'unavailable') {
      push({
        id: 'writer:epoch-unavailable', source: 'writer', type: 'writer', severity: 'medium',
        title: 'epoch 状态不可读', detail: 'epoch-unavailable',
        advice: '检查 stateDir 与维护脚本；不可读时不要继续写账本。',
      });
    }
  }

  // ---- Guard ----
  const g = input.guard;
  if (g && typeof g === 'object') {
    if (g.status === 'unavailable') {
      push({
        id: 'guard:unavailable', source: 'guard', type: 'guard', severity: 'medium',
        title: '守卫状态不可确认', detail: str(g.note),
        advice: '安装文件存在不等于守卫已生效；需要运行时证据（服务/路由/心跳）才能判定。',
      });
    } else if (g.status === 'loaded' && g.rulesOk === false) {
      push({
        id: 'guard:rules-not-ok', source: 'guard', type: 'guard', severity: 'high',
        title: '守卫已加载但规则状态异常', detail: str(g.note),
        advice: '核查守卫规则配置；异常期间不要派发执行。',
      });
    }
    if (g.independentGuard === 'unavailable') {
      push({
        id: 'guard:independent-unavailable', source: 'guard', type: 'guard', severity: 'medium',
        title: '独立 Guard 插件状态不可确认', detail: str(g.note),
        advice: '安装文件存在不等于守卫生效；该插件无路由/服务/日志，需人工用隔离试射确认。',
      });
    }
  } else {
    push({
      id: 'guard:not-observed', source: 'guard', type: 'guard', severity: 'medium',
      title: '未接入守卫状态', detail: 'no-guard-source',
      advice: '本轮未取得可靠守卫接口；该能力标为不可用，不显示为正常。',
    });
  }

  // ---- Session Rescue ----
  const r = input.rescue;
  if (r && typeof r === 'object') {
    if (r.status === 'missing' || r.status === 'incompatible' || r.status === 'error') {
      push({
        id: `rescue:${r.status}`, source: 'rescue', type: 'rescue', severity: 'medium',
        title: `会话恢复能力不可用（${r.status}）`, detail: str(r.note),
        advice: '循环/空轮/熔断/恢复草稿无法观察；不要伪造恢复状态。',
      });
    }
    if (r.loopDetected === true) {
      push({
        id: 'rescue:loop', source: 'rescue', type: 'rescue', severity: 'medium',
        title: '检测到推理重复循环', detail: str(r.evidence),
        advice: '只读展示；不自动重试。需要时人工查看恢复草稿。',
      });
    }
    if (r.emptyRounds > 0) {
      push({
        id: 'rescue:reasoning-empty', source: 'rescue', type: 'rescue', severity: 'medium',
        title: `存在 ${r.emptyRounds} 次 reasoning-only 空轮`, detail: 'reasoning-empty',
        advice: '只读展示；不自动承继或恢复。',
      });
    }
  } else {
    push({
      id: 'rescue:not-observed', source: 'rescue', type: 'rescue', severity: 'medium',
      title: '未接入会话恢复状态', detail: 'no-rescue-source',
      advice: '该能力标为不可用，不显示为正常。',
    });
  }

  // ---- 记忆核心 ----
  const mem = input.memory;
  if (mem && typeof mem === 'object') {
    if (mem.status === 'unavailable') {
      push({
        id: 'memory:unavailable', source: 'memory', type: 'memory', severity: 'medium',
        title: '记忆库不可用', detail: str(mem.note),
        advice: '检查 memory.json 与残留 tmp；不要自动重建或删除，先人工核对。',
      });
    }
    const conflicts = int(mem.conflicts);
    if (conflicts !== null && conflicts > 0) {
      push({
        id: 'memory:conflicts', source: 'memory', type: 'memory', severity: 'medium',
        title: `存在 ${conflicts} 组记忆冲突`, detail: 'version-conflict',
        advice: '冲突只登记不自动裁决；请人工核对原始证据后决定采用哪条。',
      });
    }
    const lockedAnomaly = int(mem.lockedAnomalies);
    if (lockedAnomaly !== null && lockedAnomaly > 0) {
      push({
        id: 'memory:locked-anomaly', source: 'memory', type: 'memory', severity: 'medium',
        title: `${lockedAnomaly} 条锁定记忆状态异常`, detail: 'locked-anomaly',
        advice: '锁定记录被替代或校验失败；不要自动解锁，先核对审计。',
      });
    }
    if (mem.indexStale === true) {
      push({
        id: 'memory:index-stale', source: 'memory', type: 'memory', severity: 'low',
        title: '记忆索引缺失或已过期', detail: 'index-stale',
        advice: '索引是派生数据：重建即可，不视为权威状态；重建前不要用旧索引做历史查询。',
      });
    }
  }

  // ---- 首辅任期 ----
  const term = input.term;
  if (term && typeof term === 'object') {
    if (term.state === 'FAILED') {
      push({
        id: 'term:failed', source: 'term', type: 'term', severity: 'high',
        title: '首辅交接失败', detail: 'term-failed',
        advice: '保留交接证据与恢复能力；不要宣布退休完成，按审计人工处理后再切换。',
      });
    } else if (term.state === 'BLOCKED') {
      push({
        id: 'term:blocked', source: 'term', type: 'term', severity: 'medium',
        title: '首辅任期已阻断', detail: 'term-blocked',
        advice: '阻断期间权威记忆写入被拒绝；确认原因后由用户显式解除。',
      });
    } else if (term.state === 'PREPARING' || term.state === 'VALIDATING' || term.state === 'SWITCH_READY') {
      push({
        id: 'term:transition', source: 'term', type: 'term', severity: 'low',
        title: `首辅换届进行中：${term.state}`, detail: 'term-transition',
        advice: '交接期间旧任期写入权威状态会被拒绝；完成验收后再正式切换。',
      });
    }
    if (term.health && term.health.status === 'prepare') {
      push({
        id: 'term:context-prepare', source: 'term', type: 'term', severity: 'medium',
        title: `上下文占用 ${term.health.percent ?? '?'}%，达到计划退休阈值`, detail: 'context-prepare',
        advice: '这是可调实验参数，不是已验证最优阈值；可准备换届，不自动任命继任者。',
      });
    }
    if (term.dualActive === true) {
      push({
        id: 'term:dual-active', source: 'term', type: 'term', severity: 'high',
        title: '存在多个有效任期', detail: 'dual-active',
        advice: '不得允许两个任期同时拥有首辅写入权限；立即人工核对并阻断其一。',
      });
    }
  }

  return out;
}

/**
 * 内存告警跟踪：去重、首次/最近时间、恢复状态。
 * 不持久化；重启后重新计时（snapshot.note 会说明）。
 */
export function createAnomalyTracker() {
  /** @type {Map<string, any>} */
  const active = new Map();
  /** @type {any[]} */
  let recovered = [];
  let lastAt = null;

  const update = (findings, now = Date.now()) => {
    const seen = new Set();
    for (const f of arr(findings)) {
      const n = normalizeAnomaly(f);
      if (!n) continue;
      seen.add(n.id);
      const prev = active.get(n.id);
      active.set(n.id, prev
        ? { ...n, firstAt: prev.firstAt, lastAt: now, seen: prev.seen + 1 }
        : { ...n, firstAt: now, lastAt: now, seen: 1 });
    }
    // 上一轮活跃但本轮未出现 → 已恢复，移出活跃列表。
    for (const [id, rec] of [...active.entries()]) {
      if (seen.has(id)) continue;
      active.delete(id);
      recovered = [{ ...rec, status: 'recovered', recoveredAt: now }, ...recovered].slice(0, MAX_RECOVERED);
    }
    lastAt = now;
    return snapshot();
  };

  const snapshot = () => {
    const list = [...active.values()].sort((a, b) => {
      const d = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
      return d !== 0 ? d : a.firstAt - b.firstAt;
    });
    const counts = { high: 0, medium: 0, low: 0, active: list.length, recovered: recovered.length };
    for (const a of list) counts[a.severity] = (counts[a.severity] ?? 0) + 1;
    return {
      at: lastAt,
      counts,
      active: list,
      recovered: recovered.slice(0, MAX_RECOVERED),
      note: '内存跟踪：首次/最近时间为本次进程内观测；重启后重新计时。已恢复项不再计入活跃。',
    };
  };

  return { update, snapshot };
}
