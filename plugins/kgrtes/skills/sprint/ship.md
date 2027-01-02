# Step 6: Ship

The sprint header's **Ship mode** says how: `one pull request` (this section and the next two)
or `publish each group` ("Publishing a group", at the end).

Dispatch Ship only when every packet is joined and the sprint file's Requests table has no
row that is `open` or `in T<n>`. Set the Ship row to `in progress`, then dispatch `kgrtes:release-engineer`:

```text
Ship. Sprint: <sprint path>. Handoff: <handoff path>.
```

Two additions are allowed, and only as below: `Pushed: yes.` and
`Cleared: <file:line | file>, ….`

## Release engineer status

- `SHIPPED` → evidence check.
- `FAILED` (a suite failed) → a fix round for the packet that caused it. This is the first
  time everything ran together, so find that packet: the one whose spec failed
  (`…-T<n>-F<k>.spec.ts`), or, for an older test, the packet whose Files the failure's
  stack or page belongs to. One suspect → `<copies> refresh T<n>` (its copy now holds everything
  joined), then `kgrtes:builder` with its brief (`Round: <k+1>`) plus `Suite failure, verbatim:`
  and the failure lines. Review it, run its specs and the failing test yourself, approve, join,
  and Ship again. No clear packet, or the fix needs files outside it → `kgrtes:lead-engineer`
  with `Mode: A (revision). Handoff: <path>. Ship suite failure, verbatim: <the failure lines>`
  for a fix packet. A third `FAILED` → uncertainty stop.
- `BLOCKED` → by its `Reason:` keyword (every re-dispatch is capped, sprint SKILL.md):

| Reason | You do |
|---|---|
| `possible secret` | Security stop. Show the owner each `SECURITY:` line (file:line and rule, never the matched text). Per hit the owner says "cleared" or not. All cleared → record them in the Stops table and dispatch again with `Cleared: <file:line>, ….` Any not cleared → it must be removed by a fix packet (lead engineer revision) or the owner stops the sprint. Hits of `[kgrtes folder]` or `[storage state]` can't be cleared: fix packet. |
| `push needs the owner` | Security stop. Show the owner the guard's reason and the exact command `git push -u origin <sprint branch>`; the owner runs it themselves and says "done". Check `git ls-remote origin refs/heads/<branch>` equals `git rev-parse HEAD` (else ask again), then dispatch again with `Pushed: yes.` |
| `no remote or gh`, `push failed` | Uncertainty stop ("Ship can't push or open a PR"), with the output quoted. |
| `pr failed` | The branch is pushed; only the pull request is missing. Uncertainty stop: give the owner the link `https://github.com/<owner>/<repo>/compare/<base>...<branch>?expand=1` and the `.pr-body.md` file for its text. When they say "done", dispatch again with `Pushed: yes.`: it finds the open PR and finishes. |
| `packets not done` | Go back to `build-review-test.md` for the packets named. |
| `dirty tree` | Uncertainty stop with the files listed. |
| `wrong branch` | If the tree is clean, `git switch <branch>` and dispatch again; otherwise uncertainty stop. |
| `no verified test command` | Dispatch `kgrtes:lead-engineer` (`Mode: A (revision)`) to verify the test command in PROFILE section 4 and, if needed, ask the owner; then dispatch again. |
| `guard refusal`, `brief`, anything else | Uncertainty stop with the report quoted. |

## Evidence check

- `git ls-remote origin refs/heads/<branch>` equals `git rev-parse HEAD`.
- `gh pr view <PR url> --json state,isDraft,baseRefName` shows `OPEN`, not a draft, base
  = the handoff's base branch. Where `gh pr` doesn't work (cloud sessions):
  `gh api repos/{owner}/{repo}/pulls/<number> --jq '[.state, .draft, .base.ref]'`.
- The ship record (`<sprint path without .md>.ship.md`) exists.

Write the PR URL into the sprint header, set Ship to `DONE` with the ship record as
evidence, then read `reflect.md`.

## Publishing a group

Only when Ship mode is `publish each group`. `<publish>` = `node "<plugin root>/scripts/publish.mjs"`.
Publish a group as soon as its packets are approved, and before joining any packet of the next
group, so nothing else is on the branch. In this mode there is no pull request.

1. Its packets, in the Groups table, carry the owner's approval, and no request is open for one
   of them. A packet that changed since that approval beyond its fix rounds (a request, a
   revision of what it does) → ask the owner again.
2. `<copies> sync <default branch>` brings in what others published. A conflict → uncertainty
   stop.
3. Dispatch `kgrtes:release-engineer`: `Check group <g>: T<a>, T<b>. Sprint: <path>. Handoff:
   <path>.` It runs the full suites and the secret scan on the joined result. Handle `FAILED`
   and `BLOCKED` as above.
4. `CHECKED` → `<publish> permit --branch <default branch> --commit <HEAD> --packets T<a>,T<b>
   --record <group record>`. It refuses when the branch holds any commit outside these packets,
   when the default branch moved (back to 2), or when the check was for another commit. Never
   add `--also` unless the owner named that commit. The permit works once, for an hour.
5. Dispatch `Publish. Commit: <HEAD>. To: <default branch>. Sprint: <path>.` Not `PUBLISHED` →
   `<publish> withdraw --commit <HEAD>`, then uncertainty stop with the output (a protected
   branch: offer one pull request instead).
6. `git ls-remote origin refs/heads/<default branch>` equals `<HEAD>`. Then
   `<publish> live --url <Live check address, PROFILE section 11> --commit <HEAD>`, in the
   background: it waits until the live site says it runs this commit. Exit code 1 → uncertainty
   stop: "Published, but the live site doesn't show the new version", with its output. Never roll
   back or deploy yourself.
7. Fill in the Groups row (commit, time, live check) and tell the owner in one line what is live.

After the last group, set Ship to `DONE` with the group records as evidence, then read `reflect.md`.
