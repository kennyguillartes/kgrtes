# Step 1: Think

Think stays in this conversation, because it is a conversation with the owner. It ends
when the owner approves the written design: the sprint's one routine sign-off. The owner
brings the intent and the lead engineer brings verified technical facts; you connect the
two and never answer the lead engineer's questions for the owner.

Set the Think row to `in progress`.

## Brainstorm

Invoke the `superpowers:brainstorming` skill and follow it, with the overrides below
(they take precedence over its defaults). If it is not available, follow the **Fallback
brainstorm** at the end of this file.

**a. Recon (lead engineer).** Once the owner has described the idea well enough to name
its area (usually after their first or second answer), say in one line that the lead
engineer is surveying the codebase, and dispatch `kgrtes:lead-engineer` in the
background with:

```text
Mode: R (recon). Date: <today>. Owner's idea so far, verbatim: "<their words>"
```

Keep the conversation going while it runs. Use its verified facts, constraints, reusable
patterns and option trade-offs to ground the "how it gets made" choices; bring the owner
only what changes their decisions, in plain words. Dispatch recon again when the idea
moves to an area the first recon didn't cover. Starting the sprint is the owner's consent
to recon.

**b. Spec location.** Write the design to
`.claude/engineering/specs/<today>-<topic>-design.md`. Not to `docs/superpowers/specs/`,
and not committed, unless PROFILE.md contains `commit_engineering_docs: true`.

**c. Spec check = lead engineer.** For the brainstorming skill's builder check,
dispatch `kgrtes:lead-engineer` in the background with:

```text
Mode: S (spec check). Design: <spec path>.
```

Sort what it returns into the skill's three piles (answered already / minor / the
owner's). Anything it marks as **conflicting with a verified fact** always goes in the
owner's pile.

**d. QA in the design.** Ask the owner, in the brainstorm, which screens and flows the
change touches and what values they expect to see there (units, ranges, formats). Those
become the packets' QA fields.

**e. Size.** A quick, clear task: say so and suggest doing it directly; end the sprint
(Status `DONE`, a note "not a sprint") unless the owner wants the full sprint. A small
change: recommend a short handoff (one or two packets). A project: continue.

**f. End.** Think ends when the owner approves the written design. Do **not** invoke
`superpowers:writing-plans`: the lead engineer's handoff is the plan. Record the spec
path in the sprint header and set Think to `DONE`, then read `plan.md`.

## Fallback brainstorm (only if `superpowers:brainstorming` is unavailable)

1. Ask one open question per message, about a real moment or a concrete picture of the
   need. Don't give lists of example answers.
2. Cover over the conversation: what it is and why now; what success looks like; goals,
   non-goals and anti-goals; what exists today; constraints; which "how it gets made"
   choices the owner wants to make versus hand to the lead engineer; the screens and the
   expected values QA should check.
3. Run the recon in a. After each part becomes clear, play it back in 200–300 words,
   marking your guesses as guesses, and ask what's wrong or missing.
4. Write the design (intent, goals, non-goals, anti-goals, constraints, decided parts,
   what is left to the lead engineer) to the location in b. Run the spec check in c,
   then get the owner's approval.
