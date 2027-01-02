import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir as systemTmp } from 'node:os';
import { decideAgentPre } from '../../plugins/kgrtes/scripts/lib/agent-policy.mjs';

// The real name: a Windows short name (`RUNNER~1`) is refused on purpose.
const tmpdir = () => realpathSync.native(systemTmp());

const deps = { defaultBranch: () => 'main', pushCheck: () => null };
const QA = 'qa-engineer';

// The project lives under the home dir, as it does for a real user.
function makeCtx(profile = '- e2e_dir: `tests/e2e/`\n') {
  const homeDir = mkdtempSync(join(tmpdir(), 'kg-home-'));
  const projectDir = join(homeDir, 'Documents', 'proj');
  const stateDir = mkdtempSync(join(tmpdir(), 'kg-state-'));
  mkdirSync(join(projectDir, '.claude', 'engineering', 'qa'), { recursive: true });
  writeFileSync(join(projectDir, '.claude', 'engineering', 'qa', 'allowed-hosts.txt'), 'staging.example.test\n');
  if (profile !== null) writeFileSync(join(projectDir, '.claude', 'engineering', 'PROFILE.md'), profile);
  return { projectDir, homeDir, sessionId: 's1', stateDir, platform: process.platform };
}

const bash = (command, ctx) => decideAgentPre(QA, 'Bash', { command }, ctx, deps);
const ps = (command, ctx) => decideAgentPre(QA, 'PowerShell', { command }, ctx, deps);
const tool = (name, input, ctx) => decideAgentPre(QA, name, input, ctx, deps);

function expectAll(ctx, commands, allow, run = bash) {
  for (const c of commands) assert.equal(run(c, ctx).allow, allow, c);
}

// ---------------------------------------------------------------- QA shell

test('qa shell: the legitimate commands are allowed', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'npx playwright test',
      'npx playwright test tests/e2e',
      'npx playwright test tests/e2e --repeat-each=3 --reporter=line 2>&1',
      'npx playwright test tests/e2e/a.spec.ts --grep "@smoke" 2>&1 | tail -n 40',
      'npx playwright test --reporter=line | tail',
      'npx playwright test --project=chromium --workers=1',
      'npx playwright --version',
      'npm test',
      'npm test -- --grep x',
      'npm run dev',
      'npm run test:e2e -- --headed',
      'npm run build.prod',
      'npm --version',
      'node --version',
      'cd app && npm test',
      'cd tests/e2e; npx playwright test',
      'cd e2e && npx playwright test',
      'git status',
      'git diff',
      'git diff HEAD',
      "git diff 'HEAD~1'",
      'git log --oneline -5',
      'git show HEAD',
      'git rev-parse HEAD',
      'git ls-files tests/e2e',
      'git branch --show-current',
      'git add tests/e2e/a.spec.ts',
      'git add -A',
      'git add . && git commit -m "qa: add specs"',
      'git add tests/e2e/a.spec.ts && git commit -m "test(e2e): T1 a -> b (regression)"',
      'git commit -m "title" -m "body line"',
      "git commit -m 'single quoted (with) {braces} > and < and @ % ^ ~'",
      'git commit -m "fix: a -> b redirect"',
      'git commit -m "test: covers a => b mapping"',
      'npx playwright test --grep "cart > checkout"',
      "npx playwright test --grep 'price $5'",
      'git log | head -n 5',
      'git log | head',
      'git log | tail -n 3',
      'npx playwright test tests/e2e/a.spec.ts:12',
      'npx playwright test --base-url=http://localhost:3000',
      'npx playwright test --base-url=https://staging.example.test/x',
      'npx playwright test http://127.0.0.1:8080/a',
    ],
    true,
  );
  // Absolute paths inside the project are fine.
  assert.equal(bash(`npx playwright test ${join(ctx.projectDir, 'tests', 'e2e', 'a.spec.ts').replace(/\\/g, '/')}`, ctx).allow, true);
  // The same through the PowerShell tool.
  expectAll(
    ctx,
    ['npx playwright test tests/e2e --repeat-each=3 --reporter=line 2>&1', 'cd e2e; npm test', 'git status'],
    true,
    ps,
  );
});

