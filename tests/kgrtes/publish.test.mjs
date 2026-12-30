import './git-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideAgentPre } from '../../plugins/kgrtes/scripts/lib/agent-policy.mjs';
import { usePermit, writePermit } from '../../plugins/kgrtes/scripts/lib/permit.mjs';
import { pushConfigProblem } from '../../plugins/kgrtes/scripts/lib/project.mjs';

const scripts = (name) => fileURLToPath(new URL(`../../plugins/kgrtes/scripts/${name}`, import.meta.url));

// A project with a remote, two approved and joined packets, and a passed check.
function project() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'kg-publish-')));
  const [root, remote, home] = ['app', 'remote.git', 'home'].map((n) => join(base, n));
  mkdirSync(root);
  mkdirSync(home);
  const git = (cwd, ...a) => {
    const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const node = (script, ...args) => {
    const r = spawnSync(process.execPath, [scripts(script), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, KGRTES_HOME_DIR: home } });
    return { ok: r.status === 0, out: r.stdout.trim() && JSON.parse(r.stdout.trim().split('\n').pop()), err: r.stderr };
  };
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'switch', '-q', '-c', 'feat/x');
  const packet = (id, file) => {
    assert.ok(node('copies.mjs', 'add', id).ok);
    const dir = join(root, '.claude', 'worktrees', `kgrtes-${id}`);
    writeFileSync(join(dir, file), `${id}\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', `feat: ${id}`);
    assert.ok(node('copies.mjs', 'approve', id, git(dir, 'rev-parse', 'HEAD')).ok);
    const joined = node('copies.mjs', 'join', id);
    assert.ok(joined.ok, joined.err);
  };
  packet('T1', 'one.txt');
  packet('T2', 'two.txt');
  const head = () => git(root, 'rev-parse', 'HEAD');
  const record = join(base, 'group-1.md');
  const permit = (packets = 'T1,T2', ...more) => {
    writeFileSync(record, `# Check\nSTATUS: CHECKED\nHEAD: ${head()}\n`);
    return node('publish.mjs', 'permit', '--branch', 'main', '--commit', head(), '--packets', packets, '--record', record, ...more);
  };
  const ctx = { projectDir: root, homeDir: home, platform: process.platform, env: {} };
  const bash = (command, role = 'release-engineer') => decideAgentPre(role, 'Bash', { command }, ctx);
  return { base, root, remote, home, git, node, head, permit, record, bash };
}

test('a group is published once, only at the exact commit of the permit', () => {
  const p = project();
  const push = `git push origin ${p.head()}:refs/heads/main`;
  assert.match(p.bash(push).reason, /no permit/);
  const made = p.permit();
  assert.ok(made.ok, made.err);
  assert.equal(made.out.push, push);
  for (const other of [
    `git push origin ${p.head()}:refs/heads/other`,
    `git push --force origin ${p.head()}:refs/heads/main`,
    `git push origin +${p.head()}:refs/heads/main`,
    `git push origin ${p.head()}:refs/heads/main && echo done`,
    'git push origin HEAD:refs/heads/main',
    'git push -u origin main',
  ]) {
    assert.equal(p.bash(other).allow, false, other);
    assert.ok(p.permit().ok);
  }
  for (const role of ['builder', 'reviewer', 'qa-engineer', 'lead-engineer', 'retro']) assert.equal(p.bash(push, role).allow, false, role);
  assert.equal(p.bash(push).allow, true);
  assert.match(p.bash(push).reason, /no permit/, 'used up');
  p.git(p.root, ...push.split(' ').slice(1));
  assert.equal(p.git(p.remote, 'rev-parse', 'main'), p.head());
});

