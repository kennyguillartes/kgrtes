import './git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEADLINE_MS, runWithDeadline } from '../../plugins/kgrtes/scripts/guard.mjs';

const guardPath = fileURLToPath(new URL('../../plugins/kgrtes/scripts/guard.mjs', import.meta.url));
const B = 'mcp__plugin_kgrtes_browser__';
const dir = () => mkdtempSync(join(tmpdir(), 'kg-dl-'));
const envOf = () => ({ ...process.env, CLAUDE_PROJECT_DIR: dir(), KGRTES_STATE_DIR: dir(), KGRTES_HOME_DIR: dir() });
const input = (o) => JSON.stringify({ session_id: 's', cwd: '.', ...o });
const bash = (role, command) => input({ agent_type: `kgrtes:${role}`, tool_name: 'Bash', tool_input: { command } });

test('a decision that misses the deadline refuses the call', async () => {
  const env = envOf();
  const r = await runWithDeadline('pre', bash('builder', 'npm test'), env, 0);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /^Kgrtes guard: guard error: no decision within/);
});

test('a post check that misses the deadline blocks and locks the browser', async () => {
  const env = envOf();
  const post = input({ tool_name: B + 'browser_click', tool_input: {}, tool_response: 'x' });
  assert.equal(JSON.parse((await runWithDeadline('post', post, env, 0)).stdout).decision, 'block');
  const next = await runWithDeadline('pre', input({ tool_name: B + 'browser_click', tool_input: {} }), env);
  assert.match(JSON.parse(next.stdout).hookSpecificOutput.permissionDecisionReason, /guard-error/);
});

test('the deadline never touches calls that are not ours', async () => {
  const main = input({ tool_name: 'Bash', tool_input: { command: 'git push' } });
  assert.deepEqual(await runWithDeadline('pre', main, envOf(), 0), { stdout: '', code: 0 });
  assert.deepEqual(await runWithDeadline('pre', '{', envOf(), 0), { stdout: '', code: 0 });
});

test('the worker gives the same answers as a direct call', async () => {
  assert.equal((await runWithDeadline('pre', bash('builder', 'npm test'), envOf())).stdout, '');
  assert.match((await runWithDeadline('pre', bash('builder', 'git push'), envOf())).stdout, /may not git push/);
  const bad = input({ agent_type: 'kgrtes:builder', tool_name: 'Bash', tool_input: null });
  assert.match((await runWithDeadline('pre', bad, envOf())).stdout, /guard error/);
  // An option a worker refuses must not turn into "every command is refused".
  assert.equal((await runWithDeadline('pre', bash('builder', 'npm test'), { ...envOf(), NODE_OPTIONS: '--title=x' })).stdout, '');
});

// Each of these once was, or could easily become, quadratic. 200,000 characters of it in
// front of a push must still be refused through the real hook, long before its time limit.
test('long hostile commands are refused in time through the real hook', () => {
  const n = 200_000;
  const fill = (s) => s.repeat(Math.ceil(n / s.length));
  const env = envOf();
  for (const role of ['builder', 'qa-engineer']) {
    for (const [name, text] of Object.entries({
      digits: fill('1'),
      word: fill('x'),
      'quoted word': `"${fill('x')}"`,
      spaces: `a${fill(' ')}b`,
      prisma: fill('prisma '),
      gh: fill('gh -R x '),
      shells: fill('sh -a '),
      runners: fill('env -a sudo -b '),
      'git words': fill('git config '),
      quotes: fill("'a' "),
      searches: fill('grep "a|b" c; '),
    })) {
      const t0 = Date.now();
      const r = spawnSync(process.execPath, [guardPath, 'pre'], {
        input: bash(role, `echo ${text}; git push origin main`),
        env,
        encoding: 'utf8',
      });
      const ms = Date.now() - t0;
      assert.match(r.stdout, /may not git push/, `${role} ${name}: ${r.stdout.slice(0, 200)}`);
      assert.ok(ms < DEADLINE_MS, `${role} ${name} took ${ms} ms`);
    }
  }
});

test('a good answer is not followed by a lock when the worker ends', async () => {
  const env = envOf();
  const text = input({ session_id: 'after', tool_name: 'mcp__plugin_kgrtes_browser__browser_console_messages', tool_response: '' });
  assert.equal((await runWithDeadline('post', text, env)).stdout, '');
  await new Promise((r) => setTimeout(r, 300));
  const resize = input({ session_id: 'after', tool_name: 'mcp__plugin_kgrtes_browser__browser_resize', tool_input: { width: 390, height: 844 } });
  assert.equal((await runWithDeadline('pre', resize, env)).stdout, '');
});