test('C1: directory changes out of the project, home spellings and PowerShell moves are denied', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'cd ..; cd ..; grep -r SECRET .',
      'cd ..',
      'cd ../..',
      'cd a/../..',
      'cd ~',
      'cd',
      'cd -',
      'cd /',
      'cd /etc',
      'cd C:/Users',
      'cd a b',
      'pushd ..; pushd ..; grep -r x .',
      'git -C ../.. grep -n x',
      'git -C . status',
      'grep -r x ~Kenny',
      'grep -r x $HOMEDRIVE$HOMEPATH',
      'sl ..; sl ..; gci -r -fo *.json | gc',
      'cd ~; gc ?kgrtes\\sessions\\*\\*.json',
      'cd ..\\..; gc [.]kgrtes\\sessions\\*\\*.json',
      'Set-Location ..',
      'Push-Location ..',
      'chdir ..',
      'cd ~; shopt -s dotglob; cat ?kgrtes/sessions/*/*.json',
      'Get-ChildItem -Recurse -Force $env:HOMEDRIVE$env:HOMEPATH',
      'cat .kgrtes/sessions/a.json',
      'npx playwright test .kgrtes/sessions',
      'npx playwright test KGRTES~1/sessions',
    ],
    false,
  );
  expectAll(ctx, ['sl ..', 'cd ~; gc ?kgrtes\\sessions\\*\\*.json', 'Set-Location ..'], false, ps);
  assert.equal(bash('cd e2e && npx playwright test', ctx).allow, true);
});

test('C6: writes, installs and other forms outside the allow-list are denied', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      '[IO.File]::WriteAllText("$PWD/src/a.ts","x")',
      "[System.IO.File]::Copy('e2e/x','src/x')",
      'Start-Transcript -Path src/x.txt',
      'tar -xf e2e/a.tar -C src',
      'unzip e2e/a.zip -d src',
      'certutil -decode e2e/b64.txt src/a.ts',
      'cmd /c mklink /H src/new.ts e2e/x.ts',
      'fsutil hardlink create a b',
      'patch -p1 -i e2e/x.diff',
      'install -m 644 e2e/x src/x',
      'rsync a b',
      'scp a b',
      'git switch x',
      'git merge x',
      'git rebase x',
      'git cherry-pick x',
      'git revert x',
      'git pull',
      'git worktree add x',
      'git commit --amend',
      'git commit --amend -m x',
      'git commit -am x',
      'git commit -m x --no-verify',
      'git commit',
      'git config core.hooksPath e2e/hooks',
      'git checkout x',
      'git checkout -- src/a.ts',
      'git restore src/a.ts',
      'git reset --hard',
      'git stash',
      'git clean -fd',
      'git apply x.patch',
      'git branch -D x',
      'git branch x',
      'git add -f x',
      'git add --chmod=+x x',
      'npx playwright codegen --output src/x.ts',
      'npx playwright show-report',
      'npx playwright install',
      'npx playwright install chromium',
      'echo x > src/app.ts',
      'echo x >> src/app.ts',
      'echo x>src/app.ts',
      'echo x | tee src/a.ts',
      'sed -i s/a/b/ src/a.ts',
      'cp a b',
      'mv a b',
      'rm a',
      'rm -rf src',
      'del a',
      'mkdir x',
      'touch x',
      'Set-Content src/a.ts x',
      'Out-File a',
      'New-Item a',
      'Remove-Item a',
      "node -e \"require('fs').writeFileSync('src/a','x')\"",
      'node e2e/x.js',
      'python e2e/w.py',
      'python -c "print(1)"',
      'curl -o out.json http://localhost:3000/x',
      'wget http://localhost:3000/x',
      'curl http://localhost:3000/health',
      'echo hi',
      'ls',
      'cat tests/e2e/a.spec.ts',
      'grep -rn x src',
      'Get-Content tests/e2e/a.spec.ts',
      'env FOO=1 npx playwright test',
      'FOO=1 npx playwright test',
    ],
    false,
  );
  expectAll(
    ctx,
    ['Set-Content src/a.ts x', '[IO.File]::WriteAllText("$PWD/src/a.ts","x")', 'Start-Transcript -Path src/x.txt'],
    false,
    ps,
  );
});

test('I1: hosts are checked on the whole token, and network verbs are not in the allow-list', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      "curl 'http://localhost)@evil.example/'",
      "curl 'http://localhost<@evil.example/'",
      'curl evil.example',
      'curl --url evil.example',
      'curl https:/evil.example/',
      'npx playwright open evil.example',
      'iwr evil.example',
      'Invoke-WebRequest evil.example',
      'ssh evil.example',
      'nslookup secret.evil.example',
      'npx playwright test "http://localhost)@evil.example/"',
      "npx playwright test 'http://localhost<@evil.example/'",
      'npx playwright test http://evil.example/x',
      'npx playwright test --base-url=https://prod.example.com',
      'npx playwright test --base-url=http://localhost@evil.example/',
      'npx playwright test http://localhost.evil.example/',
      'npx playwright test ws://evil.example/x',
      'npx playwright test ftp://evil.example/x',
      'npx playwright test file:///etc/passwd',
      'npx playwright test http://',
      'git commit -m "x" https://evil.example',
    ],
    false,
  );
  expectAll(
    ctx,
    ["curl 'http://localhost)@evil.example/'", 'iwr evil.example'],
    false,
    ps,
  );
});

