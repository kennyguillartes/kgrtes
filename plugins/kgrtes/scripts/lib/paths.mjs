// Path helpers for the kgrtes guard. Node built-ins only.
import { homedir } from 'node:os';
import { join, win32, posix } from 'node:path';

export function kgrtesHome(homeDir = homedir()) {
  return join(homeDir, '.kgrtes');
}

export function sessionsDir(homeDir = homedir()) {
  return join(kgrtesHome(homeDir), 'sessions');
}

export function browserOutputDir(homeDir = homedir()) {
  return join(kgrtesHome(homeDir), 'browser-output');
}

// True when `child` equals or is nested under `parent`. Both sides are
// resolved; win32 comparison is case-insensitive and accepts either slash.
export function isInside(child, parent, platform = process.platform) {
  const p = platform === 'win32' ? win32 : posix;
  let c = p.resolve(child);
  let q = p.resolve(parent);
  if (platform === 'win32') {
    c = c.toLowerCase();
    q = q.toLowerCase();
  }
  const rel = p.relative(q, c);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith('..' + p.sep)) return false;
  return !p.isAbsolute(rel);
}

// True when `text` refers to anything under ~/.kgrtes other than
// browser-output: `.kgrtes` followed by a slash and something else, or a bare
// `.kgrtes` directory mention. Case-insensitive. A path that enters
// browser-output but then climbs out with `..` also counts as private.
export function mentionsKgrtesPrivate(text) {
  const re = /\.kgrtes([\\/]?)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const rest = text.slice(m.index + m[0].length);
    if (m[1] === '') {
      // `.kgrtes-foo` or `.kgrtes.bak` is some other name, not the directory.
      // A bare trailing dot (`.kgrtes.\x`) is NOT a longer name: Win32 shells
      // strip trailing dots from path segments, so it reaches the directory.
      if (/^(?:[\w-]|\.[\w-])/.test(rest)) continue;
      return true;
    }
    if (!/^browser-output(?![\w.-])/i.test(rest)) return true;
    const token = rest.split(/[\s"'`]/, 1)[0];
    if (token.includes('..')) return true;
  }
  return false;
}
