# Steps 3–5: Build → Review → Test, several packets at once

Every packet is built, reviewed and tested in its own **copy** of the project: a git
worktree in `.claude/worktrees/kgrtes-T<n>`, with its own branch and port. Nobody works in
the main folder; it stays on the sprint branch and only receives joined packets.
`<copies>` = `node "<plugin root>/scripts/copies.mjs"` (the plugin root is in the sprint
SKILL.md). Run it from the main folder and never `cd` away from there: agents start where
you are. It prints one JSON line; exit code 1 means it refused, and why.

Skip packets whose progress row already has Review `APPROVED` and QA `PASS…` or `N/A`.
On resume, `<copies> status` shows what each copy holds. Set the Build/Review/Test row to
`in progress`.

Names: `<handoff-slug>` = the handoff's file name without folder and `.md`. Per packet:
the builder round `k` (1 for the first build, +1 for every later builder dispatch), the
review file number `r` and the QA round `q` start at 1 and only number briefs and files.
The caps (sprint SKILL.md, "Caps") are counted in the progress row's
`Rounds (review/QA)` cell. Update the progress row after every dispatch.

## What runs when

- A packet is **ready** when every packet it depends on, and every earlier packet in
  dispatch order that touches one of its files (section 9 table), has Review `APPROVED`.
- Start every ready packet at once, up to **4** packets in Build or Review together. Each
  goes through its own steps below; never wait for the others. Dispatch several agents in
  one message.
- **One QA agent at a time**, first come first served: all agents share one browser.
- A packet with a `Sign-in: yes` flow, and every packet when PROFILE section 11 says
  `Port: fixed`, gets the project's normal port (`--port <n>`). Only one copy can have it, so
  those packets go one after another.
- A question about one packet holds that packet only. Ask the owner at once and keep the
  others moving. After a **security** stop, start and join nothing until it is answered.

## Before the first builder with browser tests

When the project has its Playwright setup (if a setup packet adds it: once that packet is
joined), prove that copies test themselves and not each other. Make the first two copies
(one, if only one packet is ready; none for `Port: fixed`) and run at the same moment, in each:
`npx playwright test <e2e_dir>/kgrtes-smoke.spec.ts --reporter=list`, and once the unit test
command of PROFILE section 4. All must pass. If not, start no builder: send the output to the
lead engineer (`Mode: A (revision). Handoff: <path>. Copies don't work, verbatim: <output>`).

## For each packet T<n>

### 0. Copy

```bash
<copies> add T<n> --with <not-yet-joined packets it builds on> --copy <Copy files> --setup "<Copy setup>"
```

Leave out what doesn't apply (`Copy files`, `Copy setup`: PROFILE section 11). Its output
gives `<copy>` (the folder) and `<port>`. `<logs>` =
`<main folder>/.claude/worktrees/logs/<sprint file name>/T<n>`.

### 1. Build
Dispatch `kgrtes:builder`:

```text
Repo: <copy>. Handoff: <handoff path>. Packet: T<n>. Round: <k>. Logs: <logs>-builder-<k>.
```

Add to the brief only when it applies:
- `Owner steps done: <step numbers>.` — the packet's `REQUIRES OWNER CONFIRMATION` steps,
  done by the owner or by you with the owner's yes (sprint SKILL.md). Never dispatch a
  packet with such a step until it is done.
- `Done without commit: T<k>, ….` — dependency packets whose Commit message is `none`.
- `Leftovers: <paths>.` — on a rebuild after FAILED, BLOCKED or ESCALATE: the files
  `git -C <copy> status --porcelain` shows (only files in the packet's Files list; anything
  else → uncertainty stop).
- Fix-round findings (below).

**Draft first.** When the packet's QA field has `Draft check: yes`, and only before its first
build: dispatch the builder with `Draft: yes.`, start the copy's app, dispatch QA with its brief
(Test, below) plus `Draft: yes.`, stop the app. Then dispatch the real build (`Round: 2`) with
`Leftovers: <the draft's files>.` and `Draft findings, verbatim:` and QA's list, or `none`. One draft
per packet; it counts against no cap and is never approved or joined.