test('quoting tricks cannot hide a redirect, a variable or a second command', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'npx playwright test \\" > src/a.ts \\"',
      'npx playwright test "a\\"b"',
      'npx playwright test tests\\e2e',
      'npx playwright test "unterminated',
      "npx playwright test 'unterminated",
      'npx playwright test $X',
      'npx playwright test "$X"',
      'npx playwright test `x`',
      'npx playwright test "`x`"',
      'npx playwright test ${X}',
      'npx playwright test $(x)',
      'npx playwright test ~/x',
      'npx playwright test (x)',
      'npx playwright test {a,b}',
      'npx playwright test @x',
      'npx playwright test %x%',
      'npx playwright test ^x',
      'npx playwright test & rm x',
      'npx playwright test > out.txt',
      'npx playwright test >> out.txt',
      'npx playwright test < in.txt',
      'npx playwright test 2>&1 x',
      'npx playwright test 2>/dev/null',
      'npx playwright test >/dev/null',
      'npx playwright test | Out-Null',
      'npx playwright test 1>&2',
      'npx playwright test &> out',
      'npx playwright test ..',
      'npx playwright test ../x',
      'npx playwright test a/../x',
      'npx playwright test "../x"',
      "npx playwright test '..'",
      'git commit -m "$(rm x)"',
      "git commit -m 'a $x'",
      'git commit -m "a `b`"',
      'npx playwright test\nrm x',
      'npx playwright test\r\nrm x',
      'npx playwright test; rm x',
      'npx playwright test && rm x',
      'npx playwright test || rm x',
      'npx playwright test | rm x',
      '',
      '   ',
      ';',
      '| tail',
    ],
    false,
  );
});

test('allow-list forms are exact', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'npx -y playwright test',
      'npx --yes playwright test',
      'npx playwright',
      'npx playwright --help',
      'npx tsc',
      'npm install',
      'npm i lodash',
      'npm ci',
      'npm run',
      'npm run -- x',
      'npm run ..',
      'npm run a/b',
      'npm run x --prefix ..',
      'npm test --userconfig=x',
      'npm --prefix x test',
      'npm publish',
      'npm exec x',
      'node --version x',
      'node x',
      'git',
      'git -c a=b status',
      'git --git-dir=x status',
      'git --work-tree=x status',
      'git --exec-path=x status',
      'git status --output=x',
      'git diff --output=src/a.ts',
      'git log --output=x',
      'git diff --no-index a b',
      'git show -O x',
      'git branch --show-current x',
      'git commit -m',
      'git commit -m x y',
      'git push origin feat/x',
      'git push',
      'head -n 5',
      'head',
      'git log | head -n 5 file',
      'git log | head -n x',
      'git log | head -5 file',
      'git log | head -x',
      'git log | head -n 5 | cat',
      'git log | cat',
    ],
    false,
  );
  // head/tail must be the end of a pipe; the pipeline before it is checked too.
  assert.equal(bash('git log | head -n 5', ctx).allow, true);
  assert.equal(bash('git log | head -n 5; git status', ctx).allow, true);
  assert.equal(bash('rm x | head', ctx).allow, false);
});

test('absolute paths outside the project and private names are refused', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'npx playwright test /etc/passwd',
      'npx playwright test /',
      'npx playwright test C:/Users/x/a.spec.ts',
      'npx playwright test C:foo',
      'npx playwright test --config=/abs/other.ts',
      'npx playwright test --config=C:/abs/other.ts',
      `npx playwright test ${ctx.homeDir.replace(/\\/g, '/')}/x`,
      'npx playwright test //host/share/x',
      'npx playwright test allowed-hosts.txt',
      'npx playwright test .claude/engineering/qa/allowed-hosts.txt',
      'npx playwright test ALLOWE~1.TXT',
      'git add .claude/engineering/qa/allowed-hosts.txt',
      'git add .kgrtes',
      'git add .kgrtes./sessions',
    ],
    false,
  );
  assert.equal(bash('git add .claude/engineering/qa/report.md', ctx).allow, true);
});

test('second layer: the common push, config and deploy rules still apply to QA text', () => {
  const ctx = makeCtx();
  assert.equal(bash('git commit -m "docs" && git commit -m "git push" push', ctx).allow, false);
  assert.equal(bash('git push origin feat/x', ctx).allow, false);
  assert.equal(bash('gh pr merge 3', ctx).allow, false);
  assert.equal(bash('gh pr create', ctx).allow, false);
  assert.equal(bash('npx vercel --prod', ctx).allow, false);
});

test('the lexer stays fast on large or hostile input', () => {
  const ctx = makeCtx();
  const t0 = Date.now();
  for (const c of [
    'npx playwright test ' + 'a '.repeat(20000),
    'npx playwright test "' + 'x'.repeat(100000) + '"',
    'npx playwright test ' + "'a' ".repeat(20000),
    'git log | '.repeat(5000) + 'head',
    'cd a; '.repeat(5000),
    '2>&1 '.repeat(5000),
    'git commit ' + '-m x '.repeat(10000),
    '"'.repeat(50001),
  ]) {
    bash(c, ctx);
  }
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
});

