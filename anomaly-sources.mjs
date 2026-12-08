// @ts-check
// 都察院异常源的只读适配：Writer Fencing 锁/epoch 诊断（只读，不清理、不改 epoch）。
// Guard / Session Rescue 由 index.mjs 注入运行时探测结果，本模块不访问宿主。
import fs from 'node:fs';
import path from 'node:path';
import { LOCK_FILE, EPOCH_FILE } from './writer-epoch-fencing.mjs';

const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {{stateDir:string, fsImpl?:any, now?:()=>number, pidAlive?:(pid:number)=>boolean|null}} opts
 */
export function createAnomalySources({ stateDir, fsImpl = fs, now = Date.now, pidAlive } = {}) {
  if (typeof stateDir !== 'string' || !stateDir) throw new Error('异常源缺少 stateDir');

  /** 只读探测进程存活：0 信号不发送任何内容；权限不足视为存活。 */
  const defaultAlive = (pid) => {
    try { process.kill(pid, 0); return true; } catch (e) {
      return e && e.code === 'EPERM' ? true : false;
    }
  };
  const isAlive = typeof pidAlive === 'function' ? pidAlive : defaultAlive;

  /**
   * Writer Fencing 只读诊断。
   * 明确区分：normal / stale-lock / identity-unknown / unavailable。
   * 不删除锁、不写 epoch、不终止进程。
   * @param {any} gateSnapshot execGate.snapshot() 的结果（可为 null）
   */
  function readWriter(gateSnapshot = null) {
    const observedAt = now();
    const lockPath = path.join(stateDir, LOCK_FILE);
    const epochPath = path.join(stateDir, EPOCH_FILE);
    const result = {
      observedAt,
      lockState: 'none',
      lockPresent: false,
      lockPidAlive: null,
      lockKind: null,
      epoch: null,
      epochState: 'unavailable',
      gateAvailable: false,
      gateReady: null,
      failClosed: null,
      halted: null,
      note: null,
    };
    let lock = null;
    try {
      if (fsImpl.existsSync(lockPath)) {
        result.lockPresent = true;
        const raw = fsImpl.readFileSync(lockPath, 'utf8');
        lock = JSON.parse(String(raw));
      }
    } catch {
      result.lockState = 'unknown';
      result.note = '写锁文件存在但不可解析';
    }
    if (result.lockPresent && result.lockState !== 'unknown') {
      if (!obj(lock) || !Number.isSafeInteger(lock.pid) || lock.pid <= 0) {
        result.lockState = 'unknown';
        result.note = '写锁内 pid 不可确认';
      } else {
        result.lockKind = typeof lock.kind === 'string' ? lock.kind.slice(0, 40) : null;
        const alive = isAlive(lock.pid);
        result.lockPidAlive = alive;
        if (lock.pid === process.pid) result.lockState = 'held';
        else result.lockState = alive ? 'held-by-other' : 'stale';
      }
    }
    try {
      const e = JSON.parse(String(fsImpl.readFileSync(epochPath, 'utf8')));
      if (obj(e) && Number.isSafeInteger(e.epoch)) {
        result.epoch = e.epoch;
        result.epochState = 'ok';
      }
    } catch {
      result.epochState = 'unavailable';
    }
    if (obj(gateSnapshot)) {
      result.gateAvailable = true;
      result.gateReady = gateSnapshot.ready === true;
      result.failClosed = typeof gateSnapshot.fence?.failClosed === 'string' && gateSnapshot.fence.failClosed
        ? gateSnapshot.fence.failClosed.slice(0, 200) : null;
      result.halted = gateSnapshot.budget?.halted === true;
      if (result.epoch === null && Number.isSafeInteger(gateSnapshot.fence?.epoch)) {
        result.epoch = gateSnapshot.fence.epoch;
        result.epochState = 'ok';
      }
    }
    return result;
  }

  return { readWriter };
}

/**
 * Session Rescue 只读观察：不看缓冲正文，只数目录/文件与时间。
 * 复用仍在运行的独立插件（degen-guard / reasoning-retry / session-inherit）的落盘证据：
 *  - `%DSH_HOME%/handoff/*.md`：恢复草稿（只取文件名与 mtime，不读内容）
 *  - `%DSH_HOME%/logs/reasoning-retry/*`：空轮证据目录（pinned/recovered/exhausted 文件名）
 * 不调用任何恢复/承继/重试入口。
 */
export function createRescueProbe({ dshHome, fsImpl = fs, now = Date.now, maxEntries = 200 } = {}) {
  const listDir = (dir) => {
    try { return fsImpl.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  };
  const mtimeOf = (p) => {
    try { return fsImpl.statSync(p).mtimeMs; } catch { return null; }
  };

  /**
   * @param {{serviceAvailable?:boolean|null}} [opts]
   */
  function readRescue(opts = {}) {
    const observedAt = now();
    const serviceAvailable = opts.serviceAvailable;
    const handoffDir = dshHome ? path.join(dshHome, 'handoff') : null;
    const retryDir = dshHome ? path.join(dshHome, 'logs', 'reasoning-retry') : null;
    const out = {
      observedAt,
      serviceAvailable: serviceAvailable === true,
      status: 'missing',
      handoffDrafts: null,
      handoffLatestAt: null,
      retryEvidenceDirs: null,
      pinnedCount: null,
      recoveredCount: null,
      exhaustedCount: null,
      note: null,
    };
    let found = false;
    if (handoffDir) {
      const entries = listDir(handoffDir);
      if (entries) {
        const files = entries.filter((e) => e.isFile() && /\.md$/i.test(e.name)).slice(0, maxEntries);
        out.handoffDrafts = files.length;
        let latest = null;
        for (const f of files) {
          const t = mtimeOf(path.join(handoffDir, f.name));
          if (t !== null && (latest === null || t > latest)) latest = t;
        }
        out.handoffLatestAt = latest;
        if (files.length > 0) found = true;
      }
    }
    if (retryDir) {
      const entries = listDir(retryDir);
      if (entries) {
        const dirs = entries.filter((e) => e.isDirectory()).slice(0, maxEntries);
        out.retryEvidenceDirs = dirs.length;
        let pinned = 0; let recovered = 0; let exhausted = 0;
        for (const d of dirs) {
          const inner = listDir(path.join(retryDir, d.name));
          if (!inner) continue;
          for (const f of inner) {
            if (f.name === 'pinned') pinned += 1;
            else if (f.name === 'recovered.json') recovered += 1;
            else if (f.name === 'exhausted.json') exhausted += 1;
          }
        }
        out.pinnedCount = pinned;
        out.recoveredCount = recovered;
        out.exhaustedCount = exhausted;
        if (dirs.length > 0) found = true;
      }
    }
    if (serviceAvailable === true || found) out.status = 'available';
    else if (serviceAvailable === false && !found) out.status = 'missing';
    else out.status = 'unavailable';
    out.note = serviceAvailable === true
      ? '恢复服务在线；只读展示草稿与证据，不触发恢复/承继/重试'
      : (found
        ? '未探测到恢复服务，但存在落盘草稿/证据；只读展示，不触发恢复'
        : '未探测到恢复服务与落盘证据；循环/空轮/熔断状态不可用');
    return out;
  }

  return { readRescue };
}