**Builder status:**
- `DONE` → evidence check, then Review.
- `BLOCKED` on a spec problem (wrong path, ambiguous step, missing detail) → dispatch
  `kgrtes:lead-engineer` with `Mode: A (revision). Handoff: <path>. Builder report for
  T<n>, verbatim: <the "Blocked because" lines>`, then build again (`Round: <k+1>`).
  Blocked on something only the owner can decide → uncertainty stop.
- `FAILED` → send the "Blocked / failed because" lines to the lead engineer the same way,
  and follow its revision. Both loops are capped (sprint SKILL.md).

**Build evidence check:** when the packet commits, `git -C <copy> log -1 --format=%s` equals
its Commit message and `git -C <copy> show --name-only --format= HEAD` lists only the
packet's Files. When its Commit message is `none — do not commit`, `git -C <copy> status
--porcelain` prints nothing: such a packet changes no project file.

### 2. Review
Dispatch `kgrtes:reviewer`:

```text
Review. Repo: <copy>. Handoff: <handoff path>. Packet: T<n>. Commit: <sha | none>. Round: <r>. Logs: <logs>-reviewer-<r>.
```

**Review evidence check:** the report starts with `VERDICT:`; every Verify-with command
of the packet appears with its actual output; the review file
`.claude/engineering/reviews/<handoff-slug>-T<n>-r<r>.md` exists.

- Any Must-fix item tagged `[SECURITY]` → security stop, whatever the verdict (owner
  answers: sprint SKILL.md).
- `APPROVE` → Review `APPROVED`; go to Test. Packets waiting for this one are now ready.
- `CHANGES REQUIRED` → if the review-fix count is already 2, uncertainty stop. Otherwise
  add 1 to it and dispatch `kgrtes:builder` with its brief (`Round: <k+1>`) plus
  `Must fix (review round <r>), verbatim:` and the Must-fix list; then review again with
  `Round: <r+1>`.
- `ESCALATE` → dispatch `kgrtes:lead-engineer` with `Mode: A (revision). Handoff: <path>.
  Reviewer escalation for T<n>, verbatim: <Escalation section>`. If it returns BLOCKING
  questions → uncertainty stop. Otherwise rebuild the packet from step 1 (capped).

### 3. Test
If the packet's QA field is `N/A — …`: QA `N/A`, go to step 4.

Otherwise, when no other QA agent runs: start this copy's app (sprint SKILL.md, "The app"),
then dispatch `kgrtes:qa-engineer`:

```text
Repo: <copy>. Handoff: <handoff path>. Packet: T<n>. Round: <q>. Base URL: http://localhost:<port>. Home: <home>. Date: <today>.
```

Leave `Base URL` out for a flow on another environment than `local`. Stop the app when QA
has reported: after a fix, QA must meet the new code.

**QA status** (every re-dispatch below is capped, sprint SKILL.md):
- `BLOCKED` with `Reason: app not running` → check the app's output, start it again, then
  dispatch QA again with the same brief.
- `BLOCKED` "allowed-hosts file missing" → create
  `.claude/engineering/qa/allowed-hosts.txt` with only the two header lines (as `/qa`
  does; loopback only), then dispatch QA again.
- `NEEDS SIGN-IN` → security stop: read and follow
  `<plugin root>/skills/qa/signin.md` with the owner, then dispatch QA again.
- `BLOCKED` at a refused harmless command → not a stop: dispatch again (sprint SKILL.md,
  "Dispatching a step agent").
- `BLOCKED`, other reasons → a spec problem (no QA flows, no base URL, Playwright setup
  missing, …) goes to the lead engineer for a revision; anything else (host not allowed,
  outside identity provider, …) is an uncertainty stop.
- `PASS` or `BUGS FOUND` → evidence check, then the bug rules below.

**Test evidence check** (all of them; see the sprint SKILL.md table):
1. The report file `.claude/engineering/qa/<handoff-slug>-T<n>.md` exists, and its first
   `STATUS:` line equals the report's.
2. QA's commit (`test(e2e): T<n> regression tests`): `git -C <copy> show --name-only
   --format= <sha>` lists only files in the e2e folder; each spec's first import is
   `import { test, expect } from './kgrtes-fixture';`.
3. The spec security check (sprint SKILL.md) on `git -C <copy> show <sha> -- <e2e_dir>`. A
   hit → security stop.
4. Run the new or changed specs once yourself: `(cd <copy> && npx playwright test <spec
   files> --reporter=list)`. Tests QA reported as passing pass; `Q<n>:` tests of bugs with
   `caused_by_packet: yes` fail; `KNOWN BUG Q<n>:` tests (body starts `test.fail();`)
   show as passed, which means "failed as expected".

If QA reports `not committed` and lists spec files: run checks 2–4 on the copy's
uncommitted files (`git -C <copy> status --porcelain`, Read each file), then stop for the
owner (uncertainty: "QA's commit failed: <reason>"). If QA wrote no tests at all, checks
2–4 don't apply; the report must say why.

**Bug rules:**
- Any bug with severity `security` → security stop, whichever kind it is.
- For each bug in the report's **"Needs reviewer confirmation"** list: dispatch
  `kgrtes:reviewer`:

  ```text
  Confirm: Q<n>. Repo: <copy>. QA report: <report path>. Handoff: <handoff path>. Packet: T<n>.
  ```
  Check that `.claude/engineering/reviews/<handoff-slug>-T<n>-Q<n>-confirm.md` exists.
  `AGREE` → add a row to the sprint file's Known bugs table (ID, summary, test,
  "AGREE — <confirm file>"). `DISAGREE` → the bug counts as caused by this packet.
- Bugs that count as caused by this packet (`yes`, or `no` + DISAGREE), and earlier bugs
  QA reports "still open":
  - none → QA `PASS` (or `PASS (known: Q…)` when known bugs were added); go to step 4.
  - some, and the QA-fix count is already 2 → uncertainty stop.
  - some → add 1 to the QA-fix count and dispatch `kgrtes:builder` with its brief
    (`Round: <k+1>`) plus `QA bugs (QA round <q>), verbatim:` and those bugs' `### Q<n>`
    sections from the report. Then Review again (`Round: <r+1>`; this review does not
    count against the review cap, but its CHANGES REQUIRED does), then QA again with
    `Round: <q+1>`.

### 4. Approve and join
1. `<copies> approve T<n> <sha> <sha> …` with every commit you had checked: the builder's (one
   per round, all reviewed) and QA's. It refuses when the copy holds any other commit: have
   that one reviewed, never just add it to the list.
2. Progress row: Builder `DONE`, Commit `<builder's sha>` (or `none`), Review `APPROVED`,
   QA `PASS…` or `N/A`, Rounds `<review fix rounds>/<QA fix rounds>`.
3. When this packet and every packet before it in dispatch order are approved, join them:
   `<copies> join T<a> T<b> …`, in dispatch order. It merges the reviewed commits and
   checks that every changed file is byte for byte the reviewed one. Never merge by hand.
4. It refuses with `run refresh T<n> …` when two packets changed one file differently, or
   when a packet below this one got a later fix. Run that command, review the packet again
   (`Round: <r+1>`, not counted), rerun its specs yourself (check 4), then approve and join. When
   `refresh` reports a conflict, the builder resolves it in a fix round: `git merge --no-ff` of the
   branch in the message, inside the packet's Files; the reviewer then reviews that merge commit.

Keep the copies until Ship is done: a failure there goes back to its packet.

When every packet is joined, set Build/Review/Test to `DONE` and read `ship.md`.