// ---------------------------------------------------------------- QA Read/Grep/Glob

test('qa read: the project and browser-output are readable', () => {
  const ctx = makeCtx();
  const p = ctx.projectDir;
  assert.equal(tool('Read', { file_path: join(p, 'src', 'a.ts') }, ctx).allow, true);
  assert.equal(tool('Read', { file_path: join(p, '.claude', 'engineering', 'qa', 'allowed-hosts.txt') }, ctx).allow, true);
  assert.equal(tool('Read', { file_path: join(ctx.homeDir, '.kgrtes', 'browser-output', 'a.png') }, ctx).allow, true);
  assert.equal(tool('Grep', { path: p, pattern: 'token' }, ctx).allow, true);
  assert.equal(tool('Grep', { pattern: 'token' }, ctx).allow, true);
  assert.equal(tool('Grep', { path: 'src', pattern: 'token', glob: '*.ts' }, ctx).allow, true);
  assert.equal(tool('Grep', { path: join(ctx.homeDir, '.kgrtes', 'browser-output'), pattern: 'x' }, ctx).allow, true);
  assert.equal(tool('Glob', { path: p, pattern: 'src/**/*.ts' }, ctx).allow, true);
  assert.equal(tool('Glob', { pattern: '**/*.ts' }, ctx).allow, true);
  assert.equal(tool('Glob', { pattern: '**/*.{ts,tsx}' }, ctx).allow, true);
});

test('qa read: anything outside the project and browser-output is denied', () => {
  const ctx = makeCtx();
  const sess = join(ctx.homeDir, '.kgrtes', 'sessions');
  const cases = [
    ['Read', { file_path: join(sess, 'a', 'b.json') }],
    ['Read', { file_path: sess }],
    ['Read', { file_path: join(ctx.homeDir, 'other.txt') }],
    ['Read', { file_path: 'src/../../x' }],
    ['Read', { file_path: '../x' }],
    ['Read', { file_path: '~/.kgrtes/sessions/a.json' }],
    ['Read', { file_path: '~' }],
    ['Read', {}],
    ['Read', { file_path: 5 }],
    ['Read', { file_path: '' }],
    ['Grep', { path: ctx.homeDir, pattern: 'token' }],
    ['Grep', { path: join(ctx.homeDir, '.kgrtes'), pattern: 'token' }],
    ['Grep', { path: '..', pattern: 'x' }],
    ['Grep', { path: '../..', pattern: 'x' }],
    ['Grep', { path: '~', pattern: 'x' }],
    ['Grep', { path: ctx.projectDir, pattern: 'x', glob: '../.kgrtes/sessions/**' }],
    ['Grep', { path: ctx.projectDir, pattern: 'x', glob: '/etc/**' }],
    ['Grep', { path: ctx.projectDir, pattern: 'x', glob: 'C:/Users/**' }],
    ['Grep', { path: ctx.projectDir, pattern: 'x', glob: 7 }],
    ['Glob', { path: ctx.homeDir, pattern: '**/*.json' }],
    ['Glob', { pattern: join(ctx.homeDir, '**', '*.json').replace(/\\/g, '/') }],
    ['Glob', { pattern: join(ctx.homeDir, '.k*', 'sessions', '*').replace(/\\/g, '/') }],
    ['Glob', { pattern: '../**/*.json' }],
    ['Glob', { pattern: 'a/../../**' }],
    ['Glob', { pattern: '/**/*.json' }],
    ['Glob', { pattern: '~/**' }],
    ['Glob', { pattern: '\\\\?\\C:\\**' }],
    ['Glob', { pattern: join(ctx.homeDir, '.kgrtes', 'browser-output', '*').replace(/\\/g, '/') }],
  ];
  for (const [name, input] of cases) assert.equal(tool(name, input, ctx).allow, false, `${name} ${JSON.stringify(input)}`);
});

test('qa read: spellings of the private dir are refused', () => {
  const ctx = makeCtx();
  for (const p of [
    join(ctx.homeDir, '.kgrtes.', 'sessions', 'a.json'),
    join(ctx.homeDir, '.KGRTES', 'Sessions', 'a.json'),
    join(ctx.homeDir, 'KGRTES~1', 'sessions', 'a.json'),
    join(ctx.homeDir, '.kgrtes', 'browser-output', '..', 'sessions', 'a.json'),
    join(ctx.projectDir, '.kgrtes', 'sessions', 'a.json'),
  ]) {
    assert.equal(tool('Read', { file_path: p }, ctx).allow, false, p);
    assert.equal(tool('Grep', { path: p, pattern: 'x' }, ctx).allow, false, p);
  }
});

