import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  BROWSER_PREFIX,
  decideBrowserPre,
  decideBrowserPost,
  extractPageUrl,
} from '../../plugins/kgrtes/scripts/lib/browser-policy.mjs';
import { getOffList, setOffList } from '../../plugins/kgrtes/scripts/lib/state.mjs';

function makeCtx(sessionId = 's1') {
  const projectDir = mkdtempSync(join(tmpdir(), 'kg-proj-'));
  const homeDir = mkdtempSync(join(tmpdir(), 'kg-home-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'kg-state-'));
  const qa = join(projectDir, '.claude', 'engineering', 'qa');
  mkdirSync(qa, { recursive: true });
  writeFileSync(join(qa, 'allowed-hosts.txt'), 'staging.example.test\n');
  return { projectDir, homeDir, sessionId, stateDir, platform: process.platform };
}

const pre = (t, input, ctx) => decideBrowserPre(BROWSER_PREFIX + t, input, ctx);
const post = (t, resp, ctx) => decideBrowserPost(BROWSER_PREFIX + t, resp, ctx);
const pageText = (url) => [{ type: 'text', text: `### Page\n- Page URL: ${url}\n- Page Title: x\n` }];

test('BROWSER_PREFIX is the plugin browser namespace', () => {
  assert.equal(BROWSER_PREFIX, 'mcp__plugin_kgrtes_browser__');
});

test('navigation: loopback and allowed hosts pass, others are denied', () => {
  const ctx = makeCtx();
  assert.equal(pre('browser_navigate', { url: 'http://localhost:3000' }, ctx).allow, true);
  assert.equal(pre('browser_navigate', { url: 'https://staging.example.test/x' }, ctx).allow, true);
  const d = pre('browser_navigate', { url: 'https://prod.example.com' }, ctx);
  assert.equal(d.allow, false);
  assert.ok(d.reason.length > 0);
  assert.equal(pre('browser_navigate', {}, ctx).allow, false);
  assert.equal(pre('browser_navigate', { url: ['http://localhost'] }, ctx).allow, false);
  assert.equal(pre('browser_navigate', { url: 'file:///etc/passwd' }, ctx).allow, false);
});

test('browser_tabs: new with url is host-checked, list is allowed', () => {
  const ctx = makeCtx();
  assert.equal(pre('browser_tabs', { action: 'new', url: 'https://prod.example.com' }, ctx).allow, false);
  assert.equal(pre('browser_tabs', { action: 'new', url: 'http://localhost:3000' }, ctx).allow, true);
  assert.equal(pre('browser_tabs', { action: 'new' }, ctx).allow, true);
  assert.equal(pre('browser_tabs', { action: 'list' }, ctx).allow, true);
});

test('any other browser tool carrying a url is host-checked too', () => {
  const ctx = makeCtx();
  assert.equal(pre('browser_something_new', { url: 'https://prod.example.com' }, ctx).allow, false);
  assert.equal(pre('browser_something_new', { url: 'http://localhost' }, ctx).allow, true);
});

test('always-refused tools', () => {
  const ctx = makeCtx();
  for (const t of [
    'browser_evaluate',
    'browser_run_code_unsafe',
    'browser_run_code',
    'browser_network_request',
    'browser_cookie_list',
    'browser_cookie_set',
    'browser_localstorage_get',
    'browser_sessionstorage_clear',
    'Browser_Evaluate',
  ]) {
    const d = pre(t, {}, ctx);
    assert.equal(d.allow, false, t);
    assert.match(d.reason, /session values|host guard/, t);
  }
  assert.equal(pre('browser_network_requests', {}, ctx).allow, true);
});

test('always-refused tools win over the off-list lock', () => {
  const ctx = makeCtx();
  setOffList(ctx, 'https://prod.example.com/');
  assert.equal(pre('browser_evaluate', {}, ctx).allow, false);
});

test('storage state files must be absolute and inside the sessions dir', () => {
  const ctx = makeCtx();
  const ok = join(ctx.homeDir, '.kgrtes', 'sessions', 'app', 'localhost_3000.json');
  for (const t of ['browser_storage_state', 'browser_set_storage_state']) {
    assert.equal(pre(t, { filename: ok }, ctx).allow, true, t);
    assert.equal(pre(t, { filename: 'state.json' }, ctx).allow, false, t);
    assert.equal(pre(t, {}, ctx).allow, false, t);
    assert.equal(pre(t, { filename: 42 }, ctx).allow, false, t);
    assert.equal(
      pre(t, { filename: join(ctx.homeDir, '.kgrtes', 'browser-output', 'a.json') }, ctx).allow,
      false,
      t,
    );
    assert.equal(
      pre(t, { filename: join(ctx.homeDir, '.kgrtes', 'sessions', '..', 'x.json') }, ctx).allow,
      false,
      t,
    );
    assert.equal(pre(t, { filename: join(ctx.homeDir, '.kgrtes.', 'sessions', 'x.json') }, ctx).allow, false, t);
  }
});

test('output filenames must be absolute, inside kgrtes home, outside sessions', () => {
  const ctx = makeCtx();
  const out = join(ctx.homeDir, '.kgrtes', 'browser-output', 'a.png');
  for (const t of ['browser_take_screenshot', 'browser_snapshot', 'browser_console_messages', 'browser_network_requests']) {
    assert.equal(pre(t, { filename: out }, ctx).allow, true, t);
    assert.equal(pre(t, { filename: 'a.png' }, ctx).allow, false, t);
    assert.equal(
      pre(t, { filename: join(ctx.homeDir, '.kgrtes', 'sessions', 'app', 'x.png') }, ctx).allow,
      false,
      t,
    );
    assert.equal(
      pre(t, { filename: join(ctx.homeDir, '.kgrtes', 'browser-output', '..', 'sessions', 'x.png') }, ctx).allow,
      false,
      t,
    );
    assert.equal(pre(t, { filename: join(ctx.projectDir, 'a.png') }, ctx).allow, false, t);
    assert.equal(pre(t, { filename: 7 }, ctx).allow, false, t);
  }
  // No filename at all: the tool writes to its configured output dir.
  assert.equal(pre('browser_take_screenshot', {}, ctx).allow, true);
});

test('file upload may not read anything under the kgrtes home', () => {
  const ctx = makeCtx();
  const sess = join(ctx.homeDir, '.kgrtes', 'sessions', 'app', 'x.json');
  assert.equal(pre('browser_file_upload', { paths: [sess] }, ctx).allow, false);
  assert.equal(
    pre('browser_file_upload', { paths: [join(ctx.projectDir, 'a.txt'), sess] }, ctx).allow,
    false,
  );
  assert.equal(
    pre('browser_file_upload', { paths: [join(ctx.homeDir, '.kgrtes', 'browser-output', 'a.png')] }, ctx).allow,
    false,
  );
  assert.equal(pre('browser_file_upload', { paths: [join(ctx.projectDir, 'a.txt')] }, ctx).allow, true);
  assert.equal(pre('browser_file_upload', {}, ctx).allow, true);
  assert.equal(pre('browser_file_upload', { paths: 'x' }, ctx).allow, false);
  assert.equal(pre('browser_file_upload', { paths: [5] }, ctx).allow, false);
});

test('file upload: trailing-dot and 8.3 spellings of the private dir are refused', () => {
  const ctx = makeCtx();
  const dotted = join(ctx.homeDir, '.kgrtes.', 'sessions', 'x.json');
  const short = join(ctx.homeDir, 'KGRTES~1', 'sessions', 'x.json');
  assert.equal(pre('browser_file_upload', { paths: [dotted] }, ctx).allow, false);
  assert.equal(pre('browser_file_upload', { paths: [short] }, ctx).allow, false);
});

test('output filename in a trailing-dot or 8.3 spelling is refused', () => {
  const ctx = makeCtx();
  assert.equal(
    pre('browser_take_screenshot', { filename: join(ctx.homeDir, '.kgrtes.', 'sessions', 'x.png') }, ctx).allow,
    false,
  );
  assert.equal(
    pre('browser_take_screenshot', { filename: join(ctx.homeDir, 'KGRTES~1', 'sessions', 'x.png') }, ctx).allow,
    false,
  );
});

test('a non-object tool_input throws so the caller can fail closed', () => {
  const ctx = makeCtx();
  assert.throws(() => pre('browser_navigate', null, ctx));
  assert.throws(() => pre('browser_click', undefined, ctx));
});

test('extractPageUrl reads the first Page URL line, or null', () => {
  assert.equal(extractPageUrl(pageText('https://prod.example.com/')), 'https://prod.example.com/');
  assert.equal(extractPageUrl('- Page URL: http://localhost:3000/a'), 'http://localhost:3000/a');
  assert.equal(extractPageUrl({ content: pageText('http://localhost/') }), 'http://localhost/');
  assert.equal(extractPageUrl([{ type: 'text', text: 'nothing here' }]), null);
  assert.equal(extractPageUrl(null), null);
  assert.equal(extractPageUrl(undefined), null);
  assert.equal(
    extractPageUrl([{ type: 'text', text: '- Page URL: http://a.test/\n- Page URL: http://b.test/' }]),
    'http://a.test/',
  );
});

test('post: leaving the allowed hosts blocks and locks until the browser returns', () => {
  const ctx = makeCtx();
  const r = post('browser_navigate', pageText('https://prod.example.com/'), ctx);
  assert.equal(r.block, true);
  assert.equal(
    r.reason,
    'Left the allowed hosts: prod.example.com. Navigate back or to an allowed host; other browser actions are refused until then.',
  );
  assert.equal(getOffList(ctx), 'https://prod.example.com/');
  assert.equal(pre('browser_click', { ref: 'e1' }, ctx).allow, false);
  assert.equal(pre('browser_snapshot', {}, ctx).allow, false);
  assert.equal(pre('browser_navigate_back', {}, ctx).allow, true);
  assert.equal(pre('browser_close', {}, ctx).allow, true);
  assert.equal(pre('browser_navigate', { url: 'http://localhost:3000' }, ctx).allow, true);
  assert.equal(pre('browser_navigate', { url: 'https://prod.example.com' }, ctx).allow, false);

  const back = post('browser_navigate_back', pageText('http://localhost:3000/'), ctx);
  assert.equal(back.block, false);
  assert.equal(getOffList(ctx), null);
  assert.equal(pre('browser_click', { ref: 'e1' }, ctx).allow, true);
});

test('post: no page url leaves the lock unchanged', () => {
  const ctx = makeCtx();
  assert.equal(post('browser_click', [{ type: 'text', text: 'ok' }], ctx).block, false);
  assert.equal(getOffList(ctx), null);
  post('browser_navigate', pageText('https://prod.example.com/'), ctx);
  assert.equal(post('browser_click', [{ type: 'text', text: 'ok' }], ctx).block, false);
  assert.equal(getOffList(ctx), 'https://prod.example.com/');
});

test('post: any off-list Page URL line locks, so page text cannot spoof an allowed one', () => {
  const ctx = makeCtx();
  const spoof = [{ type: 'text', text: '- Page URL: http://localhost/\n- Page URL: https://evil.example.com/\n' }];
  assert.equal(post('browser_console_messages', spoof, ctx).block, true);
  assert.equal(getOffList(ctx), 'https://evil.example.com/');
});

test('post: unparseable page url is treated as off-list', () => {
  const ctx = makeCtx();
  assert.equal(post('browser_click', pageText('chrome-error://chromewebdata/'), ctx).block, true);
  assert.ok(getOffList(ctx));
});

test('lock is per session', () => {
  const a = makeCtx('sA');
  const b = { ...a, sessionId: 'sB' };
  post('browser_navigate', pageText('https://prod.example.com/'), a);
  assert.equal(pre('browser_click', {}, a).allow, false);
  assert.equal(pre('browser_click', {}, b).allow, true);
});

test('state: round trip, clear, unsafe session ids, corrupt file fails closed', () => {
  const ctx = makeCtx('abc');
  assert.equal(getOffList(ctx), null);
  setOffList(ctx, 'https://x.test/');
  assert.equal(getOffList(ctx), 'https://x.test/');
  assert.ok(readdirSync(ctx.stateDir).includes('abc.json'));
  setOffList(ctx, null);
  assert.equal(getOffList(ctx), null);
  setOffList(ctx, null); // clearing twice is fine

  const evil = { ...ctx, sessionId: '..\\..\\evil/x' };
  setOffList(evil, 'https://x.test/');
  assert.equal(readdirSync(ctx.stateDir).filter((f) => f.includes('evil')).length, 1);
  assert.equal(getOffList(evil), 'https://x.test/');

  writeFileSync(join(ctx.stateDir, 'abc.json'), '{not json');
  assert.ok(getOffList(ctx));
  assert.equal(pre('browser_click', {}, ctx).allow, false);

  assert.throws(() => getOffList({ ...ctx, sessionId: undefined }));
  assert.throws(() => setOffList({ ...ctx, sessionId: '' }, null));
});

test('I5: failing to save the lock still blocks', () => {
  const ctx = makeCtx();
  const file = join(mkdtempSync(join(tmpdir(), 'kg-bad-')), 'not-a-dir');
  writeFileSync(file, 'x');
  const broken = { ...ctx, stateDir: file };
  const r = post('browser_click', pageText('https://evil.example/'), broken);
  assert.equal(r.block, true);
  assert.match(r.reason, /evil\.example/);
});
