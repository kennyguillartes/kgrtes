import './git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../plugins/kgrtes/scripts/copies.mjs', import.meta.url));

// A project on sprint branch feat/x with a few committed files.
function project() {
  const root = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'kg copies-'))), 'my app');
  mkdirSync(join(root, 'src'), { recursive: true });
  const git = (cwd, ...a) => {
    const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(root, 'init', '-q', '-b', 'main');
  for (const f of ['a', 'b', 'c']) writeFileSync(join(root, 'src', `${f}.txt`), `${f}\n1\n2\n3\n4\n5\n6\n7\n8\n9\nend\n`);
  writeFileSync(join(root, '.gitignore'), '.env\nnode_modules/\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'switch', '-q', '-c', 'feat/x');
  const run = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
    return { ok: r.status === 0, out: r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').pop()) : null, err: r.stderr };
  };
  const must = (...args) => {
    const r = run(...args);
    assert.ok(r.ok, r.err);
    return r.out;
  };
  const commit = (id, file, change, message = `feat: ${id}`) => {
    const dir = join(root, '.claude', 'worktrees', `kgrtes-${id}`);
    const path = join(dir, file);
    writeFileSync(path, change(existsSync(path) ? readFileSync(path, 'utf8') : ''));
    git(dir, 'add', file);
    git(dir, 'commit', '-q', '-m', message);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const show = (ref, file) => git(root, 'show', `${ref}:${file}`);
  return { root, git, run, must, commit, show };
}

test('copies get their own folder, branch and port, and stay out of git status', () => {
  const p = project();
  const t1 = p.must('add', 'T1');
  const t2 = p.must('add', 'T2');
  assert.equal(t1.copy, join(p.root, '.claude', 'worktrees', 'kgrtes-T1'));
  assert.equal(t1.branch, 'feat/x--T1');
  assert.notEqual(t1.port, t2.port);
  assert.equal(p.git(p.root, 'status', '--porcelain'), '');
  assert.equal(p.git(t1.copy, 'status', '--porcelain'), '');
  assert.equal(p.run('add', 'T1').ok, false);
  assert.match(p.run('add', '../T9').err, /not a packet ID/);
});

test('join merges approved packets in order and checks every file', () => {
  const p = project();
  p.must('add', 'T1');
  p.must('add', 'T2');
  const s2 = p.commit('T2', 'src/b.txt', (t) => `${t}T2\n`);
  const s1 = p.commit('T1', 'src/a.txt', (t) => `${t}T1\n`);
  assert.match(p.run('join', 'T1').err, /T1 is not approved/);
  p.must('approve', 'T2', s2);
  p.must('approve', 'T1', s1);
  const r = p.must('join', 'T1', 'T2');
  assert.deepEqual(r.joined, ['T1', 'T2']);
  assert.equal(r.filesChecked, 2);
  assert.match(p.show('HEAD', 'src/a.txt'), /T1$/);
  assert.match(p.show('HEAD', 'src/b.txt'), /T2$/);
  // The reviewed commits themselves are in the branch, in dispatch order.
  const log = p.git(p.root, 'log', '--first-parent', '--reverse', '--format=%s', 'main..HEAD').split('\n');
  assert.deepEqual(log, ['chore(sprint): join T1', 'chore(sprint): join T2']);
  p.git(p.root, 'merge-base', '--is-ancestor', s1, 'HEAD');
  assert.deepEqual(p.must('join', 'T1', 'T2').joined, []); // joining again changes nothing
});

test('a packet that touches the same file starts from the earlier one', () => {
  const p = project();
  p.must('add', 'T1');
  const s1 = p.commit('T1', 'src/a.txt', (t) => t.replace('5', 'five'));
  p.must('add', 'T2', '--with', 'T1');
  const s2 = p.commit('T2', 'src/a.txt', (t) => t.replace('five', 'FIVE'));
  p.must('approve', 'T1', s1);
  p.must('approve', 'T2', s2);
  p.must('join', 'T1', 'T2');
  assert.match(p.show('HEAD', 'src/a.txt'), /FIVE/);
});

test('two packets that changed one file separately are refused, even when git could merge them', () => {
  const p = project();
  p.must('add', 'T1');
  p.must('add', 'T2');
  const s1 = p.commit('T1', 'src/a.txt', (t) => `top\n${t}`);
  const s2 = p.commit('T2', 'src/a.txt', (t) => `${t}bottom\n`);
  p.must('approve', 'T1', s1);
  p.must('approve', 'T2', s2);
  const before = p.git(p.root, 'rev-parse', 'HEAD');
  assert.match(p.run('join', 'T1', 'T2').err, /src\/a\.txt: T2 and T1 both changed it separately; run refresh T2 --with T1/);
  assert.equal(p.git(p.root, 'rev-parse', 'HEAD'), before);
  // After a refresh the packet needs a new review, then it joins.
  assert.equal(p.must('refresh', 'T2', '--with', 'T1').changed, true);
  assert.match(p.run('join', 'T1', 'T2').err, /T2 is not approved/);
  p.must('approve', 'T2', p.git(join(p.root, '.claude/worktrees/kgrtes-T2'), 'rev-parse', 'HEAD'));
  p.must('join', 'T1', 'T2');
  assert.match(p.show('HEAD', 'src/a.txt'), /^top[\s\S]*bottom$/);
});

test('a stacked packet is refused when the one below it got a later fix', () => {
  const p = project();
  p.must('add', 'T1');
  const s1 = p.commit('T1', 'src/a.txt', (t) => `${t}one\n`);
  p.must('add', 'T2', '--with', 'T1');
  const s2 = p.commit('T2', 'src/b.txt', (t) => `${t}two\n`);
  p.must('approve', 'T1', s1);
  p.must('approve', 'T2', s2);
  p.must('approve', 'T1', p.commit('T1', 'src/a.txt', (t) => `${t}fix\n`));
  assert.match(p.run('join', 'T1', 'T2').err, /src\/a\.txt: T2 and T1 both changed it separately/);
  p.must('refresh', 'T2', '--with', 'T1');
});

test('a file the sprint branch changed since the copy began needs a refresh', () => {
  const p = project();
  p.must('add', 'T1');
  p.must('add', 'T2');
  p.must('approve', 'T1', p.commit('T1', 'src/a.txt', (t) => `top\n${t}`));
  p.must('join', 'T1');
  p.must('approve', 'T2', p.commit('T2', 'src/a.txt', (t) => `${t}bottom\n`));
  assert.match(p.run('join', 'T2').err, /T2 and the sprint branch both changed it; run refresh T2/);
});

test('two packets that add the exact same file both join, together or one after the other', () => {
  for (const together of [true, false]) {
    const p = project();
    p.must('add', 'T1');
    p.must('add', 'T2');
    for (const id of ['T1', 'T2']) {
      p.commit(id, 'src/shared.txt', () => 'same\n', `feat: ${id} shared`);
      p.git(join(p.root, '.claude/worktrees', `kgrtes-${id}`), 'tag', `shared-${id}`);
    }
    const s1 = p.commit('T1', 'src/a.txt', (t) => `${t}one\n`);
    const s2 = p.commit('T2', 'src/b.txt', (t) => `${t}two\n`);
    p.must('approve', 'T1', p.git(p.root, 'rev-parse', 'shared-T1'), s1);
    p.must('approve', 'T2', p.git(p.root, 'rev-parse', 'shared-T2'), s2);
    if (together) p.must('join', 'T1', 'T2');
    else {
      p.must('join', 'T1');
      p.must('join', 'T2');
    }
    assert.equal(p.show('HEAD', 'src/shared.txt'), 'same');
    assert.match(p.show('HEAD', 'src/b.txt'), /two$/);
  }
});

test('approval is tied to the exact commit', () => {
  const p = project();
  p.must('add', 'T1');
  const s1 = p.commit('T1', 'src/a.txt', (t) => `${t}one\n`);
  p.must('approve', 'T1', s1);
  const s2 = p.commit('T1', 'src/a.txt', (t) => `${t}sneaked in\n`);
  assert.match(p.run('join', 'T1').err, /changed after it was approved/);
  assert.match(p.run('approve', 'T1', s1).err, /something changed after the check/);
  writeFileSync(join(p.root, '.claude/worktrees/kgrtes-T1/src/c.txt'), 'loose\n');
  assert.match(p.run('approve', 'T1', s2).err, /uncommitted changes/);
});

test('a fix round after joining joins only the fix; deletions and new files are checked too', () => {
  const p = project();
  p.must('add', 'T1');
  const dir = join(p.root, '.claude/worktrees/kgrtes-T1');
  const first = p.commit('T1', 'src/new file.txt', () => 'new\n');
  p.git(dir, 'rm', '-q', 'src/c.txt');
  p.git(dir, 'commit', '-q', '-m', 'drop c');
  const second = p.git(dir, 'rev-parse', 'HEAD');
  assert.match(p.run('approve', 'T1', second).err, /nobody named as checked/);
  p.must('approve', 'T1', first, second);
  assert.equal(p.must('join', 'T1').filesChecked, 2);
  assert.equal(existsSync(join(p.root, 'src/c.txt')), false);
  p.must('approve', 'T1', p.commit('T1', 'src/new file.txt', (t) => `${t}fix\n`));
  assert.deepEqual(p.must('join', 'T1'), { joined: ['T1'], head: p.git(p.root, 'rev-parse', 'HEAD'), filesChecked: 1 });
});

test('the main folder must be clean and on the sprint branch; engineering files may change', () => {
  const p = project();
  p.must('add', 'T1');
  p.must('approve', 'T1', p.commit('T1', 'src/a.txt', (t) => `${t}one\n`));
  mkdirSync(join(p.root, '.claude/engineering'), { recursive: true });
  writeFileSync(join(p.root, '.claude/engineering/LOG.md'), 'x\n');
  writeFileSync(join(p.root, 'loose.txt'), 'x\n');
  assert.match(p.run('join', 'T1').err, /main folder has uncommitted changes:\n\?\? loose\.txt/);
  rmSync(join(p.root, 'loose.txt'));
  p.git(p.root, 'switch', '-q', 'main');
  assert.match(p.run('join', 'T1').err, /belongs to feat\/x--T1, but the main folder is on main/);
  p.git(p.root, 'switch', '-q', 'feat/x');
  p.must('join', 'T1');
});

test('--copy takes only git-ignored files, --setup runs in the copy', () => {
  const p = project();
  writeFileSync(join(p.root, '.env'), 'A=1\n');
  assert.match(p.run('add', 'T1', '--copy', 'src/a.txt').err, /git does not ignore it/);
  assert.match(p.run('add', 'T1', '--copy', '../x').err, /no such file in the project/);
  const t1 = p.must('add', 'T1', '--copy', '.env', '--setup', 'node -e "require(\'fs\').mkdirSync(\'node_modules\')"');
  assert.equal(readFileSync(join(t1.copy, '.env'), 'utf8'), 'A=1\n');
  assert.ok(existsSync(join(t1.copy, 'node_modules')));
  assert.match(p.run('add', 'T2', '--setup', 'node -e "process.exit(3)"').err, /setup command failed.*exit 3/);
});

test('remove keeps unjoined work unless told to drop it', () => {
  const p = project();
  p.must('add', 'T1');
  p.must('add', 'T2');
  const s1 = p.commit('T1', 'src/a.txt', (t) => `${t}one\n`);
  assert.match(p.run('remove', 'T1').err, /not joined/);
  p.must('approve', 'T1', s1);
  p.must('join', 'T1');
  assert.deepEqual(p.must('remove', 'all').removed, ['T1', 'T2']);
  assert.equal(p.git(p.root, 'branch', '--list', 'feat/x--*'), '');
});

test('several copies can be made at the same moment', async () => {
  const p = project();
  const results = await Promise.all(
    ['T1', 'T2', 'T3', 'T4'].map(
      (id) =>
        new Promise((done) => {
          const c = spawn(process.execPath, [script, 'add', id], { cwd: p.root });
          let out = '';
          c.stdout.on('data', (d) => (out += d));
          c.on('close', () => done(JSON.parse(out)));
        }),
    ),
  );
  assert.equal(new Set(results.map((r) => r.port)).size, 4);
  assert.equal(p.must('status').copies.length, 4);
});

const SERVER = `node -e "require('http').createServer((q,s)=>s.end(process.cwd())).listen(process.env.PORT)"`;

test('a port the project itself uses is never handed out', () => {
  const p = project();
  const first = p.must('add', 'T1').port;
  p.must('remove', 'T1');
  writeFileSync(join(p.root, 'playwright.config.ts'), `webServer: { url: 'http://localhost:${first}' }, api: ${first + 1}`);
  mkdirSync(join(p.root, '.claude', 'engineering'), { recursive: true });
  writeFileSync(join(p.root, '.claude', 'engineering', 'PROFILE.md'), `local: http://localhost:${first + 2}\n`);
  p.git(p.root, 'add', 'playwright.config.ts');
  p.git(p.root, 'commit', '-q', '-m', 'config');
  assert.ok(p.must('add', 'T1').port > first + 2);
});

test('serve starts each copy on its own port, and stop ends it', async () => {
  const p = project();
  for (const id of ['T1', 'T2']) p.must('add', id);
  const running = ['T1', 'T2'].map((id) => spawn(process.execPath, [script, 'serve', id, '--', SERVER], { cwd: p.root }));
  try {
    for (const [i, c] of running.entries()) {
      const { url } = await new Promise((done, bad) => {
        c.stdout.once('data', (d) => done(JSON.parse(d)));
        c.once('close', () => bad(new Error('ended early')));
      });
      assert.match(await (await fetch(url)).text(), new RegExp(`kgrtes-T${i + 1}$`));
    }
    assert.match(p.run('serve', 'T1', '--', SERVER).err, /already runs its app/);
    const ended = new Promise((done) => running[0].once('exit', done));
    assert.equal(p.must('stop', 'T1').was, 'running');
    assert.equal(await ended, 0, 'stopping on purpose is not a failure');
    await assert.rejects(fetch(`http://localhost:${p.must('status').copies[0].port}`));
    p.must('remove', 'T2'); // stops its app first
  } finally {
    for (const c of running) c.kill();
  }
});

test('serve refuses a port something else already uses', async () => {
  const p = project();
  const other = createServer((q, s) => s.end('someone else')).listen(0, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  try {
    const port = String(other.address().port);
    p.must('add', 'T1', '--port', port);
    // Not spawnSync: this process must keep answering on the port.
    const err = await new Promise((done) => {
      const c = spawn(process.execPath, [script, 'serve', 'T1', '--', SERVER], { cwd: p.root });
      let text = '';
      c.stderr.on('data', (d) => (text += d));
      c.on('close', () => done(text));
    });
    assert.match(err, /already in use by something else/);
  } finally {
    other.close();
  }
});

test('a sprint inside a worktree joins there, not in the main repository folder', () => {
  const p = project();
  p.git(p.root, 'switch', '-q', 'main');
  const wt = join(p.root, '..', 'second');
  p.git(p.root, 'worktree', 'add', '-q', wt, 'feat/x');
  const run = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  };
  const { copy, branch } = run(wt, 'add', 'T1');
  assert.equal(branch, 'feat/x--T1');
  writeFileSync(join(copy, 'src', 'a.txt'), 'T1\n');
  p.git(copy, 'commit', '-qam', 'feat: T1');
  run(copy, 'approve', 'T1', p.git(copy, 'rev-parse', 'HEAD'));
  run(wt, 'join', 'T1');
  assert.equal(p.show('feat/x', 'src/a.txt'), 'T1');
  assert.notEqual(p.show('main', 'src/a.txt'), 'T1');
});

test('remove keeps a commit that is only on a detached HEAD', () => {
  const p = project();
  const { copy } = p.must('add', 'T1');
  p.git(copy, 'switch', '-q', '--detach');
  writeFileSync(join(copy, 'src', 'a.txt'), 'mine\n');
  p.git(copy, 'commit', '-qam', 'work');
  assert.match(p.run('remove', 'T1').err, /not joined/);
  p.must('remove', 'T1', '--discard');
});

test('stop leaves a program alone that only has the old process number', async () => {
  const p = project();
  const { copy } = p.must('add', 'T1');
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
  try {
    const file = join(copy, '.kgrtes-copy.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), app: { pid: other.pid } }));
    p.must('stop', 'T1');
    process.kill(other.pid, 0); // throws when it is gone
    assert.equal(other.signalCode, null);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).app, null);
  } finally {
    other.kill();
  }
});
