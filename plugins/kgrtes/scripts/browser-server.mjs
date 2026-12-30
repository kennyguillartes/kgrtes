// Starts the Kgrtes browser: Playwright MCP at a pinned version, with an in-memory
// profile, the storage tools (save/restore a signed-in session to a file), and its
// output folder under <home>/.kgrtes so screenshots and saved sessions never land in a
// repo. The Kgrtes guard hook (scripts/guard.mjs) fences every tool of this server.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PLAYWRIGHT_MCP = '@playwright/mcp@0.0.84';

export function buildArgs(homeDir) {
  return ['-y', PLAYWRIGHT_MCP, '--isolated', '--caps', 'storage', '--output-dir', join(homeDir, '.kgrtes')];
}

// Windows cannot spawn npx.cmd without a shell. Passing one command string (rather than
// args plus shell: true) avoids Node's DEP0190 warning. Every argument is a constant or
// the home path, so double-quoting the ones with spaces is enough.
export function toShellCommand(command, args) {
  return [command, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
}

function main() {
  const home = homedir();
  for (const dir of ['sessions', 'browser-output']) {
    mkdirSync(join(home, '.kgrtes', dir), { recursive: true });
  }
  const args = buildArgs(home);
  const child = process.platform === 'win32'
    ? spawn(toShellCommand('npx', args), { shell: true, stdio: 'inherit' })
    : spawn('npx', args, { stdio: 'inherit' });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', (err) => {
    process.stderr.write(`kgrtes browser: could not start ${PLAYWRIGHT_MCP}: ${err.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
