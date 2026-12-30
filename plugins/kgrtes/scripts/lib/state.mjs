// Per-session off-list lock, kept in a small JSON file under the temp dir.
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function defaultStateDir() {
  return join(tmpdir(), 'kgrtes-guard');
}

function stateFile(ctx) {
  const id = ctx.sessionId;
  if (typeof id !== 'string' || id === '') throw new Error('missing session id');
  // The id comes from hook input: keep it to a single safe file name.
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '_');
  return join(ctx.stateDir ?? defaultStateDir(), `${safe}.json`);
}

// The URL the browser was last seen at while off the allowed hosts, or null.
// An unreadable or corrupt file fails closed: the lock stays on.
export function getOffList(ctx) {
  const file = stateFile(ctx);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const v = JSON.parse(text).offList;
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' && v !== '') return v;
  } catch {
    // fall through
  }
  return '(unknown: guard state unreadable)';
}

export function setOffList(ctx, url) {
  const file = stateFile(ctx);
  if (url === null || url === undefined) {
    try {
      unlinkSync(file);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    return;
  }
  mkdirSync(ctx.stateDir ?? defaultStateDir(), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ offList: String(url) }));
}
