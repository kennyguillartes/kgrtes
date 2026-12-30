// Project facts the agent guard needs. Node built-ins only.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

// The value of the first `e2e_dir:` line in .claude/engineering/PROFILE.md,
// with backticks and quotes stripped, or null when absent, empty or unreadable.
export function readE2eDir(projectDir) {
  let text;
  try {
    text = readFileSync(join(projectDir, '.claude', 'engineering', 'PROFILE.md'), 'utf8');
  } catch {
    return null;
  }
  const m = /^[ \t>*-]*e2e_dir:[ \t]*(.*)$/m.exec(text);
  if (!m) return null;
  const value = m[1].replace(/[`"']/g, '').trim();
  return value === '' ? null : value;
}

// Every git call here has a short timeout: together they must end well before the
// hook's own 10 s limit.

// The remote's default branch (origin/HEAD), or `main` when it can't be read.
export function defaultBranch(projectDir) {
  try {
    const out = execFileSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    }).trim();
    const name = out.replace(/^origin\//, '');
    return name === '' ? 'main' : name;
  } catch {
    return 'main';
  }
}

// Keys that reroute or intercept `git push origin <branch>`: a push refspec or
// push URL on a remote, URL rewriting, hooks path, a per-branch push remote,
// a default push remote. `git config` lowercases section and variable names.
const PUSH_ROUTING_KEYS = String.raw`^(remote\..*\.(push|pushurl)|url\..+\.(insteadof|pushinsteadof)|core\.hookspath|branch\..+\.pushremote|remote\.pushdefault)$`;

const GIT_OPTS = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1200 };

// Where `git push origin …` really goes, with every URL rewrite applied; '' when there
// isn't exactly one address.
export function effectivePushUrl(projectDir) {
  const urls = execFileSync('git', ['remote', 'get-url', '--push', '--all', 'origin'], { ...GIT_OPTS, cwd: projectDir }).trim().split(/\r?\n/);
  return urls.length === 1 ? urls[0] : '';
}

// A URL rewrite matters only when it changes where this push goes.
function rewriteChangesPush(projectDir) {
  try {
    const plain = execFileSync('git', ['config', '--get-all', 'remote.origin.url'], { ...GIT_OPTS, cwd: projectDir }).trim();
    return plain === '' || effectivePushUrl(projectDir) !== plain;
  } catch {
    return true; // can't tell: treat it as a change
  }
}

// Looks at the repository itself before the release engineer's push is
// allowed. Returns null when the push is plain, or a refusal that starts with
// "push needs the owner:" and names the setting (key, and local or global
// config) or the hook path. Throws when the repository cannot be inspected.
export function pushConfigProblem(projectDir, branch) {
  const opts = { ...GIT_OPTS, cwd: projectDir };
  let found = '';
  try {
    found = execFileSync('git', ['config', '--show-scope', '--get-regexp', PUSH_ROUTING_KEYS], opts);
  } catch (err) {
    // Exit status 1 means "no matching key".
    if (!err || err.status !== 1) throw new Error(`cannot read the git configuration (${err && err.message})`);
  }
  for (const line of found.trim().split(/\r?\n/).filter(Boolean)) {
    // "<scope><TAB><key> <value>"
    const [scope, rest = ''] = line.split('\t');
    const key = rest.split(/\s/)[0];
    if (/^url\./i.test(key) && !rewriteChangesPush(projectDir)) continue;
    return `push needs the owner: the ${scope} git config sets ${key}, which changes where a push goes`;
  }
  const hook = execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-push'], opts).trim();
  if (hook !== '' && !hook.endsWith('.sample') && existsSync(resolve(projectDir, hook))) {
    return `push needs the owner: the repository has a pre-push hook at ${resolve(projectDir, hook)}`;
  }
  return null;
}
