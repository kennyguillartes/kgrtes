// Import this first in a test that runs git: it hides the machine's own git
// configuration, whether it comes from files or from GIT_CONFIG_* variables.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const key of Object.keys(process.env)) {
  if (/^GIT_/i.test(key)) delete process.env[key];
}
const empty = join(mkdtempSync(join(tmpdir(), 'kg-gitcfg-')), 'empty.gitconfig');
writeFileSync(empty, '');
process.env.GIT_CONFIG_GLOBAL = empty;
process.env.GIT_CONFIG_NOSYSTEM = '1';
for (const who of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${who}_NAME`] = 'Test';
  process.env[`GIT_${who}_EMAIL`] = 'test@example.test';
}
