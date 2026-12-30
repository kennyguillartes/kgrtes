import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseAllowedHosts,
  loadAllowedHosts,
  isLoopback,
  isUrlAllowed,
} from '../../plugins/kgrtes/scripts/lib/hosts.mjs';

test('parseAllowedHosts strips comments, blanks, case and CRLF', () => {
  assert.deepEqual(
    parseAllowedHosts('# c\r\nDev.Example.test:8080\r\n\r\nstaging.example.test # x'),
    ['dev.example.test:8080', 'staging.example.test'],
  );
});

test('loadAllowedHosts returns [] when the file is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgrtes-hosts-'));
  try {
    assert.deepEqual(loadAllowedHosts(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadAllowedHosts reads the project allowed-hosts file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kgrtes-hosts-'));
  try {
    const qa = join(dir, '.claude', 'engineering', 'qa');
    mkdirSync(qa, { recursive: true });
    writeFileSync(join(qa, 'allowed-hosts.txt'), 'Staging.Example.test\n');
    assert.deepEqual(loadAllowedHosts(dir), ['staging.example.test']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isLoopback', () => {
  for (const h of ['localhost', 'LOCALHOST', '127.0.0.1', '[::1]', '::1', 'app.localhost']) {
    assert.equal(isLoopback(h), true, h);
  }
  for (const h of ['localhost.evil.com', 'evil.com', '127.0.0.2', 'xlocalhost', '']) {
    assert.equal(isLoopback(h), false, h);
  }
});

const entries = ['staging.example.test', 'dev.example.test:8080'];
const cases = [
  ['http://localhost:3000/x', true],
  ['HTTP://LOCALHOST:3000', true],
  ['http://[::1]:5173/', true],
  ['http://app.localhost/', true],
  ['https://staging.example.test/a', true],
  ['http://staging.example.test:9999/', true],
  ['http://dev.example.test:8080/', true],
  ['http://dev.example.test:9090/', false],
  ['http://dev.example.test/', false],
  ['http://localhost@evil.com/', false],
  ['http://evil.com/localhost', false],
  ['http://localhost.evil.com/', false],
  ['file:///C:/x', false],
  ['data:text/html,hi', false],
  ['not a url', false],
  ['about:blank', true],
];
for (const [url, expected] of cases) {
  test(`isUrlAllowed(${url}) === ${expected}`, () => {
    assert.equal(isUrlAllowed(url, entries), expected);
  });
}

// A trailing dot is the DNS root label: `host.` is the same host as `host`, so
// treating them alike is correct (and it never widens access to a different host).
test('isUrlAllowed treats a trailing-dot hostname as the same host', () => {
  assert.equal(isUrlAllowed('http://localhost./', []), true);
  assert.equal(isUrlAllowed('https://staging.example.test./a', entries), true);
  assert.equal(isUrlAllowed('https://staging.example.test./a', ['other.example.test']), false);
  assert.equal(isUrlAllowed('http://localhost.evil.com./', entries), false);
  assert.equal(isLoopback('localhost.'), true);
});

test('isUrlAllowed uses default ports for host:port entries', () => {
  assert.equal(isUrlAllowed('https://qa.example.test/', ['qa.example.test:443']), true);
  assert.equal(isUrlAllowed('http://qa.example.test/', ['qa.example.test:443']), false);
  assert.equal(isUrlAllowed('http://qa.example.test/', ['qa.example.test:80']), true);
});
