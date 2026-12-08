// @ts-check
// 国库宿主调用观察账本（只读旁路）。
//
// 为什么需要它：alpha.5.2 真实验证发现「首辅宿主通道未进入插件账本」。
// 根因（实测）：exec-budget 只拦执行子会话；首辅/翰林院的真实模型调用走
// `llm.prepareCall(...).stream(...)`，不经 agent loop，也不 append `assistant/message`，
// 因此宿主 usage 事件与会话日志都看不到它，预算账本自然也收不到。
//
// 官方 seam：`dsh-llm` 的 `LlmRuntime.stream()` 与 `prepareCall(...).stream()` 都经过
// Cordis `llm/stream` waterfall。这里注册一个**纯旁路**观察者：透传 options 与原流，
// 只在流结算时记一次 usage 事实（最后一次 usage chunk 为准）。
//
// 边界（必须保持）：
//  - 不修改 options、不吞 chunk、不 throw、不重试、不拦截请求；
//  - 不参与预算结算，不写 exec-budget / governance / cost-meter / state.json，也不新增持久化写入器；
//  - 只记录本插件明确持有的会话（首辅/翰林院/执行子会话）：普通会话不进账本，避免跨授权面；
//  - 进程生命周期计数与最近 500 条滚动窗口严格分离，withoutUsage 不跨周期计算；
//  - 记录的是 usage 事实与归因，不是「供应商实际扣费」；金额一律标注为本地估算。
import crypto from 'node:crypto';

/** 滚动窗口大小。 */
export const MAX_MEMORY_ENTRIES = 500;

const isTokenCount = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** 只接受严格合法的 usage；缺失/非法返回 null，绝不当 0。 */
export function parseObservedUsage(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usage;
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) return null;
  const out = { inputTokens, outputTokens };
  if (cacheReadTokens !== undefined) {
    if (!isTokenCount(cacheReadTokens)) return null;
    out.cacheReadTokens = cacheReadTokens;
  }
  if (cacheWriteTokens !== undefined) {
    if (!isTokenCount(cacheWriteTokens)) return null;
    out.cacheWriteTokens = cacheWriteTokens;
  }
  return out;
}

/**
 * @param {object} opts
 * @param {(sessionId: string|null) => ({role?:string|null, taskId?:string|null, project?:string|null, purpose?:string|null}|null)} [opts.attribute]
 *        归因由插件闭包注入（只读共享映射），不采信请求体字段。返回 null 表示该会话不属于王朝范围，不记账。
 * @param {() => number} [opts.now] 测试注入
 */
