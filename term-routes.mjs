// @ts-check
// 任期与换届路由：只读快照 + 受控状态迁移（写操作必须显式 confirm）。
const BASE = '/api/dsh-wangchao';

/**
 * @param {{
 *   term:{ snapshot:Function, prepare:Function, validate:Function, switchTerm:Function, block:Function, history:Function },
 *   stateIssue?:()=>any,
 *   revision?:()=>any,
 *   jsonResponse:(payload:any,status?:number)=>any,
 * }} opts
 */
export function buildTermRoutes({ term, stateIssue = () => null, revision = () => null, jsonResponse }) {
  if (!term || typeof jsonResponse !== 'function') throw new Error('任期路由依赖不全');
  const routes = new Map();
  const guard = async (fn) => {
    if (stateIssue()) return jsonResponse({ ok: false, error: '宿主状态不可用' }, 503);
    const before = revision();
    try {
      const out = await fn();
      if (stateIssue()) return jsonResponse({ ok: false, error: '宿主状态不可用' }, 503);
      if (revision() !== before) return jsonResponse({ ok: false, error: '授权或状态已变更，请重试' }, 409);
      return out;
    } catch (e) {
      const code = e?.code ?? '';
      if (code === 'STALE_AUTHORIZATION') return jsonResponse({ ok: false, error: '授权已变化，请重试' }, 409);
      if (code === 'INVALID') return jsonResponse({ ok: false, error: '参数非法' }, 400);
      return jsonResponse({ ok: false, error: '任期操作失败' }, 500);
    }
  };
  const body = async (request) => { try { return await request.json(); } catch { return null; } };
  const confirm = (b) => (b && b.confirm === true ? null : jsonResponse({ ok: false, error: '写操作需要显式 confirm' }, 400));
  const define = (p, methods, handler) => routes.set(BASE + p, { path: BASE + p, methods, requestBody: 'buffered', fetch: handler });

  define('/term', ['GET'], () => guard(async () => jsonResponse({ ok: true, ...(await term.snapshot()) })));

  define('/term/begin', ['POST'], async (request) => guard(async () => {
    const b = await body(request);
    const denied = confirm(b);
    if (denied) return denied;
    return jsonResponse(await term.begin({ name: b?.name ?? null, model: b?.model ?? null, provider: b?.provider ?? null }));
  }));

  define('/term/history', ['GET'], () => guard(async () => jsonResponse({ ok: true, history: await term.history() })));

  define('/term/succession', ['GET'], () => guard(async () => jsonResponse(await term.successionView())));

  define('/term/prepare', ['POST'], async (request) => guard(async () => {
    const b = await body(request);
    const denied = confirm(b);
    if (denied) return denied;
    return jsonResponse(await term.prepare({ actor: 'user' }));
  }));

  define('/term/validate', ['POST'], async (request) => guard(async () => {
    const b = await body(request);
    const denied = confirm(b);
    if (denied) return denied;
    return jsonResponse(await term.validate({ actor: 'user', passed: b?.passed === true }));
  }));

  define('/term/switch', ['POST'], async (request) => guard(async () => {
    const b = await body(request);
    const denied = confirm(b);
    if (denied) return denied;
    return jsonResponse(await term.switchTerm({
      actor: 'user',
      reason: b?.reason ?? null,
      newChief: b?.newChief ?? null,
    }));
  }));

  define('/term/block', ['POST'], async (request) => guard(async () => {
    const b = await body(request);
    const denied = confirm(b);
    if (denied) return denied;
    return jsonResponse(await term.block({ actor: b?.actor === 'censorate' ? 'censorate' : 'user', reason: b?.reason ?? null }));
  }));

  return [...routes.values()];
}