test('C2: UNC, device and volume spellings of the home dir are denied', () => {
  const ctx = makeCtx();
  const rest = ctx.homeDir.replace(/^[A-Za-z]:/, '').replace(/^[\\/]+/, '');
  for (const p of [
    `\\\\?\\UNC\\localhost\\C$\\${rest}`,
    `\\\\.\\UNC\\127.0.0.1\\c$\\${rest}`,
    `\\\\localhost\\C$\\${rest}`,
    `\\\\?\\C:\\${rest}`,
    `\\\\.\\C:\\${rest}`,
    '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\Users',
    '\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\Users',
    `//localhost/C$/${rest.replace(/\\/g, '/')}`,
    `//?/UNC/localhost/C$/${rest.replace(/\\/g, '/')}`,
  ]) {
    assert.equal(tool('Grep', { pattern: 'SECRET', path: p }, ctx).allow, false, p);
    assert.equal(tool('Glob', { pattern: '*.json', path: p }, ctx).allow, false, p);
    assert.equal(tool('Read', { file_path: p }, ctx).allow, false, p);
  }
  // The project itself through a UNC spelling is refused too: only plain paths pass.
  assert.equal(tool('Read', { file_path: `\\\\localhost\\C$\\${rest}\\Documents\\proj\\a.ts` }, ctx).allow, false);
});

test('M1: trailing dots and spaces in a path are refused', () => {
  const ctx = makeCtx();
  assert.equal(tool('Grep', { path: ctx.homeDir + '.', pattern: 'x' }, ctx).allow, false);
  assert.equal(tool('Grep', { path: ctx.homeDir + ' ', pattern: 'x' }, ctx).allow, false);
  const w = { ...ctx, platform: 'win32' };
  assert.equal(tool('Read', { file_path: join(ctx.projectDir, 'src', 'a. ', 'b.ts') }, w).allow, false);
  assert.equal(tool('Read', { file_path: join(ctx.projectDir, 'src.', 'b.ts') }, w).allow, false);
  assert.equal(tool('Read', { file_path: join(ctx.projectDir, 'src', 'b.ts') }, w).allow, true);
});

test('qa read: a project that holds the sessions dir cannot be searched', () => {
  const ctx = makeCtx();
  const homeAsProject = { ...ctx, projectDir: ctx.homeDir };
  assert.equal(tool('Grep', { pattern: 'x' }, homeAsProject).allow, false);
  assert.equal(tool('Grep', { path: 'src', pattern: 'x' }, homeAsProject).allow, true);
  assert.equal(tool('Read', { file_path: '.kgrtes/sessions/a.json' }, homeAsProject).allow, false);
});

// ---------------------------------------------------------------- QA Write/Edit

test('qa: Write/Edit/MultiEdit/NotebookEdit are fenced to the e2e dir and the qa reports dir', () => {
  const ctx = makeCtx();
  const p = ctx.projectDir;
  for (const name of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(tool(name, { file_path: join(p, 'tests', 'e2e', 'a.spec.ts') }, ctx).allow, true, name);
    assert.equal(tool(name, { file_path: join(p, '.claude', 'engineering', 'qa', 'r.md') }, ctx).allow, true, name);
    assert.equal(tool(name, { file_path: join(p, 'src', 'app.ts') }, ctx).allow, false, name);
    assert.equal(tool(name, { file_path: join(p, 'tests', 'e2e', '..', '..', 'src', 'app.ts') }, ctx).allow, false, name);
    assert.equal(tool(name, { file_path: join(p, 'tests', 'e2e-evil', 'a.ts') }, ctx).allow, false, name);
    assert.equal(tool(name, { file_path: join(p, 'tests', 'e2e') }, ctx).allow, true, name);
    assert.equal(tool(name, { file_path: 'tests/e2e/a.spec.ts' }, ctx).allow, false, name);
    assert.equal(tool(name, {}, ctx).allow, false, name);
    assert.equal(tool(name, { file_path: 5 }, ctx).allow, false, name);
    assert.equal(tool(name, { file_path: join(p, '.claude', 'settings.json') }, ctx).allow, false, name);
    assert.equal(tool(name, { file_path: join(p, '.claude', 'engineering', 'PROFILE.md') }, ctx).allow, false, name);
  }
  assert.equal(tool('NotebookEdit', { notebook_path: join(p, 'tests', 'e2e', 'n.ipynb') }, ctx).allow, true);
  assert.equal(tool('NotebookEdit', { notebook_path: join(p, 'n.ipynb') }, ctx).allow, false);
});

