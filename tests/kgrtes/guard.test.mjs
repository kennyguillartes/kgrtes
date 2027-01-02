import './git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { run } from '../../plugins/kgrtes/scripts/guard.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const guardPath = join(root, 'plugins', 'kgrtes', 'scripts', 'guard.mjs');
const B = 'mcp__plugin_kgrtes_browser__';

function setup() {
  const projectDir = mkdtempSync(join(tmpdir(), 'kg-proj-'));
  const homeDir = mkdtempSync(join(tmpdir(), 'kg-home-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'kg-state-'));
  const qa = join(projectDir, '.claude', 'engineering', 'qa');
  mkdirSync(qa, { recursive: true });
  writeFileSync(join(qa, 'allowed-hosts.txt'), 'staging.example.test\n');
  writeFileSync(join(projectDir, '.claude', 'engineering', 'PROFILE.md'), '- e2e_dir: `tests/e2e/`\n');
  const env = { CLAUDE_PROJECT_DIR: projectDir, KGRTES_HOME_DIR: homeDir, KGRTES_STATE_DIR: stateDir };
  return { projectDir, homeDir, stateDir, env };
}

const input = (over) => JSON.stringify({ session_id: 'sess1', cwd: '.', ...over });
const parse = (s) => JSON.parse(s);
const denyOf = (r) => parse(r.stdout).hookSpecificOutput;

test('a main-session call is allowed silently', async () => {
  const { env } = setup();
  const r = await run('pre', input({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } }), env);
  assert.deepEqual(r, { stdout: '', code: 0 });
});

test('a non-Kgrtes call is allowed before anything is read, even when its input is odd', async () => {
  const r = await run('pre', input({ tool_name: 'Bash', tool_input: null, agent_type: 'Explore' }), {});
  assert.deepEqual(r, { stdout: '', code: 0 });
  assert.deepEqual(await run('pre', input({ tool_name: 'Write', tool_input: 5, agent_type: 7 }), {}), { stdout: '', code: 0 });
  assert.deepEqual(await run('post', input({ tool_name: 'Bash' }), {}), { stdout: '', code: 0 });
});

test('malformed or non-object JSON is allowed silently', async () => {
  const { env } = setup();
  for (const bad of ['', '{not json', 'null', '42', '[]', '"x"']) {
    assert.deepEqual(await run('pre', bad, env), { stdout: '', code: 0 }, JSON.stringify(bad));
    assert.deepEqual(await run('post', bad, env), { stdout: '', code: 0 }, JSON.stringify(bad));
  }
});

test('browser: navigation off the allowed hosts is denied with the exact output shape', async () => {
  const { env } = setup();
  const r = await run(
    'pre',
    input({ tool_name: B + 'browser_navigate', tool_input: { url: 'https://prod.example.com' } }),
    env,
  );
  assert.equal(r.code, 0);
  const o = parse(r.stdout);
  assert.deepEqual(Object.keys(o), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(o.hookSpecificOutput), ['hookEventName', 'permissionDecision', 'permissionDecisionReason']);
  assert.equal(o.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(o.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(o.hookSpecificOutput.permissionDecisionReason, /^Kgrtes guard: .*prod\.example\.com/);
});

test('browser: an allowed navigation passes silently', async () => {
  const { env } = setup();
  const r = await run('pre', input({ tool_name: B + 'browser_navigate', tool_input: { url: 'http://localhost:3000' } }), env);
  assert.deepEqual(r, { stdout: '', code: 0 });
});

test('agent: a builder push is denied, a release-engineer feature push is allowed', async () => {
  const { env } = setup();
  // The release push checks the repository itself: give it a clean one.
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: env.CLAUDE_PROJECT_DIR }).status, 0);
  await agentPushChecks(env);
});

