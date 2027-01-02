#!/usr/bin/env node
// Copies of the project for packets built side by side. Run by the coordinator only.
//
//   copies.mjs add T3 [--with T1,T2] [--port 5173] [--copy .env.local] [--setup "npm ci"]
//   copies.mjs refresh T3 [--with T1]     bring the sprint branch (and T1) into the copy
//   copies.mjs serve T3|main [--port n] -- "<start command, with {port} where it goes>"
//   copies.mjs adopt main --port n        the owner already runs this folder's app
//   copies.mjs stop T3|main
//   copies.mjs approve T3 <sha> …         every commit that was checked, the newest included
//   copies.mjs join T1 T2 …               in dispatch order, into the sprint branch
//   copies.mjs sync main                  bring newer commits of origin/main into the sprint branch
//   copies.mjs status
//   copies.mjs remove T3|all [--discard]
//
// A copy is a git worktree in <repo>/.claude/worktrees/kgrtes-T<n> on its own branch
// <sprint branch>--T<n>. .kgrtes-copy.json in the copy holds its port and app, for the
// Playwright config. What was checked and approved is kept in the copy's private git folder,
// where no agent may write. Prints one JSON line; errors go to stderr with exit code 1.
// Node built-ins and git only, so it runs the same on Windows, macOS and Linux.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COPY_FILE = '.kgrtes-copy.json';
const FIRST_PORT = 4300;
const LAST_PORT = 4399;

class Problem extends Error {}
const fail = (message) => {
  throw new Problem(message);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function git(cwd, ...args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).replace(/\r?\n$/, '');
  } catch (err) {
    throw new Problem(`git ${args.join(' ')} failed: ${`${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message}`);
  }
}
const gitOk = (cwd, ...args) => {
  try {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

// The project folder the sprint runs in, also when called from inside one of its copies.
// (It may itself be a worktree, so the main repository's folder is not the answer.)
export function mainRoot(cwd = process.cwd()) {
  const top = resolve(cwd, git(cwd, 'rev-parse', '--show-toplevel'));
  const parts = [basename(top), basename(dirname(top)), basename(dirname(dirname(top)))];
  const isCopy = /^kgrtes-T\d+$/.test(parts[0]) && parts[1] === 'worktrees' && parts[2] === '.claude';
  return isCopy ? resolve(top, '..', '..', '..') : top;
}

const packetId = (id) => (/^T\d+$/.test(id ?? '') ? id : fail(`"${id}" is not a packet ID like T3`));
const copiesDir = (root) => join(root, '.claude', 'worktrees');
export const copyPath = (root, id) => (id === 'main' ? root : join(copiesDir(root), `kgrtes-${packetId(id)}`));

export function readCopy(folder) {
  try {
    return JSON.parse(readFileSync(join(folder, COPY_FILE), 'utf8'));
  } catch {
    return null;
  }
}
// { start, checked: [commits], bringIns: [merges refresh made], approved }
const packetFile = (folder) => resolve(folder, git(folder, 'rev-parse', '--git-dir'), 'kgrtes-packet.json');
export function readPacket(root, id) {
  try {
    return JSON.parse(readFileSync(packetFile(copyPath(root, id)), 'utf8'));
  } catch {
    return fail(`the records of ${id} are missing; make its copy again`);
  }
}
const writePacket = (root, id, facts) => writeFileSync(packetFile(copyPath(root, id)), JSON.stringify(facts, null, 2));
const writeCopy = (folder, facts) => writeFileSync(join(folder, COPY_FILE), `${JSON.stringify(facts, null, 2)}\n`);
const needCopy = (root, id) => readCopy(copyPath(root, id)) ?? fail(`there is no copy for ${id}`);

export function listCopies(root) {
  const dir = copiesDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => /^kgrtes-(T\d+)$/.exec(name)?.[1])
    .filter((id) => id && readCopy(copyPath(root, id)))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

// Uncommitted work, workflow files excepted.
function dirtyFiles(folder) {
  return git(folder, 'status', '--porcelain', '--untracked-files=all')
    .split(/\r?\n/)
    .filter((line) => line !== '' && !line.slice(3).replace(/^"/, '').startsWith('.claude/engineering/'));
}
function needClean(folder, name) {
  const dirty = dirtyFiles(folder);
  if (dirty.length > 0) fail(`${name} has uncommitted changes:\n${dirty.slice(0, 20).join('\n')}`);
}

// Local-only ignore rules: they never touch a tracked file.
function excludeCopies(root) {
  const file = resolve(root, git(root, 'rev-parse', '--git-path', 'info/exclude'));
  const have = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const missing = ['.claude/worktrees/', COPY_FILE].filter((line) => !have.split(/\r?\n/).includes(line));
  if (missing.length === 0) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${have === '' || have.endsWith('\n') ? '' : '\n'}${missing.join('\n')}\n`);
}

