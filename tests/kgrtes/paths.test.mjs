import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  kgrtesHome,
  sessionsDir,
  browserOutputDir,
  isInside,
  mentionsKgrtesPrivate,
} from '../../plugins/kgrtes/scripts/lib/paths.mjs';

test('kgrtesHome and subdirectories derive from the given home', () => {
  const home = join('tmp', 'fakehome');
  assert.equal(kgrtesHome(home), join(home, '.kgrtes'));
  assert.equal(sessionsDir(home), join(home, '.kgrtes', 'sessions'));
  assert.equal(browserOutputDir(home), join(home, '.kgrtes', 'browser-output'));
});

test('isInside is case-insensitive and slash-agnostic on win32', () => {
  assert.equal(isInside('C:\\A\\b\\c.txt', 'c:/a/b', 'win32'), true);
  assert.equal(isInside('C:\\A\\b', 'c:/a/b', 'win32'), true);
  assert.equal(isInside('C:\\A\\bc', 'c:/a/b', 'win32'), false);
});

test('isInside is case-sensitive on posix and rejects sibling prefixes', () => {
  assert.equal(isInside('/a/bc', '/a/b', 'linux'), false);
  assert.equal(isInside('/a/b/c', '/a/b', 'linux'), true);
  assert.equal(isInside('/a/b', '/a/b', 'linux'), true);
  assert.equal(isInside('/A/b/c', '/a/b', 'linux'), false);
  assert.equal(isInside('/a/b/../c', '/a/b', 'linux'), false);
  assert.equal(isInside('/a', '/a/b', 'darwin'), false);
});

test('mentionsKgrtesPrivate flags private subpaths', () => {
  assert.equal(mentionsKgrtesPrivate('cat ~/.kgrtes/sessions/x.json'), true);
  assert.equal(mentionsKgrtesPrivate('ls ~/.kgrtes'), true);
  assert.equal(mentionsKgrtesPrivate('ls ~/.kgrtes/'), true);
  assert.equal(mentionsKgrtesPrivate('C:\\Users\\K\\.KGRTES\\Sessions\\x'), true);
  assert.equal(mentionsKgrtesPrivate('ls ~/.kgrtes && echo hi'), true);
  assert.equal(mentionsKgrtesPrivate('cat ~/.kgrtes/browser-output/../sessions/x'), true);
  assert.equal(mentionsKgrtesPrivate('cat ~/.kgrtes/browser-outputs/x'), true);
});

test('mentionsKgrtesPrivate flags trailing-dot segments (Win32 strips them)', () => {
  assert.equal(mentionsKgrtesPrivate('C:\\Users\\K\\.kgrtes.\\sessions\\x.json'), true);
  assert.equal(mentionsKgrtesPrivate('~/.kgrtes./sessions/x'), true);
  assert.equal(mentionsKgrtesPrivate('ls ~/.kgrtes. '), true);
  assert.equal(mentionsKgrtesPrivate('ls ~/.kgrtes.'), true);
});

test('mentionsKgrtesPrivate ignores longer sibling names', () => {
  assert.equal(mentionsKgrtesPrivate('ls ~/.kgrtes-foo'), false);
  assert.equal(mentionsKgrtesPrivate('~/.kgrtes.bak'), false);
  assert.equal(mentionsKgrtesPrivate('~/.kgrtes.bak/sessions/x'), false);
});

test('mentionsKgrtesPrivate allows browser-output and unrelated text', () => {
  assert.equal(mentionsKgrtesPrivate('C:\\Users\\K\\.kgrtes\\browser-output\\s.png'), false);
  assert.equal(mentionsKgrtesPrivate('~/.kgrtes/browser-output/a.png'), false);
  assert.equal(mentionsKgrtesPrivate('ls /tmp'), false);
  assert.equal(mentionsKgrtesPrivate(''), false);
});