export function createTreasuryUsageLog(opts) {
  const { attribute } = opts ?? {};
  const now = opts?.now ?? Date.now;
  /** @type {any[]} 最近 500 条滚动窗口（只含本插件明确持有的会话） */
  let entries = [];
  /** 进程生命周期计数：每次请求结算一次，与窗口分离 */
  const lifetime = { observedCalls: 0, withUsage: 0, withoutUsage: 0, malformedUsage: 0, outOfScope: 0 };
  let listener = null;
  let installed = false;
  let disposed = false;

  const attributionOf = (sessionId) => {
    try {
      const a = typeof attribute === 'function' ? attribute(sessionId) : null;
      // 明确返回 null = 不属于王朝范围；不把宿主其它会话的用量混进国库。
      if (a === null) return null;
      return a && typeof a === 'object' ? {
        role: typeof a.role === 'string' ? a.role : null,
        taskId: typeof a.taskId === 'string' ? a.taskId : null,
        project: typeof a.project === 'string' ? a.project : null,
        purpose: typeof a.purpose === 'string' ? a.purpose : null,
      } : { role: null, taskId: null, project: null, purpose: null };
    } catch {
      return null;
    }
  };

  const record = (rec) => {
    if (disposed) return;
    const usage = parseObservedUsage(rec?.usage);
    const attr = attributionOf(rec?.sessionId ?? null);
    if (attr === null) return;
    const entry = {
      at: now(),
      sessionId: typeof rec?.sessionId === 'string' ? rec.sessionId.slice(0, 120) : null,
      provider: typeof rec?.provider === 'string' ? rec.provider.slice(0, 80) : null,
      model: typeof rec?.model === 'string' ? rec.model.slice(0, 80) : null,
      purpose: attr.purpose ?? (typeof rec?.purpose === 'string' ? rec.purpose.slice(0, 40) : null),
      role: attr.role,
      taskId: attr.taskId,
      project: attr.project,
      usage: usage,
      usageMissing: usage === null,
    };
    entries = entries.length >= MAX_MEMORY_ENTRIES ? [...entries.slice(1), entry] : [...entries, entry];
  };

  /**
   * 安装 waterfall 监听。重复调用返回同一个 disposer，不重复注册。
   * @param {(event:string, fn:Function) => any} on
   */
  const install = (on) => {
    if (typeof on !== 'function') throw new Error('国库观察账本缺少事件注册函数');
    if (installed && listener !== null) return listener;
    // dispose 后可以再次安装（重载语义）；未安装期间 disposed 仍阻止 record。
    disposed = false;
    const fn = (options, next) => {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId : null;
      const attr = attributionOf(sessionId);
      if (attr === null) {
        // 宿主其它会话：既不进窗口也不进生命周期计数，避免跨授权面统计。
        lifetime.outOfScope += 1;
        return next();
      }
      lifetime.observedCalls += 1;
      const base = {
        sessionId,
        provider: typeof options?.provider === 'string' ? options.provider : null,
        model: typeof options?.model === 'string' ? options.model : null,
        purpose: typeof options?.purpose === 'string' ? options.purpose : null,
      };
      // next() 的同步异常原样抛出：预算 Fail-Closed 拒绝发生在这里，不能被旁路吞掉。
      // 同步拒绝 = 请求没发出，回滚计数。
      let inner;
      try {
        inner = next();
      } catch (e) {
        lifetime.observedCalls -= 1;
        throw e;
      }
      let sawUsage = false;
      let lastUsage = undefined;
      let invalidUsage = false;
      return (async function* observed() {
        try {
          for await (const chunk of inner) {
            if (chunk && chunk.type === 'usage') {
              sawUsage = true;
              lastUsage = chunk.usage;
              if (parseObservedUsage(chunk.usage) === null) invalidUsage = true;
            }
            yield chunk;
          }
        } finally {
          // 正常结束 / 异常 / 取消都只结算一次；异常与取消语义不变（不吞、不改）。
          if (sawUsage) lifetime.withUsage += 1;
          else lifetime.withoutUsage += 1;
          if (invalidUsage) lifetime.malformedUsage += 1;
          record({ ...base, usage: sawUsage ? lastUsage : null });
        }
      })();
    };
    const registrated = on('llm/stream', fn);
    // 包装成一次性 disposer：注销监听的同时重置安装状态，允许后续重装且不会重复注册。
    const disposeOnce = () => {
      if (listener !== disposeOnce) return;
      listener = null;
      installed = false;
      try { if (typeof registrated === 'function') registrated(); } catch {}
    };
    listener = disposeOnce;
    installed = true;
    return disposeOnce;
  };

  function snapshot() {
    const byRole = new Map();
    const byModel = new Map();
    const byPurpose = new Map();
    let windowWithUsage = 0;
    let windowWithoutUsage = 0;
    for (const e of entries) {
      if (e.usageMissing) windowWithoutUsage += 1;
      else windowWithUsage += 1;
      for (const [map, key] of [
        [byRole, e.role ?? 'unattributed'],
        [byModel, e.model ?? 'unknown'],
        [byPurpose, e.purpose ?? 'unspecified'],
      ]) {
        const cur = map.get(key) ?? { key, count: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, withoutUsage: 0 };
        cur.count += 1;
        if (e.usageMissing) cur.withoutUsage += 1;
        else {
          cur.inputTokens += e.usage.inputTokens;
          cur.outputTokens += e.usage.outputTokens;
          cur.cacheReadTokens += e.usage.cacheReadTokens ?? 0;
          cur.cacheWriteTokens += e.usage.cacheWriteTokens ?? 0;
        }
        map.set(key, cur);
      }
    }
    return {
      status: 'ok',
      installed: installed && !disposed,
      observedAt: entries.length ? entries[entries.length - 1].at : null,
      lifetime: { ...lifetime },
      window: {
        size: entries.length,
        maxSize: MAX_MEMORY_ENTRIES,
        withUsage: windowWithUsage,
        withoutUsage: windowWithoutUsage,
        byRole: [...byRole.values()],
        byModel: [...byModel.values()],
        byPurpose: [...byPurpose.values()],
      },
      note: 'lifetime=进程生命周期单次结算计数；window=最近 500 条滚动窗口，两者不交叉计算。'
        + '只记 usage 事实与归因，不参与预算结算、不持久化；重启后清空',
      recent: entries.slice(-20),
    };
  }

  /** 幂等卸载：先经 disposer 注销事件监听，再标记 disposed。重复调用无副作用。 */
  const dispose = () => {
    if (disposed) return;
    const d = listener;
    if (typeof d === 'function') {
      try { d(); } catch {}
    }
    disposed = true;
    installed = false;
    listener = null;
  };

  return { record, install, snapshot, dispose };
}

/** 生成一次观察记录的稳定幂等键（会话 + 时间 + 用量五桶）。 */
export function usageFingerprint(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const u = entry.usage ?? {};
  const key = [
    entry.sessionId ?? '', entry.at ?? '', entry.provider ?? '', entry.model ?? '',
    u.inputTokens ?? '', u.outputTokens ?? '', u.cacheReadTokens ?? '', u.cacheWriteTokens ?? '',
  ].join('|');
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}
