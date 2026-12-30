#!/usr/bin/env node
// Kgrtes hook entry point: `node guard.mjs pre|post`, hook JSON on stdin.
//
// Acts only on Kgrtes browser tools and Kgrtes agents. Every other call is
// allowed silently, before any file is read.
//
// Claude Code lets a tool call through when its hook times out or crashes, unless
// the hook says `onFailure: "block"` (hooks.json does). The guard also keeps its own
// deadline, for versions that don't know that setting: the decision runs in a worker
// thread, and when it isn't there in time the call is refused.
import { realpathSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { BROWSER_PREFIX, decideBrowserPre, decideBrowserPost } from './lib/browser-policy.mjs';
import { kgrtesRole, decideAgentPre } from './lib/agent-policy.mjs';
import { defaultStateDir, setOffList } from './lib/state.mjs';

const EMPTY = { stdout: '', code: 0 };

// Well under the hook's 10 s: a worker stuck in a git call ends a few seconds late.
export const DEADLINE_MS = 4000;

function denyOutput(reason) {
  return {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `Kgrtes guard: ${reason}`,
      },
    }),
    code: 0,
  };
}

function blockOutput(reason) {
  return { stdout: JSON.stringify({ decision: 'block', reason: `Kgrtes guard: ${reason}` }), code: 0 };
}

// One line per call: when, mode, tool, agent, verdict. Never the tool input.
function writeLog(env, mode, input, allowed) {
  if (!env.KGRTES_GUARD_LOG) return;
  try {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      mode,
      tool_name: input.tool_name ?? null,
      agent_type: input.agent_type ?? null,
      allowed,
    });
    appendFileSync(env.KGRTES_GUARD_LOG, line + '\n');
  } catch {
    // Logging must never change a decision.
  }
}

export async function run(mode, stdinText, env = {}) {
  if (mode !== 'pre' && mode !== 'post') return EMPTY;

  let input;
  try {
    input = JSON.parse(stdinText);
  } catch {
    return EMPTY;
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return EMPTY;

  const tool = typeof input.tool_name === 'string' ? input.tool_name : '';
  const isBrowser = tool.startsWith(BROWSER_PREFIX);
  const role = kgrtesRole(input.agent_type);

  // Not ours: nothing is read, nothing is decided.
  if (!isBrowser && role === null) {
    writeLog(env, mode, input, true);
    return EMPTY;
  }

  try {
    const projectDir = env.CLAUDE_PROJECT_DIR || input.cwd;
    if (typeof projectDir !== 'string' || projectDir === '') throw new Error('no project directory');
    const ctx = {
      projectDir,
      homeDir: env.KGRTES_HOME_DIR || homedir(),
      sessionId: input.session_id,
      stateDir: env.KGRTES_STATE_DIR || defaultStateDir(),
      platform: process.platform,
    };

    if (mode === 'pre') {
      if (isBrowser) {
        const d = decideBrowserPre(tool, input.tool_input, ctx);
        if (!d.allow) {
          writeLog(env, mode, input, false);
          return denyOutput(d.reason);
        }
      }
      if (role !== null) {
        const d = decideAgentPre(role, tool, input.tool_input, ctx);
        if (!d.allow) {
          writeLog(env, mode, input, false);
          return denyOutput(d.reason);
        }
      }
      writeLog(env, mode, input, true);
      return EMPTY;
    }

    // post
    if (isBrowser) {
      const d = decideBrowserPost(tool, input.tool_response, ctx);
      if (d.block) {
        writeLog(env, mode, input, false);
        return blockOutput(d.reason);
      }
    }
    writeLog(env, mode, input, true);
    return EMPTY;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (mode === 'pre') {
      writeLog(env, mode, input, false);
      return denyOutput(`guard error: ${message}`);
    }
    // A post-hook failure on a Kgrtes browser tool fails closed: the page may be
    // off the allowed hosts and nothing recorded it. Lock best-effort, then block.
    if (isBrowser) {
      lockBrowser(env, input);
      writeLog(env, mode, input, false);
      return blockOutput(`guard error: ${message}`);
    }
    writeLog(env, mode, input, true);
    return EMPTY;
  }
}

// Best effort: no session id or an unwritable state dir must not stop the block.
function lockBrowser(env, input) {
  try {
    setOffList({ sessionId: input.session_id, stateDir: env.KGRTES_STATE_DIR || defaultStateDir() }, 'guard-error');
  } catch {
    // The block still goes out.
  }
}

function parseInput(text) {
  try {
    const v = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// run() with a deadline. A call that isn't ours never starts the worker.
export async function runWithDeadline(mode, text, env, ms = DEADLINE_MS) {
  const input = parseInput(text);
  const tool = typeof input?.tool_name === 'string' ? input.tool_name : '';
  const isBrowser = tool.startsWith(BROWSER_PREFIX);
  if (input === null || (!isBrowser && kgrtesRole(input.agent_type) === null)) return run(mode, text, env);

  const failed = (why) => {
    const reason = `guard error: ${why}`;
    if (mode === 'pre') return denyOutput(`${reason}. The call was not checked, so it is refused.`);
    if (!isBrowser) return EMPTY;
    lockBrowser(env, input);
    return blockOutput(reason);
  };
  return new Promise((resolve) => {
    // Some NODE_OPTIONS are not allowed in a worker, which would then never start.
    const worker = new Worker(new URL(import.meta.url), { workerData: { kgrtesGuard: true, mode, text }, env: { ...env, NODE_OPTIONS: undefined } });
    // `decide` runs once: `failed` also locks the browser, and the worker's exit always
    // follows its answer.
    let settled = false;
    const settle = (decide) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(decide());
    };
    const timer = setTimeout(() => settle(() => failed(`no decision within ${ms / 1000} s (command too long or git too slow)`)), ms);
    worker.once('message', (result) => settle(() => result));
    worker.once('error', (err) => settle(() => failed(err instanceof Error ? err.message : String(err))));
    worker.once('exit', () => settle(() => failed('the check ended without a decision')));
  });
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (!isMainThread) {
  if (workerData?.kgrtesGuard) parentPort.postMessage(await run(workerData.mode, workerData.text, process.env));
} else if (isMain()) {
  const mode = process.argv[2];
  if (mode !== 'pre' && mode !== 'post') {
    process.stderr.write('usage: guard.mjs pre|post\n');
    process.exit(1);
  }
  const { stdout, code } = await runWithDeadline(mode, await readStdin(), process.env);
  process.stdout.write(stdout, () => process.exit(code));
}
