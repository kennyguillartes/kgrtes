# Step 2: Plan

The lead engineer turns the approved design into an Engineering Handoff Document. A
`READY` handoff goes straight to Build: the owner does **not** approve it. The owner is asked only about BLOCKING items and, once per project,
the QA questions below.

Set the Plan row to `in progress`.

## 1. Dispatch

Dispatch `kgrtes:lead-engineer` in the background with:

```text
Mode: A (new phase). Date: <today>. Owner: <git config user.name>. Approved design: <spec path>. Owner's original words, verbatim: "<sprint file's Owner's words>". Ship mode: <one pull request | publish each group>
```

## 2. Questions for the owner

If the report has **Questions for the owner**:
- Ask the owner every question marked BLOCKING, and the PROFILE section 11 questions
  (disposable data, base URLs, extra hosts) when they are asked for the first time in
  this project. Use AskUserQuestion for discrete options (at most 4 per call, the
  agent's recommendation first, labelled "(Recommended)"); plain text for open ones.
- NON-BLOCKING questions: don't ask. Record them in the Stops table with answer
  `deferred (non-blocking)` and include them in the final report.
- If a question is already answered by the design, don't ask: point the lead engineer
  at that part of the design.
- Record each asked question in the Stops table (kind: Uncertainty) with the owner's
  answer, then dispatch `kgrtes:lead-engineer` again with:

```text
Mode: A (revision). Handoff: <path>. Owner's answers, verbatim: <Q-id>: "<answer>"; …
```

Repeat until the handoff is `READY` or the owner says to stop (Status `STOPPED: owner`).
Hosts are written by the lead engineer exactly as the owner named them; never add one
yourself.

## 3. Evidence check

- The handoff file exists. Sections 0–9 are present. Every packet of the section 9 table has
  its file, `<handoff path without .md>/T<n>.md`.
- Every packet has Goal, Depends on, Files, Do not touch, Steps, Acceptance criteria,
  Verify with, Stop and report if, **QA** (flows or `N/A — <reason>`), Commit message.
- No packet's Verify with runs the whole browser suite (`npx playwright test` with no file or
  `-g`, or a script that does the same).
- Status is `READY` (or the BLOCKING questions are listed, and you are in section 2).
- If any packet has QA flows: handoff section 6.3 is filled, and PROFILE.md has an
  `e2e_dir:` line.

A failure is `FAILED`: re-dispatch once (sprint SKILL.md), then stop.

## 4. Before Build

- Write the handoff path and its Branch into the sprint header. Create the progress file
  (`<handoff path without .md>.progress.md`) if missing:

  ```markdown
  | Packet | Builder | Commit | Review | QA | Rounds (review/QA) | Notes |
  |---|---|---|---|---|---|---|
  | T1 | pending | | | | 0/0 | |
  ```
- Branch: if the current branch is not the handoff's Branch and the tree is clean,
  switch to it (`git switch <branch>`, or `git switch -c <branch> <base>` when it doesn't
  exist). A dirty tree → uncertainty stop.
- Ship mode `publish each group`: PROFILE section 11 has a verified `Live check` line. Copy the
  handoff's groups into the sprint file's Groups table, show them to the owner in plain words and
  record a yes per group. Commits already on the branch that belong to no packet (the spec, for
  example: `git log --oneline origin/<default branch>..HEAD`) are named in the same question; with
  the owner's yes they go in the first permit's `--also`.
- If any packet has a step marked `REQUIRES OWNER CONFIRMATION`, list those steps for the
  owner now. Per step the owner picks: they do it themselves (and say "done" before that
  packet is built), or they tell you to run it; you then run exactly that step after
  their explicit yes, when its packet comes up (sprint SKILL.md). Record each choice in
  the Stops table. These are the only owner gates before Build.

Set Plan to `DONE`, then read `build-review-test.md`.
