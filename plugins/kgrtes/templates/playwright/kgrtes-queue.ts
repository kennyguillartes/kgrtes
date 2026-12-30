// Kgrtes browser queue. Written by the Playwright setup packet; do not edit.
// Several copies of a project run their tests on one machine. Too many browsers at once
// make healthy tests time out, so at most two test runs go at the same time, first come
// first served. This waits before the first test starts, so no test's own time limit runs
// while it waits. KGRTES_BROWSER_SLOTS changes the number.
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';

const queue = join(tmpdir(), 'kgrtes-browser-queue');
const slots = Number(process.env.KGRTES_BROWSER_SLOTS) || (cpus().length < 4 ? 1 : 2);
const STALE_MS = 30_000; // a run that was killed stops renewing its files

function isStale(name: string): boolean {
  try {
    return Date.now() - statSync(join(queue, name)).mtimeMs > STALE_MS;
  } catch {
    return false; // just removed by its owner
  }
}

function isFirstInLine(ticket: string): boolean {
  const tickets = readdirSync(queue).filter((name) => name.startsWith('ticket-'));
  for (const name of tickets) if (isStale(name)) rmSync(join(queue, name), { force: true });
  return tickets.filter((name) => !isStale(name)).sort()[0] === ticket;
}

// Creating a file that must not exist yet succeeds for one run only.
function takeSlot(): string | null {
  for (let n = 1; n <= slots; n++) {
    const slot = join(queue, `slot-${n}`);
    if (isStale(`slot-${n}`)) {
      try {
        renameSync(slot, join(queue, `old-${process.pid}`));
        rmSync(join(queue, `old-${process.pid}`), { force: true });
      } catch {
        // Another run cleared it first.
      }
    }
    try {
      writeFileSync(slot, process.cwd(), { flag: 'wx' });
      return slot;
    } catch {
      // Taken.
    }
  }
  return null;
}

export default async function globalSetup() {
  mkdirSync(queue, { recursive: true });
  const ticket = `ticket-${String(Date.now()).padStart(15, '0')}-${process.pid}`;
  let mine = join(queue, ticket);
  writeFileSync(mine, process.cwd());
  const leave = () => rmSync(mine, { force: true });
  process.once('exit', leave);
  const renew = setInterval(() => {
    try {
      utimesSync(mine, new Date(), new Date());
    } catch {
      writeFileSync(mine, process.cwd());
    }
  }, 5_000);
  renew.unref();
  for (let waited = 0; ; waited++) {
    const slot = isFirstInLine(ticket) ? takeSlot() : null;
    if (slot) {
      leave(); // the ticket; the next run in line moves up
      mine = slot;
      break;
    }
    if (waited % 120 === 4) console.log(`Kgrtes queue: waiting for a free place (${slots} test runs at once)`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return () => {
    clearInterval(renew);
    leave();
  };
}