async function agentPushChecks(env) {
  const push = { command: 'git push origin x' };
  const r = await run('pre', input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_input: push }), env);
  assert.equal(denyOf(r).permissionDecision, 'deny');
  assert.match(denyOf(r).permissionDecisionReason, /^Kgrtes guard: /);
  const ok = await run(
    'pre',
    input({ agent_type: 'kgrtes:release-engineer', tool_name: 'Bash', tool_input: { command: 'git push -u origin feat/x' } }),
    env,
  );
  assert.deepEqual(ok, { stdout: '', code: 0 });
  const main = await run(
    'pre',
    input({ agent_type: 'kgrtes:release-engineer', tool_name: 'Bash', tool_input: { command: 'git push origin main' } }),
    env,
  );
  assert.equal(denyOf(main).permissionDecision, 'deny');
  // A repository that reroutes pushes is refused by the guard itself.
  spawnSync('git', ['config', 'remote.origin.push', 'refs/heads/feat/x:refs/heads/main'], { cwd: env.CLAUDE_PROJECT_DIR });
  const rerouted = await run(
    'pre',
    input({ agent_type: 'kgrtes:release-engineer', tool_name: 'Bash', tool_input: { command: 'git push -u origin feat/x' } }),
    env,
  );
  assert.equal(denyOf(rerouted).permissionDecision, 'deny');
  assert.match(denyOf(rerouted).permissionDecisionReason, /remote.origin.push/);
}

test('agent: QA is fenced from the sessions dir through the hook', async () => {
  const { env, homeDir } = setup();
  const r = await run(
    'pre',
    input({
      agent_type: 'kgrtes:qa-engineer',
      tool_name: 'Read',
      tool_input: { file_path: join(homeDir, '.kgrtes', 'sessions', 'a', 'b.json') },
    }),
    env,
  );
  assert.equal(denyOf(r).permissionDecision, 'deny');
});

test('policy exceptions fail closed in pre mode for Kgrtes calls', async () => {
  const { env } = setup();
  const nav = await run('pre', input({ tool_name: B + 'browser_navigate', tool_input: null }), env);
  assert.equal(denyOf(nav).permissionDecision, 'deny');
  assert.match(denyOf(nav).permissionDecisionReason, /^Kgrtes guard: guard error: /);

  const bash = await run('pre', input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_input: null }), env);
  assert.match(denyOf(bash).permissionDecisionReason, /guard error/);

  const noSession = await run(
    'pre',
    JSON.stringify({ cwd: '.', tool_name: B + 'browser_click', tool_input: {} }),
    env,
  );
  assert.match(denyOf(noSession).permissionDecisionReason, /guard error/);

  const noProject = await run(
    'pre',
    JSON.stringify({ session_id: 's', tool_name: B + 'browser_click', tool_input: {} }),
    { ...env, CLAUDE_PROJECT_DIR: '' },
  );
  assert.match(denyOf(noProject).permissionDecisionReason, /guard error/);
});

test('projectDir falls back to the hook input cwd', async () => {
  const { env, projectDir } = setup();
  const e = { KGRTES_HOME_DIR: env.KGRTES_HOME_DIR, KGRTES_STATE_DIR: env.KGRTES_STATE_DIR };
  const r = await run(
    'pre',
    input({ cwd: projectDir, tool_name: B + 'browser_navigate', tool_input: { url: 'https://staging.example.test/' } }),
    e,
  );
  assert.deepEqual(r, { stdout: '', code: 0 });
});

test('post: leaving the allowed hosts blocks, and the lock then refuses other browser actions', async () => {
  const { env } = setup();
  const off = [{ type: 'text', text: '### Page\n- Page URL: https://prod.example.com/\n' }];
  const r = await run('post', input({ tool_name: B + 'browser_click', tool_input: {}, tool_response: off }), env);
  assert.equal(r.code, 0);
  const o = parse(r.stdout);
  assert.equal(o.decision, 'block');
  assert.match(o.reason, /^Kgrtes guard: Left the allowed hosts: prod\.example\.com\./);
  assert.deepEqual(Object.keys(o), ['decision', 'reason']);

  const click = await run('pre', input({ tool_name: B + 'browser_click', tool_input: { ref: 'e1' } }), env);
  assert.equal(denyOf(click).permissionDecision, 'deny');
  const back = await run('pre', input({ tool_name: B + 'browser_navigate_back', tool_input: {} }), env);
  assert.deepEqual(back, { stdout: '', code: 0 });

  const home = [{ type: 'text', text: '### Page\n- Page URL: http://localhost:3000/\n' }];
  const r2 = await run('post', input({ tool_name: B + 'browser_navigate_back', tool_input: {}, tool_response: home }), env);
  assert.deepEqual(r2, { stdout: '', code: 0 });
  const click2 = await run('pre', input({ tool_name: B + 'browser_click', tool_input: { ref: 'e1' } }), env);
  assert.deepEqual(click2, { stdout: '', code: 0 });
});

