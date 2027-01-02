# Step 7: Reflect

Set the Reflect row to `in progress`, then dispatch `kgrtes:retro`:

```text
Reflect. Sprint: <sprint path>.
```

`BLOCKED` → re-dispatch once after fixing what it names (usually a missing record path in
the sprint file); a second `BLOCKED` → uncertainty stop.

## Evidence check

- `.claude/engineering/LOG.md` ends with an entry whose heading starts
  `## <today> — Sprint retro:`.
- Every line the retro reports adding to PROFILE section 9 is there and carries
  `[LESSON <today>]`; `git diff` shows no change to PROFILE.md outside section 9 (when
  PROFILE.md is tracked) — otherwise compare with the section text you read before.

Set Reflect to `DONE`, stop any app still running (sprint SKILL.md, "The app"), remove the
copies (`copies.mjs remove all`; it refuses when work isn't joined: tell the owner), and set the
sprint Status to `DONE`.

## Final report to the owner (spec §4)

One message, plain words, the important thing first:
1. **PR:** the link. It is open, not merged and not deployed; merging is yours.
2. **Packets:** a table — packet, title, commit, review result, QA result, fix rounds
   (review/QA).
3. **Bugs QA found and how they were fixed:** ID, packet, severity, one line each, and the
   round that fixed it.
4. **Known bugs:** from the Known bugs table, with their `KNOWN BUG` tests.
5. **Your requests:** each row of the Requests table with what became of it.
6. **Still open:** requests marked `later`, NON-BLOCKING questions deferred during Plan, follow-ups from reviews,
   anything else unresolved.
7. **Lessons** added to PROFILE section 9, and the retro's LOG.md entry.
8. **Time:** the output of `node "<plugin root>/scripts/timing.mjs" report <sprint path>`, as it is,
   and one sentence on what took longest. The plugin measures it; never estimate times yourself.