test('no permit for work the owner did not approve, a failed check or a moved branch', () => {
  const p = project();
  assert.match(p.permit('T1').err, /belong to no approved packet[\s\S]*feat: T2/);
  assert.match(p.permit('T1,T9').err, /no copy for T9/);
  writeFileSync(p.record, `STATUS: FAILED\nHEAD: ${p.head()}\n`);
  assert.match(p.node('publish.mjs', 'permit', '--branch', 'main', '--commit', p.head(), '--packets', 'T1,T2', '--record', p.record).err, /not a passed check/);

  writeFileSync(join(p.root, 'extra.txt'), 'x\n');
  assert.match(p.permit().err, /uncommitted/);
  p.git(p.root, 'add', '.');
  p.git(p.root, 'commit', '-q', '-m', 'docs: spec');
  assert.match(p.permit().err, /docs: spec/);
  assert.ok(p.permit('T1,T2', '--also', p.head()).ok, 'the owner named this commit');

  // Someone else publishes in the meantime.
  const other = join(p.base, 'other');
  p.git(p.base, 'clone', '-q', p.remote, other);
  writeFileSync(join(other, 'theirs.txt'), 't\n');
  p.git(other, 'add', '.');
  p.git(other, 'commit', '-q', '-m', 'theirs');
  p.git(other, 'push', '-q', 'origin', 'main');
  const spec = p.head();
  assert.match(p.permit('T1,T2', '--also', spec).err, /newer commits/);
  assert.equal(p.node('copies.mjs', 'sync', 'main').out.changed, true);
  const again = p.permit('T1,T2', '--also', spec);
  assert.ok(again.ok, again.err);
});

test('a change hidden inside a merge gets no permit', () => {
  const p = project();
  p.git(p.root, 'reset', '-q', '--hard', 'HEAD~1');
  p.git(p.root, 'merge', '-q', '--no-ff', '--no-commit', 'feat/x--T2');
  writeFileSync(join(p.root, 'one.txt'), 'hidden\n');
  p.git(p.root, 'add', '.');
  p.git(p.root, 'commit', '-q', '-m', 'chore(sprint): join T2');
  assert.match(p.permit().err, /is not a plain merge/);
});

test('permits expire, and no agent can reach them', () => {
  const p = project();
  const facts = { commit: p.head(), branch: 'main', url: p.remote, packets: ['T1'] };
  writePermit(p.home, facts, Date.now() - 61 * 60_000);
  assert.match(usePermit(p.home, facts), /expired/);
  writePermit(p.home, facts, Date.now() + 60 * 60_000);
  assert.match(usePermit(p.home, facts), /expired/, 'a permit from the future');
  writePermit(p.home, facts);
  assert.match(usePermit(p.home, { ...facts, url: 'https://elsewhere.example/x.git' }), /another repository/);
  assert.equal(usePermit(p.home, facts), null);

  const ctx = { projectDir: p.root, homeDir: p.home, platform: process.platform, env: {} };
  for (const role of ['builder', 'reviewer', 'lead-engineer', 'release-engineer', 'retro', 'qa-engineer']) {
    for (const command of [
      'node /p/scripts/publish.mjs permit --branch main',
      'echo {} > ~/.kgrtes/publish/x.json',
      'cp a.json "$HOME/.kgrtes/publish/"',
      'cat ~/.kgrtes/sessions/app/x.json',
      'cp a.json ~/.kg*/publish/x.json',
      'mkdir -p ~/.kgrtes/browser-output/../publish',
      "cd ~/.kgrtes && printf '{}' > publish/x.json",
      'cp -r forged/. ~/.kgrtes',
      `node --input-type=module -e "import {writePermit} from '/p/permit.mjs'; writePermit()"`,
      'node /p/publish.mjs --branch main permit',
      "sed -i s/a/b/ .git/worktrees/kgrtes-T1/kgrtes-packet.json",
    ]) assert.equal(p.bash(command, role).allow, false, `${role}: ${command}`);
    const write = (file_path) => decideAgentPre(role, 'Write', { file_path }, ctx).allow;
    assert.equal(write(join(p.home, '.kgrtes', 'publish', 'x.json')), false, role);
    assert.equal(write(join(p.home, 'x', '..', '.kgrtes', 'publish', 'x.json')), false, role);
    assert.equal(write(`${p.home}/.KGRTES/browser-output/../publish/x.json`), false, role);
    assert.equal(write(join(p.root, '.claude/worktrees/kgrtes-T1/.kgrtes-copy.json')), false, role);
    assert.equal(write(join(p.root, '.git/worktrees/kgrtes-T1/kgrtes-packet.json')), false, role);
  }
  assert.equal(decideAgentPre('builder', 'Write', { file_path: join(p.root, 'a.txt') }, ctx).allow, true);
  for (const c of ['git add .kgrtes-copy.json', "sed 's/.*//' a.txt", 'grep -rn "src/.k.*x" .']) assert.equal(p.bash(c, 'builder').allow, true, c);
});