test('post: no page url means no change, and a Kgrtes role without a browser tool is ignored', async () => {
  const { env } = setup();
  const r = await run('post', JSON.stringify({ tool_name: B + 'browser_click', tool_response: [] }), env);
  assert.deepEqual(r, { stdout: '', code: 0 });
  const r2 = await run('post', input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_response: 'x' }), env);
  assert.deepEqual(r2, { stdout: '', code: 0 });
});

test('KGRTES_GUARD_LOG gets one line per call, never tool_input', async () => {
  const { env } = setup();
  const log = join(mkdtempSync(join(tmpdir(), 'kg-log-')), 'guard.log');
  const e = { ...env, KGRTES_GUARD_LOG: log };
  const secret = 'SECRET-COMMAND-TEXT';
  await run('pre', input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_input: { command: `git push ${secret}` } }), e);
  await run('pre', input({ tool_name: 'Bash', tool_input: { command: `echo ${secret}` } }), e);
  const text = readFileSync(log, 'utf8');
  assert.ok(!text.includes(secret));
  assert.ok(!text.includes('tool_input'));
  const lines = text.trim().split('\n').map(parse);
  assert.equal(lines.length, 2);
  assert.deepEqual(Object.keys(lines[0]), ['ts', 'mode', 'tool_name', 'agent_type', 'allowed']);
  assert.equal(lines[0].mode, 'pre');
  assert.equal(lines[0].tool_name, 'Bash');
  assert.equal(lines[0].agent_type, 'kgrtes:builder');
  assert.equal(lines[0].allowed, false);
  assert.equal(lines[1].allowed, true);
  assert.ok(!Number.isNaN(Date.parse(lines[0].ts)));
});

test('a log file that cannot be written does not change the decision', async () => {
  const { env } = setup();
  const e = { ...env, KGRTES_GUARD_LOG: join(tmpdir(), 'kg-no-such-dir-xyz', 'a', 'b.log') };
  const r = await run('pre', input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_input: { command: 'git push' } }), e);
  assert.equal(denyOf(r).permissionDecision, 'deny');
});

