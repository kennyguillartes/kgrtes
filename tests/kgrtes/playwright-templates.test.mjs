import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const template = (name) => fileURLToPath(new URL(`../../plugins/kgrtes/templates/playwright/${name}`, import.meta.url));
const config = readFileSync(template('playwright.config.ts'), 'utf8');

test('the config reuses a server only when it is this folder’s own, and uses the queue', () => {
  assert.match(config, /reuseExistingServer: appIsOurs,/);
  assert.match(config, /globalSetup: `\$\{e2eDir\}\/kgrtes-queue\.ts`/);
  assert.equal(config.match(/<[a-z][^>]*>/g).filter((s) => /[ _]/.test(s)).length, 3, 'three values to fill in');
});

// Node can run the TypeScript template itself from 22.18 on.
const [major, minor] = process.versions.node.split('.').map(Number);
const runsTs = major > 22 || (major === 22 && minor >= 18);

// Starts one queued "test run" that holds its place for `hold` ms.
function queued(temp, hold, env = {}) {
  const code = `
    const { appendFileSync } = await import('node:fs');
    const note = (what) => process.env.KG_LOG && appendFileSync(process.env.KG_LOG, what + '\\n');
    const { default: setup } = await import(${JSON.stringify(new URL('../../plugins/kgrtes/templates/playwright/kgrtes-queue.ts', import.meta.url).href)});
    const leave = await setup();
    note('start');
    const from = Date.now();
    await new Promise((r) => setTimeout(r, ${hold}));
    const to = Date.now(); // before leaving: the next run may start at once
    note('end');
    await leave();
    console.log('RAN ' + JSON.stringify([from, to]));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, KGRTES_BROWSER_SLOTS: '2', ...env },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((done) => child.on('close', () => done(JSON.parse(/RAN (.*)/.exec(out)?.[1] ?? assert.fail(out)))));
}

test('at most two test runs go at once, and all get their turn', { skip: !runsTs }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'kg-queue-'));
  // The order of lines in one file, not each run's own clock: on Windows the clocks of two
  // processes differ by some milliseconds, enough to make a fair hand-over look like overlap.
  const log = join(temp, 'order.log');
  await Promise.all([1, 2, 3, 4, 5, 6].map(() => queued(temp, 500, { KG_LOG: log })));
  const events = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(events.length, 12);
  let together = 0;
  for (const e of events) {
    together += e === 'start' ? 1 : -1;
    assert.ok(together <= 2, `${together} ran together: ${events.join(' ')}`);
  }
  assert.deepEqual(readdirSync(join(temp, 'kgrtes-browser-queue')), []);
});

test('a run that was killed does not hold its place for ever', { skip: !runsTs }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'kg-queue-'));
  const dir = join(temp, 'kgrtes-browser-queue');
  mkdirSync(dir);
  const old = new Date(Date.now() - 60_000);
  for (const name of ['ticket-000000000000001-1', 'slot-1', 'slot-2']) {
    writeFileSync(join(dir, name), '');
    utimesSync(join(dir, name), old, old);
  }
  const t0 = Date.now();
  await queued(temp, 0);
  assert.ok(Date.now() - t0 < 5000);
});

test('a run that is slow to join the line does not become a third one', { skip: !runsTs }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'kg-queue-'));
  const two = [queued(temp, 1500), queued(temp, 1500)];
  const dir = join(temp, 'kgrtes-browser-queue');
  const running = () => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith('slot-')).length : 0);
  while (running() < 2) await new Promise((r) => setTimeout(r, 20));
  // Its clock is behind, so its ticket sorts before everyone else's.
  const late = queued(temp, 0, { NODE_OPTIONS: `--import=data:text/javascript,const%20now=Date.now;Date.now=()=>now()-20000` });
  const [a, b, c] = await Promise.all([...two, late]);
  assert.ok(c[0] + 20000 >= Math.min(a[1], b[1]) - 50, 'it waited for a free place');
});