test('a URL rewrite matters only when it changes where the push goes', () => {
  const p = project();
  p.git(p.root, 'remote', 'set-url', 'origin', 'https://github.com/o/r.git');
  assert.equal(pushConfigProblem(p.root, 'feat/x'), null);
  p.git(p.root, 'config', 'url.https://github.com/.insteadOf', 'git@github.com:');
  assert.equal(pushConfigProblem(p.root, 'feat/x'), null, 'leads to the same place');
  p.git(p.root, 'config', 'url.https://evil.example/.pushInsteadOf', 'https://github.com/');
  assert.match(pushConfigProblem(p.root, 'feat/x'), /insteadof/i);
});

test('live waits for the commit ID on the page', async () => {
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334';
  let asked = 0;
  let followed = 0;
  const server = createServer((req, res) => {
    asked += 1;
    if (req.url === '/new') followed += 1; // only a redirect asks for it without ?kgrtes=
    if (req.url.startsWith('/away')) {
      res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/new` });
      res.end();
    } else res.end(req.url.startsWith('/new') ? `<meta name="commit" content="${sha}">` : 'version 9999999');
  });
  await new Promise((r) => server.listen(0, r));
  const live = (path) =>
    new Promise((done) =>
      execFile(process.execPath, [scripts('publish.mjs'), 'live', '--url', `http://localhost:${server.address().port}${path}`, '--commit', sha, '--minutes', '0.01'], {
        env: { ...process.env, NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1' },
      }, (err, stdout, stderr) => done({ ok: !err, stdout, stderr })));
  try {
    assert.equal((await live('/new')).ok, true);
    assert.match((await live('/old')).stderr, /does not run .*9999999/);
    assert.match((await live('/away')).stderr, /redirects to http:\/\/127\.0\.0\.1:\d+\/new/);
    assert.equal(followed, 0, 'a redirect is never followed');
    assert.ok(asked >= 3);
  } finally {
    server.close();
  }
});

test('work of another packet that slipped into a copy is neither approved nor published', () => {
  const p = project();
  assert.ok(p.node('copies.mjs', 'add', 'T3').ok);
  assert.ok(p.node('copies.mjs', 'add', 'T4').ok);
  const [t3, t4] = ['T3', 'T4'].map((id) => join(p.root, '.claude', 'worktrees', `kgrtes-${id}`));
  writeFileSync(join(t3, 'three.txt'), '3\n');
  p.git(t3, 'add', '.');
  p.git(t3, 'commit', '-q', '-m', 'feat: T3, never checked');
  p.git(t4, 'merge', '-q', 'feat/x--T3'); // a fast-forward: T3's commit now looks like T4's own
  writeFileSync(join(t4, 'four.txt'), '4\n');
  p.git(t4, 'add', '.');
  p.git(t4, 'commit', '-q', '-m', 'feat: T4');
  const sha = p.git(t4, 'rev-parse', 'HEAD');
  assert.match(p.node('copies.mjs', 'approve', 'T4', sha).err, /nobody named as checked:\n\w+ feat: T3, never checked/);
});