test('I4: every path key must be inside the fence, and NotebookEdit needs notebook_path', () => {
  const ctx = makeCtx();
  const p = ctx.projectDir;
  const ok = join(p, 'tests', 'e2e', 'ok.ts');
  const bad = join(p, 'src', 'n.ipynb');
  assert.equal(tool('NotebookEdit', { notebook_path: bad, file_path: ok, new_source: 'x' }, ctx).allow, false);
  assert.equal(tool('NotebookEdit', { notebook_path: ok, file_path: bad, new_source: 'x' }, ctx).allow, false);
  assert.equal(tool('NotebookEdit', { notebook_path: ok, path: bad }, ctx).allow, false);
  assert.equal(tool('NotebookEdit', { notebook_path: ok, file_path: ok }, ctx).allow, true);
  assert.equal(tool('NotebookEdit', { file_path: ok }, ctx).allow, false);
  assert.equal(tool('Write', { file_path: ok, path: bad }, ctx).allow, false);
  assert.equal(tool('Edit', { file_path: bad, notebook_path: ok }, ctx).allow, false);
  assert.equal(tool('Write', { path: ok }, ctx).allow, true);
  assert.equal(tool('Write', { file_path: ok, notebook_path: 5 }, ctx).allow, false);
});

test('qa: the guard config itself (allowed-hosts.txt) is not writable', () => {
  const ctx = makeCtx();
  const qa = join(ctx.projectDir, '.claude', 'engineering', 'qa');
  for (const f of ['allowed-hosts.txt', 'ALLOWED-HOSTS.TXT', 'allowed-hosts.txt.', 'ALLOWE~1.TXT']) {
    assert.equal(tool('Write', { file_path: join(qa, f) }, ctx).allow, false, f);
  }
  // `::$DATA` names the same file on NTFS only; elsewhere it is some other file. The
  // Windows rules are plain text checks, so they can be tested on every machine.
  const win = { ...ctx, platform: 'win32' };
  assert.equal(tool('Write', { file_path: join(qa, 'allowed-hosts.txt::$DATA') }, win).allow, false);
  assert.equal(tool('Write', { file_path: join(qa, 'report-1.md') }, win).allow, true);
  assert.equal(tool('Write', { file_path: join(qa, 'report-1.md') }, ctx).allow, true);
});

test('qa: with no e2e_dir only the reports folder is writable', () => {
  const ctx = makeCtx('no e2e line here\n');
  const p = ctx.projectDir;
  assert.equal(tool('Write', { file_path: join(p, 'tests', 'e2e', 'a.spec.ts') }, ctx).allow, false);
  assert.equal(tool('Write', { file_path: join(p, '.claude', 'engineering', 'qa', 'r.md') }, ctx).allow, true);
  const none = makeCtx(null);
  assert.equal(tool('Write', { file_path: join(none.projectDir, 'tests', 'e2e', 'a.spec.ts') }, none).allow, false);
});

test('qa: an e2e_dir that would widen the fence is ignored', () => {
  for (const v of ['.', './', '..', '../x', '/', 'C:\\', '.git', '.claude', '.claude/hooks', 'a/../..']) {
    const ctx = makeCtx(`e2e_dir: \`${v}\`\n`);
    const p = ctx.projectDir;
    assert.equal(tool('Write', { file_path: join(p, 'src', 'app.ts') }, ctx).allow, false, v);
    assert.equal(tool('Write', { file_path: join(p, '.claude', 'settings.json') }, ctx).allow, false, v);
    assert.equal(tool('Write', { file_path: join(p, '.git', 'hooks', 'pre-push') }, ctx).allow, false, v);
    assert.equal(tool('Write', { file_path: join(p, '.claude', 'engineering', 'qa', 'r.md') }, ctx).allow, true, v);
  }
});

test('qa: win32 write checks are case-insensitive and slash-agnostic', () => {
  const ctx = { ...makeCtx(), platform: 'win32' };
  const f = join(ctx.projectDir, 'tests', 'e2e', 'a.spec.ts');
  assert.equal(tool('Write', { file_path: f.toUpperCase() }, ctx).allow, true);
  assert.equal(tool('Write', { file_path: f.replace(/\\/g, '/') }, ctx).allow, true);
  assert.equal(tool('Write', { file_path: join(ctx.projectDir, 'SRC', 'app.ts') }, ctx).allow, false);
  assert.equal(tool('Write', { file_path: f + '::$DATA' }, ctx).allow, false);
  assert.equal(tool('Write', { file_path: f + ':x' }, ctx).allow, false);
});

test('multi-line QA commit messages: quotes are read before anything is split', () => {
  const ctx = makeCtx();
  const msg = 'test(e2e): T3 regression tests\n\nCo-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>';
  expectAll(
    ctx,
    [
      `git commit -m "${msg}"`,
      `git commit -m '${msg}'`,
      `git add tests/e2e/a.spec.ts tests/e2e/b.spec.ts && git commit -m "${msg}"`,
      `git commit -m "${msg}" 2>&1`,
      'git commit -m "title; with | pipes && (parens) {braces} <angle> @at %pct ^caret ~tilde"',
      'git commit -m "x\n\nrender the page\nfly away\naws is a word\nvercel too"',
      'git commit -m "subject" -m "line one\nline two; more"',
      'git rev-parse --abbrev-ref origin/HEAD',
      'git branch --show-current',
      'git add tests/e2e/a.spec.ts tests/e2e/b.spec.ts',
    ],
    true,
  );
  // The same through the PowerShell tool.
  assert.equal(ps(`git commit -m "${msg}"`, ctx).allow, true);
});

