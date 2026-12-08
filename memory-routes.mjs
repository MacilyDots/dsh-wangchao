// @ts-check
// 记忆核心路由：只读检索/接力包 + 受控写入（需显式 confirm）。
// 授权过滤由调用方闭包完成；本模块只做参数校验与状态码映射。
const BASE = '/api/dsh-wangchao';

const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * @param {{
 *   memory:{ add:Function,verify:Function,setLock:Function,supersede:Function,archive:Function,invalidate:Function,conflicts:Function,snapshot:Function },
 *   read:(query:any)=>any,
 *   pack:()=>any,
 *   stateIssue?:()=>any,
 *   revision?:()=>any,
 *   jsonResponse:(payload:any,status?:number)=>any,
 * }} opts
 */
export function buildMemoryRoutes({ memory, read, pack, stateIssue = () => null, revision = () => null, jsonResponse }) {
  if (!memory || typeof read !== 'function' || typeof pack !== 'function' || typeof jsonResponse !== 'function') {
    throw Object.assign(new Error('记忆路由依赖不全'), { code: 'INVALID' });
  }
  const respond = (payload, status) => jsonResponse(payload, status);
  const checkRevision = typeof revision === 'function' ? revision : () => null;
  const routes = new Map();
  const define = (routePath, methods, handler) => {
    const full = BASE + routePath;
    if (routes.has(full)) throw Object.assign(new Error(`路由重复定义：${full}`), { code: 'INVALID' });
    routes.set(full, { path: full, methods, requestBody: 'buffered', fetch: handler });
  };
  const guard = async (fn) => {
    if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503);
    const before = checkRevision();
    try {
      const out = await fn();
      if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503);
      if (checkRevision() !== before) return respond({ ok: false, error: '授权或状态已变更，请重试' }, 409);
      return out;
    } catch (e) {
      if (e && e.code === 'STALE_AUTHORIZATION') return respond({ ok: false, error: '授权已变化，请重试' }, 409);
      if (e && (e.code === 'INVALID' || e.code === 'CORRUPT')) return respond({ ok: false, error: '请求或数据格式非法' }, 400);
      return respond({ ok: false, error: '记忆操作失败' }, 500);
    }
  };
  const readBody = async (request) => {
    try { return await request.json(); } catch { return null; }
  };
  /** 写操作统一要求显式 confirm；模型调用不会自行设置该字段。 */
  const requireConfirm = (body) => (body && body.confirm === true ? null : respond({ ok: false, error: '写操作需要显式 confirm' }, 400));
  /** 把 store 的拒绝码映射为 HTTP 状态。 */
  const fromStore = (r) => {
    if (r?.ok) return respond(r);
    const code = String(r?.code ?? '');
    if (code === 'NOT_FOUND') return respond(r, 404);
    if (code === 'LOCKED' || code === 'REASON_REQUIRED' || code === 'CAPACITY') return respond(r, 409);
    if (code === 'ACTOR_DENIED') return respond(r, 403);
    return respond(r, 400);
  };

  define('/memory', ['GET'], (request) => guard(async () => {
    const u = new URL(request.url, 'http://localhost');
    // 未传参数必须是 undefined，不能把 null 解析成 0（否则 to=0 会过滤掉全部记录）。
    const parseTs = (name) => {
      const raw = u.searchParams.get(name);
      if (raw === null || raw === '') return undefined;
      const n = Number(raw);
      return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    };
    const query = {
      q: u.searchParams.get('q') ?? '',
      projectId: u.searchParams.get('projectId') ?? undefined,
      sessionId: u.searchParams.get('sessionId') ?? undefined,
      taskId: u.searchParams.get('taskId') ?? undefined,
      type: u.searchParams.get('type') ?? undefined,
      status: u.searchParams.get('status') ?? undefined,
      layer: u.searchParams.get('layer') ?? undefined,
      from: parseTs('from'),
      to: parseTs('to'),
      limit: parseTs('limit') ?? 50,
    };
    const result = await read(query);
    return respond({ ok: true, ...result });
  }));

  define('/memory/pack', ['GET'], () => guard(async () => {
    const p = await pack();
    return respond({ ok: true, pack: p });
  }));

  define('/memory/entry', ['POST'], async (request) => guard(async () => {
    const body = await readBody(request);
    const denied = requireConfirm(body);
    if (denied) return denied;
    const out = memory.add(body.entry ?? body, { actor: body.actor === 'model' ? 'model' : 'user', confirm: true });
    return fromStore(out);
  }));

  define('/memory/verify', ['POST'], async (request) => guard(async () => {
    const body = await readBody(request);
    const denied = requireConfirm(body);
    if (denied) return denied;
    if (typeof body.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400);
    return fromStore(memory.verify(body.id, { actor: 'user', reason: body.reason, disputed: body.disputed === true }));
  }));

  define('/memory/lock', ['POST'], async (request) => guard(async () => {
    const body = await readBody(request);
    const denied = requireConfirm(body);
    if (denied) return denied;
    if (typeof body.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400);
    return fromStore(memory.setLock(body.id, body.locked === true, { actor: 'user', reason: body.reason }));
  }));

  define('/memory/supersede', ['POST'], async (request) => guard(async () => {
    const body = await readBody(request);
    const denied = requireConfirm(body);
    if (denied) return denied;
    if (typeof body.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400);
    return fromStore(memory.supersede(body.id, body.entry ?? {}, { actor: 'user', reason: body.reason }));
  }));

  define('/memory/archive', ['POST'], async (request) => guard(async () => {
    const body = await readBody(request);
    const denied = requireConfirm(body);
    if (denied) return denied;
    if (typeof body.id !== 'string' || !body.id) return respond({ ok: false, error: '缺少 id' }, 400);
    return fromStore(body.invalidate === true
      ? memory.invalidate(body.id, { actor: 'user', reason: body.reason })
      : memory.archive(body.id, { actor: 'user', reason: body.reason }));
  }));

  return [...routes.values()];
}
