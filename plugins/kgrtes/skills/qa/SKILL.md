---
name: qa
description: Run the Kgrtes QA engineer on demand - it opens the app in the guarded Kgrtes browser, clicks through the flows you name (or one packet of a handoff), reports bugs with reproduction steps, and writes Playwright regression tests. Bugs are reported, not fixed. Invoke only when the owner types /qa.
argument-hint: "[what to test | Handoff: <path>. Packet: T<n>.]"
disable-model-invocation: true
---

# QA on demand

You dispatch the QA engineer and show its report. You don't test anything yourself, and
you don't fix bugs here.

Target: $ARGUMENTS

## 1. Target

- `Handoff: <path>. Packet: T<n>.` → sprint-form brief (below), Round 1.
- Any other text → on-demand brief with that text as the target.
- Empty → ask the owner what to test: which screens or flows, and what they expect to
  see there. Use their words as the target.

## 2. Facts

`date +%F` → `<today>`. `node -p "require('os').homedir()"` → `<home>`. The repo root is
the project folder; it must contain `.claude/engineering/`, or create
`.claude/engineering/qa/` for the allowed-hosts file below.

## 3. Allowed hosts

- If `.claude/engineering/qa/allowed-hosts.txt` doesn't exist: tell the owner that QA
  can open only loopback (`localhost`, `127.0.0.1`, `[::1]`, `*.localhost`) unless they
  name other hosts, and ask whether to add any (`host` or `host:port`; never
  production). Create the file with the header below and only the hosts the owner named,
  each exactly as named (for a URL, only its `host` or `host:port`):

  ```text
  # Kgrtes allowed hosts. QA and the browser guard may open only these, plus loopback.
  # One host or host:port per line, each named by the owner. Never production.
  ```
- If the target clearly needs a host that isn't loopback and isn't listed, ask the owner
  whether to add it. Never add a host the owner didn't name.

## 4. Dispatch

Use the Agent tool with `subagent_type: "kgrtes:qa-engineer"` and
`run_in_background: true`, with exactly one of these as the prompt:

```text
Handoff: <path>. Packet: T<n>. Round: 1. Home: <home>. Date: <today>.
Target: <target text>. Home: <home>. Date: <today>.
```

Wait for the completion notification; never predict the result.

`<copies>` = `node "${CLAUDE_PLUGIN_ROOT}/scripts/copies.mjs"`. The regression tests use a running
app only when it is known to be this folder's own. If the app already answers at the base URL
before you dispatch, ask the owner whether it runs from this folder; on yes, `<copies> adopt
main --port <port>`. After the final report, always `<copies> stop main`.

## 5. Handle the result

- `NEEDS SIGN-IN` → read and follow `${CLAUDE_PLUGIN_ROOT}/skills/qa/signin.md`, then
  dispatch QA again with the same brief.
- `BLOCKED` with `Reason: app not running` → if the start command QA quoted is tagged
  `[VERIFIED…]`, start it with Bash and `run_in_background: true`:
  `<copies> serve main --port <port of QA's Base URL> -- "<start command>"`. When it prints
  `{"ready":…}`, dispatch QA again. No verified command → tell the owner how to start the app.
- `BLOCKED` "allowed-hosts file missing" → section 3, then dispatch QA again.
- Other `BLOCKED` → show the reason and what would unblock it.
- Each re-dispatch above at most twice for the same reason; then tell the owner what
  keeps failing and stop.
- `PASS` / `BUGS FOUND` → checks, then the report.

**Checks** (before showing the report):
1. The report file named in the result exists.
2. If QA committed: `git show --name-only --format= <sha>` lists only files in the e2e
   folder, and each spec starts with `import { test, expect } from './kgrtes-fixture';`.
3. Security check of the specs: `git show <sha> -- <e2e_dir>` for committed ones, and
   Read every uncommitted spec file QA lists (on the default branch, or its `-Q<n>` bug
   files): stop and warn the owner if a spec imports `child_process`, `fs`, `net`,
   `http`, `https` or `os`, reads `process.env` other than `KGRTES_STORAGE_STATE` and the
   test-account variables PROFILE section 11 names, requests a host that isn't allowed,
   touches `storageState`, cookies or storage, or edits `kgrtes-fixture.ts` or the
   Playwright config.

**Report to the owner:** the status, flows checked, every expected value checked with
what QA saw, the bugs (ID, severity, one line, reproduction test), what wasn't tested and
why, and the tests written with their commit. Uncommitted spec files (all of them on the
default branch; the `-Q<n>` bug tests always): list them and tell the owner the working
tree is now dirty with them, so they commit or delete them before the next sprint. On
demand there is no packet, so bugs are not reviewer-confirmed. Bugs are reported, not fixed: offer to
hand them to the lead engineer as a fix phase with `/kgrtes:sprint fix QA bugs <IDs> from
<report path>`. A security bug: say so first.
