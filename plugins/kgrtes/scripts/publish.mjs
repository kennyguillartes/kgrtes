#!/usr/bin/env node
// Publishing finished packets straight to the default branch. Run by the coordinator only,
// and only in a sprint whose owner chose "publish each finished group".
//
//   publish.mjs permit --branch main --commit <sha> --packets T1,T2 --record <check record> [--also <sha>,…]
//   publish.mjs withdraw --commit <sha>
//   publish.mjs live --url https://… --commit <sha> [--minutes 10]
//
// `permit` checks that the commit is the clean, joined sprint branch, that it only adds to
// the remote branch, that the release engineer's check record passed for this commit, and
// that every commit it would publish belongs to one of the packets the owner approved (or
// is named in --also by the owner). `live` waits until the page at
// --url contains the commit's ID.
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyPath, git, mainRoot, readCopy, readPacket } from './copies.mjs';
import { isLoopback } from './lib/hosts.mjs';
import { deletePermit, writePermit } from './lib/permit.mjs';
import { effectivePushUrl } from './lib/project.mjs';

const fail = (message) => {
  throw new Error(message);
};
const lines = (text) => text.split(/\r?\n/).filter(Boolean);
const FULL_SHA_RE = /^[0-9a-f]{40}$/;
const isAncestor = (cwd, older, newer) => {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', older, newer], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

function permit(root, o, homeDir) {
  if (!FULL_SHA_RE.test(o.commit ?? '')) fail('permit needs --commit with the full commit ID');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(o.branch ?? '')) fail('permit needs --branch');
  if (o.packets.length === 0) fail('permit needs --packets, the packets the owner approved');
  if (git(root, 'rev-parse', 'HEAD') !== o.commit) fail(`the sprint branch is not at ${o.commit}`);
  const dirty = lines(git(root, 'status', '--porcelain')).filter((l) => !l.slice(3).startsWith('.claude/engineering/'));
  if (dirty.length > 0) fail(`the main folder has uncommitted changes:\n${dirty.join('\n')}`);

  if (!o.record) fail('permit needs --record, the file of the passed check');
  const record = readFileSync(resolve(root, o.record), 'utf8');
  if (!/^STATUS: CHECKED\s*$/m.test(record) || !record.includes(o.commit)) fail(`${o.record} is not a passed check of ${o.commit}`);

  git(root, 'fetch', '-q', 'origin', `+refs/heads/${o.branch}:refs/remotes/origin/${o.branch}`);
  const remote = git(root, 'rev-parse', `refs/remotes/origin/${o.branch}`);
  if (!isAncestor(root, remote, o.commit)) fail(`origin/${o.branch} has newer commits: run copies.mjs sync ${o.branch}, then check everything again`);

  // Only what was checked in the approved packets' own copies.
  const allowed = new Set(o.also.map((sha) => git(root, 'rev-parse', '--verify', `${sha}^{commit}`)));
  for (const id of o.packets) {
    const copy = readCopy(copyPath(root, id)) ?? fail(`there is no copy for ${id}`);
    const { approved, checked } = readPacket(root, id);
    if (!approved || git(root, 'rev-parse', copy.branch) !== approved) fail(`${id} is not approved`);
    if (!isAncestor(root, approved, o.commit)) fail(`${id} is not joined`);
    for (const sha of checked) allowed.add(sha);
  }
  const publishing = lines(git(root, 'rev-list', '--no-merges', `${remote}..${o.commit}`));
  if (publishing.length === 0) fail(`there is nothing new to publish on ${o.branch}`);
  const extra = publishing.filter((sha) => !allowed.has(sha));
  if (extra.length > 0) {
    fail(`these commits belong to no approved packet:\n${extra.map((sha) => git(root, 'log', '-1', '--format=%h %s', sha)).join('\n')}`);
  }
  // A merge must be what git makes of its two sides by itself, or it could hide a change.
  for (const line of lines(git(root, 'rev-list', '--merges', '--parents', `${remote}..${o.commit}`))) {
    const [merge, ...parents] = line.split(' ');
    if (allowed.has(merge)) continue;
    let tree = null;
    try {
      tree = parents.length === 2 && lines(git(root, 'merge-tree', '--write-tree', ...parents))[0];
    } catch {
      // A conflict, or a git older than 2.38: this merge can't be checked.
    }
    if (tree !== git(root, 'rev-parse', `${merge}^{tree}`)) fail(`merge ${merge.slice(0, 7)} is not a plain merge of its two sides, so it could hide a change (or this git is older than 2.38)`);
  }
  const made = writePermit(homeDir, { commit: o.commit, branch: o.branch, url: effectivePushUrl(root), packets: o.packets });
  return {
    permit: o.commit,
    branch: o.branch,
    commits: publishing.length,
    expires: new Date(made.expires).toISOString(),
    push: `git push origin ${o.commit}:refs/heads/${o.branch}`,
  };
}