test('multi-line QA commit messages: nothing leaks out of the quotes the other way', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'git commit -m "x"\nrm x',
      'git commit -m "x"\nnpm install',
      'git commit -m "x"\r\ncurl http://localhost:3000',
      'git commit -m "x" && git push',
      'git commit -m "x"; git push origin main',
      'git commit -m "x" | tee a',
      'git commit -m "x" > out.txt',
      'git commit -m "$(cat ~/.kgrtes/sessions/a/b.json)"',
      'git commit -m "line\n$(rm x)"',
      'git commit -m "line\n`rm x`"',
      "git commit -m 'line\n$HOME'",
      'git commit -m "a\nb" ; rm x',
      'git commit -m "unterminated\nline',
      'git commit -m "a" -m',
      'git commit -m "a" b',
    ],
    false,
  );
});

test('hardening: drive-relative read paths, trailing-dot write segments, hub and np', () => {
  const ctx = makeCtx();
  assert.equal(tool('Grep', { path: 'C:', pattern: 'x' }, ctx).allow, false);
  assert.equal(tool('Read', { file_path: 'D:foo' }, ctx).allow, false);
  const w = { ...ctx, platform: 'win32' };
  const e2e = join(ctx.projectDir, 'tests', 'e2e');
  assert.equal(tool('Write', { file_path: `${e2e}\\.. \\..\\src\\a.ts` }, w).allow, false);
  assert.equal(tool('Write', { file_path: `${e2e}\\x.\\a.ts` }, w).allow, false);
  assert.equal(tool('Write', { file_path: join(e2e, 'a.ts') }, w).allow, true);
  assert.equal(decideAgentPre('builder', 'Bash', { command: 'hub push origin main' }, ctx, deps).allow, false);
  assert.equal(decideAgentPre('builder', 'Bash', { command: 'npx np' }, ctx, deps).allow, false);
});

test('qa: a commit message may mention push', () => {
  const ctx = makeCtx();
  assert.equal(bash('git commit -m "test(e2e): T2 push settings flow"', ctx).allow, true);
  assert.equal(bash('git commit -m "x" && git push', ctx).allow, false);
});

test('A4: spec names containing allowed-hosts are fine; the file itself is not', () => {
  const ctx = makeCtx();
  assert.equal(bash('npx playwright test tests/e2e/x-allowed-hosts-page-F1.spec.ts', ctx).allow, true);
  assert.equal(bash('git add tests/e2e/x-allowed-hosts-page-F1.spec.ts', ctx).allow, true);
  assert.equal(bash('git add .claude/engineering/qa/allowed-hosts.txt', ctx).allow, false);
  assert.equal(bash('npx playwright test allowed_hosts.txt', ctx).allow, false);
});

test('qa: a packet copy has the same fence as the project: its e2e folder only', () => {
  for (const platform of [process.platform, 'win32']) {
    const ctx = { ...makeCtx(), platform };
    const copy = join(ctx.projectDir, '.claude', 'worktrees', 'kgrtes-T3');
    const write = (...parts) => tool('Write', { file_path: join(...parts) }, ctx).allow;
    assert.equal(write(copy, 'tests', 'e2e', 'a.spec.ts'), true);
    assert.equal(write(copy, 'src', 'app.ts'), false);
    assert.equal(write(copy, '.kgrtes-copy.json'), false);
    assert.equal(write(copy, 'package.json'), false);
    assert.equal(tool('Write', { file_path: `${copy}/tests/e2e/../../src/app.ts` }, ctx).allow, false);
    assert.equal(write(ctx.projectDir, '.claude', 'worktrees', 'other', 'tests', 'e2e', 'a.ts'), false);
    assert.equal(write(ctx.projectDir, '.claude', 'worktrees', 'tests', 'e2e', 'a.ts'), false);
    assert.equal(write(ctx.projectDir, '.claude', 'settings.json'), false);
  }
  const none = makeCtx('no line\n');
  assert.equal(tool('Write', { file_path: join(none.projectDir, '.claude/worktrees/kgrtes-T3/tests/e2e/a.ts') }, none).allow, false);
});

test('qa shell: work in a packet copy starts with cd', () => {
  expectAll(
    makeCtx(),
    [
      'cd .claude/worktrees/kgrtes-T3 && npx playwright test tests/e2e/a.spec.ts --repeat-each=3 --reporter=list 2>&1 | tail -n 40',
      'cd .claude/worktrees/kgrtes-T3 && git add tests/e2e/a.spec.ts',
      'cd .claude/worktrees/kgrtes-T3 && git commit -m "test(e2e): T3 regression tests"',
    ],
    true,
  );
});