test('CLI: a main-session call exits 0 with empty stdout', () => {
  const { env } = setup();
  const r = spawnSync(process.execPath, [guardPath, 'pre'], {
    input: input({ tool_name: 'Bash', tool_input: { command: 'ls' } }),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('CLI: a denied call prints the JSON and exits 0; post blocks too', () => {
  const { env } = setup();
  const r = spawnSync(process.execPath, [guardPath, 'pre'], {
    input: input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_input: { command: 'git push' } }),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.equal(parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const p = spawnSync(process.execPath, [guardPath, 'post'], {
    input: input({
      tool_name: B + 'browser_click',
      tool_input: {},
      tool_response: [{ type: 'text', text: '- Page URL: https://prod.example.com/' }],
    }),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  assert.equal(p.status, 0);
  assert.equal(parse(p.stdout).decision, 'block');
});

test('CLI: an unknown mode is a no-op error, not a crash on stdin', () => {
  const r = spawnSync(process.execPath, [guardPath, 'bogus'], { input: '{}', encoding: 'utf8' });
  assert.equal(r.stdout, '');
  assert.notEqual(r.stderr, '');
});

test('hooks.json wires the guard with the exact matchers', () => {
  const file = join(root, 'plugins', 'kgrtes', 'hooks', 'hooks.json');
  assert.ok(existsSync(file));
  const h = JSON.parse(readFileSync(file, 'utf8')).hooks;
  assert.equal(h.PreToolUse.length, 1);
  assert.equal(
    h.PreToolUse[0].matcher,
    'mcp__plugin_kgrtes_browser__.*|Bash|PowerShell|Read|Grep|Glob|Write|Edit|MultiEdit|NotebookEdit',
  );
  assert.deepEqual(h.PreToolUse[0].hooks, [
    { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/guard.mjs" pre', timeout: 10, onFailure: 'block' },
  ]);
  assert.equal(h.PostToolUse.length, 1);
  assert.equal(h.PostToolUse[0].matcher, 'mcp__plugin_kgrtes_browser__.*');
  assert.deepEqual(h.PostToolUse[0].hooks, [
    { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/guard.mjs" post', timeout: 10 },
  ]);
  // Only the timing of Kgrtes agents; it may never block anything.
  assert.deepEqual(h.SubagentStop, [
    { matcher: 'kgrtes:.*', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/timing.mjs" hook', timeout: 10 }] },
  ]);
  assert.deepEqual(Object.keys(h).sort(), ['PostToolUse', 'PreToolUse', 'SubagentStop']);
});

test('I5: a post-hook error on a Kgrtes browser tool fails closed', async () => {
  const { env } = setup();
  // The state dir is a regular file, so saving the lock fails.
  const file = join(mkdtempSync(join(tmpdir(), 'kg-bad-')), 'not-a-dir');
  writeFileSync(file, 'x');
  const e = { ...env, KGRTES_STATE_DIR: file };
  const off = [{ type: 'text', text: '### Page\n- Page URL: https://evil.example/\n' }];
  const r = await run('post', input({ tool_name: B + 'browser_click', tool_input: {}, tool_response: off }), e);
  assert.equal(parse(r.stdout).decision, 'block');
  assert.match(parse(r.stdout).reason, /^Kgrtes guard: /);

  // Any other failure in the post hook (no project dir, no session id) blocks too.
  const noProject = await run(
    'post',
    JSON.stringify({ session_id: 's', tool_name: B + 'browser_click', tool_response: off }),
    { ...env, CLAUDE_PROJECT_DIR: '' },
  );
  assert.equal(parse(noProject.stdout).decision, 'block');
  const noSession = await run('post', JSON.stringify({ cwd: '.', tool_name: B + 'browser_click', tool_response: off }), env);
  assert.equal(parse(noSession.stdout).decision, 'block');
  // ... but a non-browser Kgrtes call in post mode is still ignored.
  const other = await run('post', JSON.stringify({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_response: off }), {});
  assert.deepEqual(other, { stdout: '', code: 0 });
});

test('I5: when the lock can be saved, a post error also sets it to guard-error', async () => {
  const { env } = setup();
  const off = [{ type: 'text', text: '- Page URL: https://evil.example/' }];
  const r = await run(
    'post',
    JSON.stringify({ session_id: 'sess-x', tool_name: B + 'browser_click', tool_response: off }),
    { ...env, CLAUDE_PROJECT_DIR: '' },
  );
  assert.equal(parse(r.stdout).decision, 'block');
  const click = await run(
    'pre',
    JSON.stringify({ session_id: 'sess-x', cwd: '.', tool_name: B + 'browser_click', tool_input: {} }),
    env,
  );
  assert.equal(denyOf(click).permissionDecision, 'deny');
  assert.match(denyOf(click).permissionDecisionReason, /guard-error/);
});

test('I2: agent_type variants are fenced end to end through the hook', async () => {
  const { env } = setup();
  const push = { command: 'git push origin main' };
  for (const agent_type of ['plugin:kgrtes:builder', 'kgrtes:agents:builder', 'KGRTES:BUILDER', 'builder']) {
    const r = await run('pre', input({ agent_type, tool_name: 'Bash', tool_input: push }), env);
    assert.equal(denyOf(r).permissionDecision, 'deny', agent_type);
  }
  // Not Kgrtes agents: not fenced (the main-session rule).
  for (const agent_type of ['handoff-workflow:builder', 'subagent:builder', 'Explore', 'kgrtes-builder']) {
    const r = await run('pre', input({ agent_type, tool_name: 'Bash', tool_input: push }), env);
    assert.deepEqual(r, { stdout: '', code: 0 }, agent_type);
  }
  // Decision (Ruling 13): a kgrtes agent with an unknown role name is not fenced.
  const unknown = await run('pre', input({ agent_type: 'kgrtes:unknown-role', tool_name: 'Bash', tool_input: push }), env);
  assert.deepEqual(unknown, { stdout: '', code: 0 });
});

test('A4: a spec called ...-allowed-hosts-page-... is not the allowed-hosts file', async () => {
  const { env } = setup();
  const qa = (command) => run('pre', input({ agent_type: 'kgrtes:qa-engineer', tool_name: 'Bash', tool_input: { command } }), env);
  assert.deepEqual(await qa('npx playwright test tests/e2e/2026-11-06-allowed-hosts-page-T1-F1.spec.ts'), { stdout: '', code: 0 });
  assert.deepEqual(await qa('git add tests/e2e/2026-11-06-allowed-hosts-page-T1-F1.spec.ts'), { stdout: '', code: 0 });
  assert.equal(denyOf(await qa('git add .claude/engineering/qa/allowed-hosts.txt')).permissionDecision, 'deny');
});