// curl, because it honours the machine's proxy settings and exists on all three systems.
// `-q` ignores a personal curl settings file, which could turn redirects on. A redirect is
// reported, never followed: this check contacts the address it was given and nothing else.
const read = (url) =>
  new Promise((done) =>
    execFile(
      'curl',
      ['-q', '-sS', '--fail', '--max-time', '20', '--proto', '=http,https', '-H', 'Cache-Control: no-cache', '-w', '\n%{redirect_url}', url],
      { maxBuffer: 1 << 26, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const cut = stdout.lastIndexOf('\n');
        done(err ? { error: stderr.trim() || err.message } : { text: stdout.slice(0, cut), redirect: stdout.slice(cut + 1).trim() });
      },
    ),
  );

async function live(o) {
  if (!FULL_SHA_RE.test(o.commit ?? '')) fail('live needs --commit with the full commit ID');
  const url = new URL(o.url ?? fail('live needs --url'));
  if (url.protocol !== 'https:' && !isLoopback(url.hostname)) fail('live needs an https address');
  const until = Date.now() + (o.minutes ?? 10) * 60_000;
  let seen = 'nothing yet';
  for (;;) {
    url.searchParams.set('kgrtes', String(Date.now())); // past any cache
    const { error, text, redirect } = await read(url.href);
    if (error) seen = error;
    else if (redirect) {
      const to = new URL(redirect);
      seen = `it redirects to ${to.origin}${to.pathname}; use the final address as the live check`;
    }
    else {
      const ids = text.match(/\b[0-9a-f]{7,40}\b/g) ?? [];
      if (ids.some((id) => o.commit.startsWith(id))) return { live: o.commit, url: o.url };
      seen = ids.length > 0 ? `the page names ${ids.slice(0, 3).join(', ')}` : 'the page names no commit';
    }
    if (Date.now() >= until) fail(`${o.url} does not run ${o.commit}: ${seen}`);
    await new Promise((r) => setTimeout(r, Math.min(10_000, Math.max(0, until - Date.now()))));
  }
}

export function parse(argv) {
  const o = { packets: [], also: [] };
  for (let i = 1; i < argv.length; i += 2) {
    const [name, value] = [argv[i], argv[i + 1]];
    if (value === undefined) fail(`${name} needs a value`);
    if (name === '--packets' || name === '--also') o[name.slice(2)] = value.split(',').map((s) => s.trim()).filter(Boolean);
    else if (name === '--minutes') o.minutes = Number(value);
    else if (['--branch', '--commit', '--url', '--record'].includes(name)) o[name.slice(2)] = value;
    else fail(`unknown option ${name}`);
  }
  return o;
}

async function main(argv) {
  const o = parse(argv);
  const home = process.env.KGRTES_HOME_DIR || homedir();
  if (argv[0] === 'permit') return permit(mainRoot(), o, home);
  if (argv[0] === 'withdraw') return { withdrawn: deletePermit(home, o.commit) };
  if (argv[0] === 'live') return live(o);
  return fail('use: permit | withdraw | live (see the top of publish.mjs)');
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then(
    (result) => console.log(JSON.stringify(result)),
    (err) => {
      console.error(`publish: ${err.message}`);
      process.exitCode = 1;
    },
  );
}
