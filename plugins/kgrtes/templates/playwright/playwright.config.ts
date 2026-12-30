// Playwright config written by the Kgrtes Playwright setup packet.
import { defineConfig, devices } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const normalPort = <port of the local environment>;
const startCommand = '<verified local start command, with {port}>';
const e2eDir = './<e2e_dir>';

// The nearest folder, from here up, that holds `name`.
function folderWith(...name: string[]): string | null {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ...name))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

// Each packet's copy of the project has its own port, written here by the coordinator,
// together with the process of the app it started for this copy (if any).
type Copy = { port: number; app: { pid?: number; adopted?: boolean } | null };
function readCopy(): Copy | null {
  const top = folderWith('.git'); // this copy's own top folder, never a parent project's
  const file = join(top ?? process.cwd(), '.kgrtes-copy.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Copy) : null;
}
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
const copy = readCopy();
const port = copy?.port ?? normalPort;
const baseURL = `http://localhost:${port}`;
const appIsOurs = copy?.app?.adopted === true || (copy?.app?.pid !== undefined && isRunning(copy.app.pid));

// Saved sign-in: KGRTES_STORAGE_STATE when set; otherwise the Kgrtes session file for
// this project's folder name and the base URL's host, when it exists.
function savedSession(): string | undefined {
  const fromEnv = process.env.KGRTES_STORAGE_STATE;
  if (fromEnv) return fromEnv;
  const project = folderWith('.claude', 'engineering') ?? process.cwd();
  const file = join(homedir(), '.kgrtes', 'sessions', basename(project), `localhost_${port}.json`);
  return existsSync(file) ? file : undefined;
}

export default defineConfig({
  testDir: e2eDir,
  globalSetup: `${e2eDir}/kgrtes-queue.ts`,
  reporter: 'list',
  use: {
    baseURL,
    storageState: savedSession(),
  },
  projects: [{ name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome' } }],
  webServer: {
    command: startCommand.replaceAll('{port}', String(port)),
    env: { PORT: String(port) },
    url: baseURL,
    // Use a running server only when it is known to be this folder's own app. Anything
    // else on the port is an error, never a site to test by accident.
    reuseExistingServer: appIsOurs,
  },
});