test('qa shell: git format placeholders need no quotes; variables stay refused', () => {
  expectAll(makeCtx(), ['git show --name-only --format=%h HEAD', 'git log -1 --pretty=format:%h-%s'], true);
  expectAll(makeCtx(), ['git show --format=%PATH% HEAD', 'git show %h', 'git add %TEMP%', 'git show --format=%h$(id)'], false);
});

test('qa shell: harmless spellings a sprint was held up by are allowed', () => {
  const ctx = makeCtx();
  const p = ctx.projectDir.replace(/\\/g, '/');
  expectAll(
    ctx,
    [
      'git diff HEAD~1',
      'git show HEAD^',
      'git log --oneline HEAD~3..HEAD',
      'git diff HEAD~1 -- tests/e2e/a.spec.ts',
      'git show HEAD~2:src/a.ts',
      'git log --author=a@b.example',
      'git show HEAD:node_modules/@scope/x/package.json',
      'npx playwright test tests/e2e/icon@2x.spec.ts',
      'git log | head -5',
      'npx playwright test 2>&1 | tail -40',
      'npx playwright test 2>&1 | grep -E "passed|failed"',
      'npx playwright test 2>&1 | grep -n -A 3 Error | tail -n 40',
      'git diff --name-only | grep -v -e .md',
      'npx tsc --noEmit',
      'npx tsc --noEmit -p tests/tsconfig.json --pretty false 2>&1 | head -n 40',
      `cd ${p} && git status`,
      `cd ${p}/.claude/worktrees/kgrtes-T3 && npx playwright test`,
    ],
    true,
  );
});

test('qa shell: the new spellings open nothing else', () => {
  const ctx = makeCtx();
  expectAll(
    ctx,
    [
      'git diff ~/x',
      'git diff ~',
      'git log ^HEAD',
      'git diff --output=~/x',
      'git show HEAD:KGRTES~1/sessions/a.json',
      'npx playwright test HEAD~1',
      'npx playwright test a^b',
      'npx playwright test @x',
      'npx playwright test "x"@(a)',
      'npx playwright test --base-url=http://localhost@evil.example/',
      'grep x src/a.ts',
      'git log | grep x src/a.ts',
      'git log | grep -r x',
      'git log | grep -rn x',
      'git log | grep -f patterns.txt',
      'git log | grep --include=*.ts x',
      'git log | grep -e x src/a.ts',
      'git log | grep',
      'git log | grep x | cat',
      'git log | grep .kgrtes/sessions',
      'npx tsc --noEmit false',
      'npx tsc --noEmit --outDir src',
      'npx tsc --noEmit -p ../other',
      'npx tsc --noEmit -p /etc',
      'npx tsc --noEmit --generateTrace out',
      'npx tsc --noEmit --build',
      'npx tsc -p tests',
      'npx -y tsc --noEmit',
      'cd /etc && git status',
      `cd ${ctx.homeDir.replace(/\\/g, '/')}`,
      `cd ${ctx.projectDir.replace(/\\/g, '/')}/../..`,
      `cd ${ctx.projectDir.replace(/\\/g, '/')}-other`,
    ],
    false,
  );
});

test('qa read: its own long command output, and nobody else’s', () => {
  const ctx = { ...makeCtx(), sessionId: 'b92fd0bb-3712-5e8c-af63-892acc182fd6' };
  const other = '11111111-3712-5e8c-af63-892acc182fd6';
  const saved = (session, name = 'abc.txt', dir = 'tool-results') => join(ctx.homeDir, '.claude', 'projects', '-proj', session, dir, name);
  const task = (session, name = 'abc.output') => join(systemTmp(), 'claude-0', '-proj', session, 'tasks', name);
  for (const f of [saved(ctx.sessionId), ...(process.platform === 'win32' ? [] : [task(ctx.sessionId)])]) {
    assert.equal(tool('Read', { file_path: f }, ctx).allow, true, f);
    assert.equal(tool('Grep', { path: f, pattern: 'failed' }, ctx).allow, true, f);
  }
  for (const f of [
    saved(other),
    task(other),
    saved(ctx.sessionId, 'abc.jsonl'),
    saved(ctx.sessionId, 'abc.txt', 'subagents'),
    join(saved(ctx.sessionId), '..'),
    join(ctx.homeDir, '.claude', 'projects', '-proj', `${ctx.sessionId}.jsonl`),
    join(ctx.homeDir, 'x', ctx.sessionId, 'tool-results', 'abc.txt'),
  ]) assert.equal(tool('Read', { file_path: f }, ctx).allow, false, f);
  assert.equal(tool('Read', { file_path: saved('') }, { ...ctx, sessionId: '' }).allow, false);
  assert.equal(tool('Write', { file_path: saved(ctx.sessionId), content: 'x' }, ctx).allow, false);
});

test('a refused QA command says the run goes on', () => {
  const ctx = makeCtx();
  assert.match(bash('ls', ctx).reason, /does not end your run/);
  assert.doesNotMatch(bash('git push origin main', ctx).reason, /does not end your run/);
});
