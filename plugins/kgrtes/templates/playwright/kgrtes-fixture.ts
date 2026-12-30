// Kgrtes guard fixture. Written by the Playwright setup packet; do not edit.
// Specs import `test` and `expect` from this file, never from '@playwright/test'.
// A test fails when any of its pages navigates the main frame to a host that is not
// allowed: about:blank and loopback always; otherwise only the `host` or `host:port`
// lines of .claude/engineering/qa/allowed-hosts.txt (# starts a comment).
import { test as base, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function findRepoRoot(): string | null {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, '.claude', 'engineering'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function loadAllowedHosts(): string[] {
  const root = findRepoRoot();
  if (root === null) return [];
  try {
    const text = readFileSync(join(root, '.claude', 'engineering', 'qa', 'allowed-hosts.txt'), 'utf8');
    return text
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, '').trim().toLowerCase())
      .filter((line) => line !== '');
  } catch {
    return [];
  }
}

function normaliseHost(hostname: string): string {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

function isLoopback(hostname: string): boolean {
  const h = normaliseHost(hostname);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

function isUrlAllowed(url: string, entries: string[]): boolean {
  if (url === 'about:blank') return true;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = normaliseHost(u.hostname);
  if (isLoopback(host)) return true;
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  for (const raw of entries) {
    const m = /^(.*?)(?::(\d+))?$/.exec(raw);
    if (m === null) continue;
    if (normaliseHost(m[1] ?? '') !== host) continue;
    if (m[2] === undefined || m[2] === port) return true;
  }
  return false;
}

const allowedHosts = loadAllowedHosts();

export const test = base.extend<{ kgrtesHostGuard: void }>({
  kgrtesHostGuard: [
    async ({ context }, use) => {
      const offList: string[] = [];
      const watch = (page: Page) => {
        if (!isUrlAllowed(page.url(), allowedHosts)) offList.push(page.url());
        page.on('framenavigated', (frame) => {
          if (frame === page.mainFrame() && !isUrlAllowed(frame.url(), allowedHosts)) {
            offList.push(frame.url());
          }
        });
      };
      context.pages().forEach(watch);
      context.on('page', watch);
      await use();
      expect(offList, 'Kgrtes guard: pages navigated to hosts that are not allowed').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
