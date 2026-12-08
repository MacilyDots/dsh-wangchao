// @ts-check
// 国库独立只读路由：沿用 project-routes.mjs 的注册模式；投影由调用方闭包注入。
// 发送前后各复核一次 stateIssue 与 revision，避免把陈旧授权快照发出去。
const BASE = '/api/dsh-wangchao';

/**
 * @param {{treasury:(()=>any)|{snapshot:()=>any},stateIssue?:()=>any,revision?:()=>any,jsonResponse:(payload:any,status?:number)=>any}} opts
 */
export function buildTreasuryRoutes({ treasury, stateIssue = () => null, revision = () => null, jsonResponse }) {
  if (!treasury || (typeof treasury !== 'function' && typeof treasury.snapshot !== 'function') || typeof jsonResponse !== 'function') {
    throw Object.assign(new Error('国库路由依赖不全'), { code: 'INVALID' });
  }
  const project = typeof treasury === 'function' ? treasury : () => treasury.snapshot();
  const checkRevision = typeof revision === 'function' ? revision : () => null;
  const respond = (payload, status) => jsonResponse(payload, status);
  const routes = new Map();
  const define = (routePath, methods, handler) => {
    const full = BASE + routePath;
    if (routes.has(full)) throw Object.assign(new Error(`路由重复定义：${full}`), { code: 'INVALID' });
    routes.set(full, { path: full, methods, requestBody: 'buffered', fetch: handler });
  };

  define('/treasury', ['GET'], async () => {
    if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503);
    const before = checkRevision();
    let payload;
    try {
      payload = await project();
    } catch (e) {
      // 授权变化是客户端可重试状态，不是服务端故障；不能把旧授权范围的数据当 200 发出。
      if (e && e.code === 'STALE_AUTHORIZATION') return respond({ ok: false, error: '授权已变化，请重试' }, 409);
      return respond({ ok: false, error: '国库投影失败' }, 500);
    }
    if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503);
    if (checkRevision() !== before) return respond({ ok: false, error: '授权或状态已变更，请重试' }, 409);
    return respond(payload);
  });

  return [...routes.values()];
}