// One copies.mjs at a time changes branches or hands out ports.
async function withLock(root, work) {
  const lock = join(copiesDir(root), '.kgrtes-lock');
  mkdirSync(copiesDir(root), { recursive: true });
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST' && err.code !== 'EPERM') throw err;
      const age = existsSync(lock) ? Date.now() - statSync(lock).mtimeMs : 0;
      if (age > 120_000 || tries > 1200) fail(`another copies.mjs holds ${lock}; delete that folder if none is running`);
      await sleep(100);
    }
  }
  try {
    return await work();
  } finally {
    rmdirSync(lock);
  }
}

// ------------------------------------------------------------------- ports

const answers = (port, host) =>
  new Promise((done) => {
    const socket = connect({ port, host });
    const end = (value) => {
      socket.destroy();
      done(value);
    };
    socket.setTimeout(1000, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
const canListen = (port, host) =>
  new Promise((done) => {
    const server = createServer();
    server.once('error', (err) => done(err.code !== 'EADDRINUSE' && err.code !== 'EACCES'));
    server.listen({ port, host }, () => server.close(() => done(true)));
  });
// Both address families: a server on ::1 alone still answers `localhost`.
export async function portInUse(port) {
  for (const host of ['127.0.0.1', '::1']) {
    if ((await answers(port, host)) || !(await canListen(port, host))) return true;
  }
  return false;
}

// Ports the project names for itself (its own test servers, mostly). They may be free now and
// taken as soon as the tests start. 4321 is the usual port of one framework (Astro).
function projectPorts(root) {
  const names = readdirSync(root).filter((name) => name === 'package.json' || /\.config\.[cm]?[jt]s$/.test(name));
  const ports = new Set([4321]);
  for (const file of [...names, join('.claude', 'engineering', 'PROFILE.md')]) {
    try {
      for (const [port] of readFileSync(join(root, file), 'utf8').matchAll(/(?<!\d)43\d\d(?!\d)/g)) ports.add(Number(port));
    } catch {
      // No such file.
    }
  }
  return ports;
}

async function choosePort(root, wanted) {
  const taken = new Set(listCopies(root).map((id) => readCopy(copyPath(root, id)).port));
  if (wanted !== undefined) {
    if (taken.has(wanted)) fail(`port ${wanted} belongs to another copy`);
    return wanted;
  }
  for (const port of projectPorts(root)) taken.add(port);
  for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
    if (!taken.has(port) && !(await portInUse(port))) return port;
  }
  return fail(`no free port between ${FIRST_PORT} and ${LAST_PORT}`);
}

// ------------------------------------------------------------------- the app

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}
function killTree(pid) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

function setApp(folder, app) {
  const facts = readCopy(folder);
  if (facts === null) return;
  if (app === null && facts.packet === 'main') unlinkSync(join(folder, COPY_FILE));
  else writeCopy(folder, { ...facts, app });
}

async function serve(root, id, options, command) {
  if (command === '') fail('serve needs the start command after --');
  const folder = copyPath(root, id);
  if (id === 'main') {
    excludeCopies(root);
    if (options.port === undefined) fail('serve main needs --port');
    if (readCopy(folder)?.app) fail('the main folder already has an app; stop it first');
    writeCopy(folder, { packet: 'main', port: options.port, app: null });
  }
  const { port, app } = needCopy(root, id);
  if (app && alive(app.pid)) fail(`${id} already runs its app (process ${app.pid}); stop it first`);
  if (await portInUse(port)) {
    setApp(folder, null);
    fail(`port ${port} is already in use by something else; the tests would not reach this copy`);
  }
  const line = command.replaceAll('{port}', String(port));
  const child = spawn(line, {
    cwd: folder,
    shell: true,
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: process.platform !== 'win32', // its own process group, so stop reaches its children
    env: { ...process.env, PORT: String(port) },
  });
  if (child.pid) setApp(folder, { pid: child.pid });
  let ended = false;
  const exit = new Promise((done) => child.once('error', () => done(1)).once('exit', (code) => done(code ?? 1))).then((code) => {
    ended = true;
    const wanted = existsSync(folder) && readCopy(folder)?.app?.stopping === true;
    if (existsSync(folder)) setApp(folder, null);
    return wanted ? 0 : code; // stopped by `stop`: not a failure
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => killTree(child.pid));
  // `stop` only asks. This process started the app, so it knows the process is still its own.
  const asked = setInterval(() => existsSync(folder) && readCopy(folder)?.app?.stopping && killTree(child.pid), 200);
  exit.then(() => clearInterval(asked));
  for (let i = 0; i < 600 && !ended; i++) {
    if ((await answers(port, '127.0.0.1')) || (await answers(port, '::1'))) {
      console.log(JSON.stringify({ ready: id, url: `http://localhost:${port}` }));
      break;
    }
    await sleep(200);
  }
  process.exitCode = await exit;
}

async function stop(root, id) {
  const folder = copyPath(root, id);
  const app = readCopy(folder)?.app;
  if (!app) return { stopped: id, was: 'not running' };
  if (app.pid) {
    const { port } = readCopy(folder);
    setApp(folder, { ...app, stopping: true });
    for (let i = 0; i < 50 && readCopy(folder)?.app; i++) await sleep(100);
    // `serve` is gone, or its app won't end. The number may belong to another program by now,
    // so use it only while something still answers on this copy's port.
    if (readCopy(folder)?.app && alive(app.pid) && (await portInUse(port))) {
      killTree(app.pid);
      for (let i = 0; i < 20 && (await portInUse(port)); i++) await sleep(100);
      if ((await portInUse(port)) && process.platform !== 'win32') process.kill(-app.pid, 'SIGKILL');
    }
  }
  if (readCopy(folder)) setApp(folder, null);
  return { stopped: id, was: app.adopted ? 'adopted' : 'running' };
}

// ------------------------------------------------------------------- copies

// Merges in the copy; a conflict leaves the copy as it was.
function mergeInto(folder, ref, message) {
  try {
    git(folder, 'merge', '--no-ff', '-m', message, ref);
  } catch (err) {
    const files = git(folder, 'diff', '--name-only', '--diff-filter=U');
    if (gitOk(folder, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')) git(folder, 'merge', '--abort');
    fail(files ? `${message}: conflict in ${files.split(/\r?\n/).join(', ')}` : err.message);
  }
}

const branchOf = (root, id) => needCopy(root, id).branch;

async function add(root, id, options) {
  packetId(id);
  const folder = copyPath(root, id);
  const made = await withLock(root, async () => {
    if (existsSync(folder)) fail(`${folder} already exists; use status, refresh or remove`);
    const sprint = git(root, 'symbolic-ref', '--short', 'HEAD');
    const branch = `${sprint}--${id}`;
    const inside = options.with.map((dep) => [dep, branchOf(root, dep)]);
    for (const file of options.copy) {
      const from = resolve(root, file);
      if (isAbsolute(file) || relative(root, from).startsWith('..') || !existsSync(from)) fail(`--copy ${file}: no such file in the project`);
      if (!gitOk(root, 'check-ignore', '-q', file)) fail(`--copy ${file}: git does not ignore it, so it could be committed`);
    }
    excludeCopies(root);
    const port = await choosePort(root, options.port);
    const old = gitOk(root, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`);
    git(root, 'worktree', 'prune');
    git(root, 'worktree', 'add', '-q', ...(old ? [folder, branch] : ['-b', branch, folder, 'HEAD']));
    try {
      for (const [dep, ref] of inside) {
        if (!gitOk(folder, 'merge-base', '--is-ancestor', ref, 'HEAD')) mergeInto(folder, ref, `chore(sprint): start ${id} from ${dep}`);
      }
    } catch (err) {
      git(root, 'worktree', 'remove', '--force', folder);
      if (!old) git(root, 'branch', '-D', branch);
      throw err;
    }
    for (const file of options.copy) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      copyFileSync(resolve(root, file), join(folder, file));
    }
    writePacket(root, id, { start: git(folder, 'rev-parse', 'HEAD'), checked: [], bringIns: [], approved: null });
    writeCopy(folder, { packet: id, branch, port, app: null });
    return { copy: folder, packet: id, branch, port };
  });
  if (options.setup) {
    const code = await new Promise((done) =>
      spawn(options.setup, { cwd: folder, shell: true, stdio: ['ignore', 2, 2] }).once('error', () => done(1)).once('exit', done),
    );
    if (code !== 0) fail(`the setup command failed in ${folder} (exit ${code}): ${options.setup}`);
    needClean(folder, `${id}, after its setup command,`);
  }
  return made;
}

const refresh = (root, id, options) =>
  withLock(root, () => {
    const folder = copyPath(root, id);
    const facts = readPacket(root, id);
    needClean(folder, id);
    const before = git(folder, 'rev-parse', 'HEAD');
    const refs = [['the sprint branch', git(root, 'rev-parse', 'HEAD')], ...options.with.map((dep) => [dep, branchOf(root, dep)])];
    for (const [name, ref] of refs) {
      if (!gitOk(folder, 'merge-base', '--is-ancestor', ref, 'HEAD')) {
        mergeInto(folder, ref, `chore(sprint): bring ${name} into ${id}`);
        facts.bringIns.push(git(folder, 'rev-parse', 'HEAD'));
      }
    }
    const head = git(folder, 'rev-parse', 'HEAD');
    if (head !== before) writePacket(root, id, { ...facts, approved: null });
    return { refreshed: id, head, changed: head !== before };
  });

// The packet's own commits: made in its copy since it was created, merges included.
const ownCommits = (root, { start, bringIns }, tip) =>
  git(root, 'rev-list', '--first-parent', `${start}..${tip}`).split(/\r?\n/).filter((sha) => sha !== '' && !bringIns.includes(sha));

function approve(root, id, shas) {
  const folder = copyPath(root, id);
  needCopy(root, id);
  const facts = readPacket(root, id);
  needClean(folder, id);
  if (shas.length === 0 || !shas.every((sha) => /^[0-9a-f]{7,40}$/.test(sha))) fail('approve needs the commits that were checked');
  const head = git(folder, 'rev-parse', 'HEAD');
  if (git(folder, 'rev-parse', needCopy(root, id).branch) !== head) fail(`the copy of ${id} is not on its own branch`);
  if (!shas.some((sha) => head.startsWith(sha))) fail(`${id} is at ${head}, not at ${shas.at(-1)}: something changed after the check`);
  const named = shas.map((sha) => git(folder, 'rev-parse', '--verify', `${sha}^{commit}`));
  const own = ownCommits(root, facts, head);
  const unchecked = own.filter((sha) => !named.includes(sha) && !facts.checked.includes(sha));
  if (unchecked.length > 0) {
    fail(`${id} has commits nobody named as checked:\n${unchecked.map((sha) => git(folder, 'log', '-1', '--format=%h %s', sha)).join('\n')}`);
  }
  writePacket(root, id, { ...facts, checked: [...new Set([...facts.checked, ...own])], approved: head });
  return { approved: id, sha: head };
}

// { path: "<mode> <blob>" } for every file that differs, `-` for a deleted one.
export function changes(cwd, from, to) {
  const out = {};
  const parts = git(cwd, 'diff', '--raw', '-z', '--no-renames', '--no-abbrev', '--no-ext-diff', from, to).split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, , blob, status] = parts[i].split(' ');
    out[parts[i + 1]] = status === 'D' ? '-' : `${mode} ${blob}`;
  }
  return out;
}

// Merges approved packets in the given order. Afterwards every file that changed must be,
// byte for byte, the version that was reviewed, and nothing else may have changed.
const joinPackets = (root, ids) =>
  withLock(root, () => {
    if (ids.length === 0) fail('join needs the packet IDs, in dispatch order');
    needClean(root, 'the main folder');
    const sprint = git(root, 'symbolic-ref', '--short', 'HEAD');
    const before = git(root, 'rev-parse', 'HEAD');
    const contains = (tip, older) => gitOk(root, 'merge-base', '--is-ancestor', older, tip);

    const packets = [];
    for (const id of ids) {
      const { branch } = needCopy(root, id);
      const { approved } = readPacket(root, id);
      if (branch !== `${sprint}--${id}`) fail(`${id} belongs to ${branch}, but the main folder is on ${sprint}`);
      if (!approved) fail(`${id} is not approved`);
      needClean(copyPath(root, id), id);
      if (git(root, 'rev-parse', branch) !== approved) fail(`${id} changed after it was approved`);
      if (contains(before, approved)) continue; // joined earlier
      const base = git(root, 'merge-base', before, approved);
      packets.push({ id, branch, tip: approved, files: changes(root, base, approved), since: changes(root, base, before) });
    }

    // What a packet took over from another one must have been checked there.
    const checked = new Set(listCopies(root).flatMap((id) => readPacket(root, id).checked));
    for (const p of packets) {
      const unchecked = git(root, 'rev-list', '--no-merges', p.tip, '^HEAD').split(/\r?\n/).filter((sha) => sha !== '' && !checked.has(sha));
      if (unchecked.length > 0) fail(`${p.id} contains commits that were not checked:\n${unchecked.map((sha) => git(root, 'log', '-1', '--format=%h %s', sha)).join('\n')}`);
    }

    const expected = {};
    for (const p of packets) {
      for (const [path, version] of Object.entries(p.files)) {
        const other = expected[path];
        const where = `${path}: ${p.id}`;
        if (p.since[path] === version && other === undefined) continue; // the sprint branch has this very version already
        if (path in p.since && p.since[path] !== version) fail(`${where} and the sprint branch both changed it; run refresh ${p.id}, then review it again`);
        if (other === undefined || other.version === version || contains(p.tip, other.tip)) expected[path] = { version, tip: p.tip, id: p.id };
        else if (!contains(other.tip, p.tip)) fail(`${where} and ${other.id} both changed it separately; run refresh ${p.id} --with ${other.id}, then review it again`);
      }
    }

    try {
      for (const p of packets) mergeInto(root, p.branch, `chore(sprint): join ${p.id}`);
      const actual = changes(root, before, 'HEAD');
      const wrong = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].filter((path) => actual[path] !== expected[path]?.version);
      if (wrong.length > 0) fail(`the joined result differs from what was reviewed: ${wrong.slice(0, 20).join(', ')}`);
    } catch (err) {
      git(root, 'reset', '-q', '--keep', before);
      throw err;
    }
    return { joined: packets.map((p) => p.id), head: git(root, 'rev-parse', 'HEAD'), filesChecked: Object.keys(expected).length };
  });

const sync = (root, branch) =>
  withLock(root, () => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch ?? '')) fail('sync needs the remote branch');
    needClean(root, 'the main folder');
    git(root, 'fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
    const ref = `refs/remotes/origin/${branch}`;
    const changed = !gitOk(root, 'merge-base', '--is-ancestor', ref, 'HEAD');
    if (changed) mergeInto(root, ref, `chore(sprint): bring in ${branch}`);
    return { synced: branch, changed, head: git(root, 'rev-parse', 'HEAD') };
  });

function status(root) {
  const head = git(root, 'rev-parse', 'HEAD');
  return {
    main: { branch: git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), head, app: readCopy(root)?.app ?? null },
    copies: listCopies(root).map((id) => {
      const folder = copyPath(root, id);
      const { port, branch, app } = readCopy(folder);
      const { approved } = readPacket(root, id);
      const tip = git(folder, 'rev-parse', 'HEAD');
      return {
        packet: id, folder, branch, port, tip,
        approved: approved === tip,
        joined: approved === tip && gitOk(root, 'merge-base', '--is-ancestor', tip, head),
        uncommitted: dirtyFiles(folder).length,
        app: app && alive(app.pid) ? app.pid : null,
      };
    }),
  };
}

async function remove(root, id, options) {
  const ids = id === 'all' ? listCopies(root) : [packetId(id)];
  for (const one of ids) {
    const folder = copyPath(root, one);
    const { branch } = needCopy(root, one);
    if (!options.discard) {
      needClean(folder, one);
      const tips = [branch, git(folder, 'rev-parse', 'HEAD')];
      if (!tips.every((tip) => gitOk(root, 'merge-base', '--is-ancestor', tip, 'HEAD'))) fail(`${one} has commits that are not joined; add --discard to drop them`);
    }
    await stop(root, one);
    await withLock(root, () => {
      git(root, 'worktree', 'remove', '--force', folder);
      git(root, 'branch', '-D', branch);
    });
  }
  return { removed: ids };
}

// ------------------------------------------------------------------- command line

export function parseArgs(argv) {
  const options = { with: [], copy: [] };
  const words = [];
  const cut = argv.indexOf('--');
  const command = cut < 0 ? '' : argv.slice(cut + 1).join(' ');
  const args = cut < 0 ? argv : argv.slice(0, cut);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) words.push(a);
    else if (a === '--discard') options.discard = true;
    else if (args[i + 1] === undefined) fail(`${a} needs a value`);
    else if (a === '--with' || a === '--copy') options[a.slice(2)] = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--setup') options.setup = args[++i];
    else if (a === '--port') {
      options.port = Number(args[++i]);
      if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) fail(`"${args[i]}" is not a port`);
    } else fail(`unknown option ${a}`);
  }
  options.with.forEach(packetId);
  return { words, options, command };
}

async function main() {
  const { words, options, command } = parseArgs(process.argv.slice(2));
  const [verb, id] = words;
  const root = mainRoot();
  switch (verb) {
    case 'add': return add(root, id, options);
    case 'refresh': return refresh(root, packetId(id), options);
    case 'serve': return serve(root, id, options, command);
    case 'adopt': {
      if (id !== 'main' || options.port === undefined) fail('use: adopt main --port <n>');
      excludeCopies(root);
      writeCopy(root, { packet: 'main', port: options.port, app: { adopted: true } });
      return { adopted: 'main', port: options.port };
    }
    case 'stop': return stop(root, id);
    case 'approve': return approve(root, packetId(id), words.slice(2));
    case 'join': return joinPackets(root, words.slice(1).map(packetId));
    case 'sync': return sync(root, id);
    case 'status': return status(root);
    case 'remove': return remove(root, id, options);
    default: return fail('use: add | refresh | serve | adopt | stop | approve | join | sync | status | remove (see the top of copies.mjs)');
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().then(
    (result) => result !== undefined && console.log(JSON.stringify(result)),
    (err) => {
      console.error(`copies: ${err instanceof Problem ? err.message : err.stack}`);
      process.exitCode = 1;
    },
  );
}
