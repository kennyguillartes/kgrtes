---
name: build-phase
description: Execute a READY Engineering Handoff Document packet by packet — the builder agent implements each packet, the lead-engineer agent reviews it, and fixes loop until approved. Use only when the owner asks to build or run a handoff.
argument-hint: "[handoff path] [packet IDs, e.g. T2 T3]"
disable-model-invocation: true
---

# Build a phase

You are the **orchestrator**. `handoff-workflow:builder` implements packets;
`handoff-workflow:lead-engineer` reviews them. You dispatch, check, and record. You do
not write product code yourself and you do not edit the handoff.

Arguments: $ARGUMENTS

## 1. Load the handoff

- Use the path given, or the newest `.claude/engineering/handoffs/*.md` that does not end
  in `.progress.md`. If none exists, tell the owner to run `/handoff-workflow:plan-phase`.
- Read its header and sections 0 and 9. If Status is not `READY`, stop and say why.
- Packets to run: those named in the arguments, otherwise all packets in the dispatch
  order. Skip packets already marked `APPROVED` in the progress file (resume support).

## 2. Confirm once with the owner

Show: the handoff, the working branch, the packets to run in order, and that the builder
will **commit locally to that branch and never push**. List every step marked
`REQUIRES OWNER CONFIRMATION`. Ask for a go-ahead.

Then prepare the branch: if the current branch is not the handoff's **Branch**, and the
working tree is clean, switch to it (create it from the handoff's base if it doesn't
exist). If the tree is dirty, stop and ask the owner.

## 3. Progress file

Keep `<handoff>.progress.md` next to the handoff:

```markdown
| Packet | Builder | Commit | Review | Rounds | Notes |
|---|---|---|---|---|---|
| T1 | DONE | abc1234 | APPROVED | 1 | |
```

Update it after every dispatch.

## 4. Loop, one packet at a time, in dispatch order

Run packets sequentially. Packets marked `∥` may run in parallel only if the owner asks,
and then each builder must use `isolation: "worktree"`.

For each packet:

a. **Owner-gated steps.** If the packet contains `REQUIRES OWNER CONFIRMATION`, pause.
   Show those steps and ask the owner whether to do them themselves or approve them
   now. The builder never runs them.

b. **Build.** Dispatch `handoff-workflow:builder` with:
   `Handoff: <path>. Packet: T<n>. Completed packets: <list with commit shas>.`
   Add nothing else — the packet must stand on its own.

c. **Check the report yourself.** Don't trust it blindly:
   - `git log -1 --oneline` matches the packet's commit message (when it commits).
   - `git show --name-only --format= HEAD` lists only the packet's Files.
   A mismatch counts as `FAILED`.

d. **Act on the status:**
   - `DONE` → dispatch `handoff-workflow:lead-engineer` with
     `Mode: B (review). Handoff: <path>. Packet: T<n>. Commit: <sha>.`
     - `APPROVE` → record and continue.
     - `CHANGES REQUIRED` → dispatch the builder again with the packet ID and the
       "Must fix" list verbatim, then review again. Allow at most **2** fix rounds;
       after that, stop and show the owner the findings.
     - `ESCALATE` → stop. The handoff itself needs to change: send the reviewer's
       explanation to the lead engineer in `Mode: A (revision)`, relay any questions to
       the owner, and resume only once the handoff is `READY` again.
   - `BLOCKED` → if the blocker is a spec problem (wrong path, ambiguous step, missing
     detail), send it to the lead engineer in `Mode: A (revision)`. If it needs an owner
     decision, ask the owner. Then re-dispatch the packet.
   - `FAILED` → send the builder's full report to the lead engineer in `Mode: A
     (revision)` and follow its result. Never retry an unchanged packet more than once.

## 5. Finish

Report a table of every packet: status, commit, review verdict, rounds. Include
anything still open (follow-ups, NON-BLOCKING unknowns). Ask the owner whether to push
or open a PR; never push or open one without a yes.

## Rules

- Never modify product code yourself, even to "just fix" a one-liner — send it through
  the builder so it gets reviewed.
- Never mark a packet APPROVED without a lead-engineer `APPROVE` verdict.
- Never skip the owner confirmation in step 2 or for owner-gated steps.
