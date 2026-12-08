// @ts-check
// 都察院统一告警路由：只读 GET；投影由调用方闭包注入（含授权过滤）。
// 与 treasury-routes.mjs 同构：503 状态不可用、409 授权变化、500 内部异常。
const BASE = '/api/dsh-wangchao';

/**
 * @param {{anomalies:(()=>any)|{snapshot:()=>any},stateIssue?:()=>any,revision?:()=>any,jsonResponse:(payload:any,status?:number)=>any}} opts
 */
export function buildAnomalyRoutes({ anomalies, stateIssue = () => null, revision = () => null, jsonResponse }) {
  if (!anomalies || (typeof anomalies !== 'function' && typeof anomalies.snapshot !== 'function') || typeof jsonResponse !== 'function') {
    throw Object.assign(new Error('告警路由依赖不全'), { code: 'INVALID' });
  }
  const project = typeof anomalies === 'function' ? anomalies : () => anomalies.snapshot();
  const checkRevision = typeof revision === 'function' ? revision : () => null;
  const respond = (payload, status) => jsonResponse(payload, status);
  const routes = new Map();
  const define = (routePath, methods, handler) => {
    const full = BASE + routePath;
    if (routes.has(full)) throw Object.assign(new Error(`路由重复定义：${full}`), { code: 'INVALID' });
    routes.set(full, { path: full, methods, requestBody: 'buffered', fetch: handler });
  };

  define('/anomalies', ['GET'], async () => {
    if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503);
    const before = checkRevision();
    let payload;
    try {
      payload = await project();
    } catch (e) {
      if (e && e.code === 'STALE_AUTHORIZATION') return respond({ ok: false, error: '授权已变化，请重试' }, 409);
      return respond({ ok: false, error: '告警投影失败' }, 500);
    }
    if (stateIssue()) return respond({ ok: false, error: '宿主状态不可用' }, 503);
    if (checkRevision() !== before) return respond({ ok: false, error: '授权或状态已变更，请重试' }, 409);
    return respond(payload);
  });

  return [...routes.values()];
}
