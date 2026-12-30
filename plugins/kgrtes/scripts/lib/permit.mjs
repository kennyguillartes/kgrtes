// One-time permits to publish to a protected branch. The coordinator writes one with
// publish.mjs after the owner approved the packets and the checks passed; the guard reads
// it when the release engineer pushes, and uses it up. They live outside every repository,
// in ~/.kgrtes/publish/<commit>.json, where no Kgrtes agent may write.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kgrtesHome } from './paths.mjs';

export const PERMIT_MINUTES = 60;
const FULL_SHA_RE = /^[0-9a-f]{40}$/;

function permitFile(homeDir, commit) {
  if (!FULL_SHA_RE.test(commit)) throw new Error('a permit needs a full commit ID');
  return join(kgrtesHome(homeDir), 'publish', `${commit}.json`);
}

export function writePermit(homeDir, { commit, branch, url, packets }, now = Date.now()) {
  const file = permitFile(homeDir, commit);
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
  const permit = { commit, branch, url, packets, expires: now + PERMIT_MINUTES * 60_000 };
  writeFileSync(file, JSON.stringify(permit, null, 2), { mode: 0o600 });
  return permit;
}

export function deletePermit(homeDir, commit) {
  try {
    unlinkSync(permitFile(homeDir, commit));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

// Null when there is a valid permit for exactly this push, which is then used up; else the
// reason. `url` is where the push really goes.
export function usePermit(homeDir, { commit, branch, url }, now = Date.now()) {
  let permit;
  try {
    permit = JSON.parse(readFileSync(permitFile(homeDir, commit), 'utf8'));
  } catch {
    return 'there is no permit for this commit';
  }
  if (permit.commit !== commit) return 'the permit is for another commit';
  if (permit.branch !== branch) return `the permit is for the branch ${permit.branch}`;
  if (typeof url !== 'string' || url === '' || permit.url !== url) return 'the permit is for another repository';
  if (!(permit.expires > now) || permit.expires > now + PERMIT_MINUTES * 60_000) return 'the permit has expired';
  // Deleting it is part of the check: a permit that can't be used up is not valid.
  if (!deletePermit(homeDir, commit)) return 'the permit was already used';
  return null;
}
