import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { createExecLifecycle, isOnlyLocalActiveExecution } from '../exec-lifecycle.mjs';
import { openGovernance } from '../governance.mjs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const source = fs.readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
function slice(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, start);
  return source.slice(first, last);
}
function bind(code, fixture) {
  return compileFunction(code, Object.keys(fixture))(...Object.values(fixture));
}

test('release manifest is complete and the entry imports', async () => {
  assert.equal(pkg.version, '0.5.2');
  assert.equal(new Set(pkg.files).size, pkg.files.length);
  for (const file of pkg.files) assert.ok(fs.statSync(new URL('../' + file, import.meta.url)).isFile(), file);
  const loaded = await import('../index.mjs');
  assert.equal(loaded.name, pkg.name);
  assert.equal(typeof loaded.apply, 'function');
});

const bridge = slice('  const runExecutionTask = ', '  try {\n    if (stateLoadIssue) throw new Error(\'采集状态不可读');
async function execute(t, mode) {
  const cwd = fs.mkdtempSync(path.join(process.env.TMPDIR ?? process.env.TEMP ?? process.cwd(), 'wangchao-051-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const task = { id: 'release-test', sessionId: 'fixture', content: 'fixture', confirmation: { by: 'user', at: Date.now() } };
  const child = 'session-exec-' + task.id;
  const parent = { id: 'fixture', session: { header: { cwd } } };
  const lifecycleFile = path.join(cwd, 'lifecycle.json');
  const execLifecycle = createExecLifecycle({ file: lifecycleFile });
  const governance = openGovernance({ file: path.join(cwd, 'governance.json'), limitUsd: 1 });
  let starts = 0;
  let releases = 0;
  const children = new Set(), roots = new Map(), taskChildren = new Map();
  const fixture = { fs, path, AbortController, setTimeout, clearTimeout, isOnlyLocalActiveExecution,
    execLifecycle, governance, cfg: { execLifecycleVerified: true, isolatedTestExecution: true, chiefProvider: 'fake', chiefModel: 'fake-1' },
    state: { sessions: { fixture: {} } }, stateLoadIssue: null, freezeAllows: () => true,
    execChildIds: children, execTaskRoots: roots, execChildIdByTask: taskChildren,
    execGuard: { scope: 'root' }, execGuardRestartBlocked: false, execDispatchGate: () => ({ ok: true }),
    isExecRouteFrozen: () => true, execPolicyRes: { policy: { workspaceRootReal: cwd } }, execAgentPreset: null,
    chiefAgent: parent, agentsGet: () => parent, agentsService: { get: () => parent }, chiefBlockOf: () => null,
    chiefStatus: () => ({ handleOwnership: 'plugin', modelSource: 'plugin-config' }),
    rules: {}, decideAccess: () => true, isAllowed: () => true,
    taskDirFor: () => path.join(cwd, 'task'), nearestExistingAncestor: () => ({ real: cwd }),
    isWithinRoot: (root, target) => target === root || target.startsWith(root + path.sep),
    verifyExecGuard: () => ({ ok: true }), checkExecFallback: () => ({ ok: true }),
    measureExecAdmission: (stage) => {
      if (stage === 'dispatch') {
        assert.equal(execLifecycle.isActive(child), true);
        if (mode === 'pre-denied') return { ok: false, reasons: ['fixture refusal'] };
        if (mode === 'pre-error') throw new Error('fixture admission failure');
      }
      return { ok: true };
    },
    ctx: {
      sessionQuery: { readTitleSnapshot: async () => ({ session: { cwd } }) },
      get: () => ({ startActivation() {
        starts++;
        if (mode === 'start-error') throw new Error('fixture activation failure');
        return { childId: child, result: Promise.resolve({ stopReason: 'max-tokens', output: [] }), async dispose() { releases++; } };
      } }),
    },
    buildExecAgentOptions: () => ({}), execFallback: { configured: 'read-only' }, applyExecFallbackPreset: async () => ({ ok: true }),
    auditExecutionChild: async () => ({ available: true, calls: [], forbiddenCalls: [], forbiddenExecuted: [],
      forbiddenUnconfirmed: mode === 'unaudited-tokens' ? [{ name: 'fixture' }] : [], denials: [] }),
    lastExecAudit: null, safeDiagnostic: () => null,
    attemptDispose: async (dispose) => { if (!dispose) return 'missing'; await dispose(); return 'settled'; },
    execBudgetError: null, execGate: { ready: true }, budgetPermissions: ['read'],
    execBudget: { totalsFor: () => ({ attempts: 0, unknownCount: 0, reservedCount: 0, actualUsd: 0 }) },
  };
  const result = await bind(bridge + '\nreturn budgetIntercept({ task, context: {}, run: runExecutionTask });', { ...fixture, task });
  return { result, starts, releases, registered: children.has(child), roots: roots.size, mapped: taskChildren.has(task.id),
    restart: createExecLifecycle({ file: lifecycleFile }).restartStatus(), fee: governance.snapshot().entries[0] };
}

for (const mode of ['pre-denied', 'pre-error']) {
  test(`${mode} after begin removes the registration and settles zero`, async (t) => {
    const seen = await execute(t, mode);
    assert.equal(seen.result.status, 'failed');
    assert.equal(seen.result.notStarted, true);
    assert.equal(seen.starts, 0);
    assert.equal(seen.registered || seen.mapped || seen.roots !== 0 || seen.restart.blocked, false);
    assert.equal(seen.fee.status, 'settled');
    assert.equal(seen.fee.actualEstimateUsd, 0);
  });
}

test('activation exception keeps the restart guard and unknown cost', async (t) => {
  const seen = await execute(t, 'start-error');
  assert.equal(seen.starts, 1);
  assert.equal(seen.result.status, 'unknown');
  assert.equal(seen.registered && seen.mapped && seen.restart.blocked, true);
  assert.equal(seen.fee.status, 'unknown');
});

test('audited max-tokens releases the child on dispose and stays failed', async (t) => {
  const seen = await execute(t, 'token-stop');
  assert.equal(seen.starts, 1);
  assert.equal(seen.releases, 1);
  assert.equal(seen.result.status, 'failed');
  assert.match(seen.result.failureReason, /max-tokens/);
  assert.equal(seen.registered || seen.roots !== 0 || seen.restart.blocked, false);
});

test('max-tokens with a tool audit gap keeps the restart guard', async (t) => {
  const seen = await execute(t, 'unaudited-tokens');
  assert.equal(seen.releases, 1);
  assert.equal(seen.result.status, 'unknown');
  assert.equal(seen.registered && seen.restart.blocked, true);
});

test('summary max-tokens without usable text records failure and possible billing', () => {
  const code = slice('        const summaryText = String(text ??', '        // 只有非空正文才落盘');
  const finishes = [];
  const result = bind(code + '\nthrow new Error("unexpected summary write path");', {
    text: ' ', streamError: null, finishReason: { kind: 'max-tokens' }, result: {}, id: 'fixture', run: {},
    finishRun: (...args) => { finishes.push(args[2]); return { ok: true }; }, sentMarkerWarn: null,
  });
  assert.equal(result.summaryFailed, true);
  assert.equal(result.possiblyBilled, true);
  assert.equal(result.failureReason, 'output-truncated-before-text');
  assert.deepEqual(finishes, [{ applied: false, error: result.failureReason }]);
});
