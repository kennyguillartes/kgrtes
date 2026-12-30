// Allowed-host matching for the kgrtes browser guard. Node built-ins only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function parseAllowedHosts(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim().toLowerCase())
    .filter((line) => line !== '');
}

export function loadAllowedHosts(projectDir) {
  try {
    const file = join(projectDir, '.claude', 'engineering', 'qa', 'allowed-hosts.txt');
    return parseAllowedHosts(readFileSync(file, 'utf8'));
  } catch {
    // Missing or unreadable: allow nothing beyond loopback.
    return [];
  }
}

function normaliseHost(hostname) {
  let h = String(hostname).toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

export function isLoopback(hostname) {
  const h = normaliseHost(hostname);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

export function isUrlAllowed(url, entries) {
  if (url === 'about:blank') return true;
  let u;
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
    const entryHost = normaliseHost(m[1]);
    if (entryHost !== host) continue;
    if (m[2] === undefined || m[2] === port) return true;
  }
  return false;
}
