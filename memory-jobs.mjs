// @ts-check
// 记忆后台整理：待整理队列 + 增量检查点。只做确定性整理，不调模型。
// 队列与检查点用单文件原子写；处理前重查授权，撤权记录不进结果。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const JOBS_VERSION = 1;
export const MAX_JOBS = 500;

/**
 * @param {{file:string, fsImpl?:any, now?:()=>number}} opts
 */
export function createMemoryJobs({ file, fsImpl = fs, now = Date.now } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('整理队列缺文件路径');
  const dir = path.dirname(file);
  let state = { version: JOBS_VERSION, checkpoint: null, jobs: [] };
  let closed = false;

  const load = () => {
    try {
      const raw = fsImpl.readFileSync(file, 'utf8');
      const data = JSON.parse(raw);
      if (data?.version !== JOBS_VERSION || !Array.isArray(data.jobs)) throw new Error('整理队列格式非法');
      state = { version: JOBS_VERSION, checkpoint: data.checkpoint ?? null, jobs: data.jobs };
    } catch (e) {
      if (e?.code === 'ENOENT') return;
      throw new Error('整理队列不可读，已暂停', { cause: e });
    }
  };

  const persist = (next) => {
    if (closed) throw new Error('整理队列已关闭');
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      fsImpl.mkdirSync(dir, { recursive: true });
      fsImpl.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fsImpl.renameSync(tmp, file);
      state = next;
    } catch (e) {
      try { fsImpl.rmSync(tmp, { force: true }); } catch {}
      throw new Error('整理队列写入失败，已暂停', { cause: e });
    }
  };

  /** 入队（确定性去重：同 kind+ref 只保留一条）。 */
  function enqueue(kind, ref, detail = null) {
    const k = String(kind ?? '').slice(0, 40);
    if (!k) throw new Error('整理任务缺 kind');
    const r = String(ref ?? '').slice(0, 160);
    if (state.jobs.some((j) => j.kind === k && j.ref === r && j.status === 'pending')) {
      return { ok: true, duplicate: true };
    }
    const job = { id: `job-${crypto.randomUUID()}`, kind: k, ref: r, detail: detail ? String(detail).slice(0, 200) : null, status: 'pending', at: now() };
    persist({ ...state, jobs: [...state.jobs, job].slice(-MAX_JOBS) });
    return { ok: true, job };
  }

  /**
   * 确定性整理：不写记忆、不裁决冲突，只返回候选。
   * @param {{entries:any[], isAllowed?:(e:any)=>boolean, watermark?:number}} input
   */
  function runDeterministic(input = {}) {
    const entries = Array.isArray(input.entries) ? input.entries : [];
    const isAllowed = typeof input.isAllowed === 'function' ? input.isAllowed : () => false;
    const visible = entries.filter((e) => { try { return isAllowed(e) === true; } catch { return false; } });
    const byKey = new Map();
    for (const e of visible) {
      const key = `${e.layer}|${e.kind ?? e.type}|${e.projectId ?? ''}|${String(e.content ?? '').trim().toLowerCase()}`;
      byKey.set(key, [...(byKey.get(key) ?? []), e.id]);
    }
    const duplicates = [...byKey.values()].filter((ids) => ids.length > 1);
    const archiveCandidates = visible
      .filter((e) => (e.lifecycle ?? e.status) === 'Active' && Number.isFinite(e.validAt) && Number.isFinite(e.invalidAt) && e.invalidAt <= now())
      .map((e) => e.id);
    const pending = state.jobs.filter((j) => j.status === 'pending');
    const next = {
      ...state,
      checkpoint: { at: now(), watermark: Number.isFinite(input.watermark) ? input.watermark : null, entries: visible.length },
      jobs: state.jobs.map((j) => (j.status === 'pending' ? { ...j, status: 'done', doneAt: now() } : j)),
    };
    persist(next);
    return {
      ok: true,
      processed: pending.length,
      duplicates,
      archiveCandidates,
      checkpoint: next.checkpoint,
      note: '确定性整理：重复项只报告不删除；归档候选只报告不执行；冲突不自动裁决。',
    };
  }

  function list() { return state.jobs.slice(); }
  function checkpoint() { return state.checkpoint; }
  function close() { closed = true; }

  load();
  return { enqueue, runDeterministic, list, checkpoint, close };
}
