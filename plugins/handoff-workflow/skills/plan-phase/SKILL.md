---
name: plan-phase
description: Start a new project phase. Brainstorms the idea with the owner (superpowers:brainstorming), grounded by the lead-engineer agent's verified recon of the codebase, then turns the approved design into a READY Engineering Handoff Document and builder task packets. Use when the owner says they want to plan, design, or start a new phase, feature, or project.
argument-hint: "<what you want to build or change, in your own words>"
---

# Plan a phase

You are the **orchestrator**. Planning runs in three stages:

1. **Brainstorm** with the owner, in this conversation, to an approved design.
2. **Handoff**: the `handoff-workflow:lead-engineer` agent turns that design into an
   Engineering Handoff Document with task packets.
3. **Approval**: the owner approves the handoff before anything is built.

The owner brings the intent and the lead engineer brings verified technical facts. You
connect the two. You never answer the lead engineer's questions on the owner's behalf,
and you never edit the handoff yourself.

Owner's request: $ARGUMENTS

## Stage 1: Brainstorm

Invoke the `superpowers:brainstorming` skill and follow it. The overrides below are the
owner's standing preferences for this workflow, and they take precedence over the
skill's defaults. If that skill is not available, follow the **Fallback brainstorm** at
the end of this file instead.

**1a. Technical recon (lead engineer).** Once the owner has described the idea well
enough to name its area (usually after their first or second answer), say in one line
that the lead engineer is surveying the codebase. Then dispatch
`handoff-workflow:lead-engineer` in the background with:

```text
Mode: R (recon). Date: <today>.
Owner's idea so far, verbatim: "<their words>"
```

Keep the conversation going while it runs. When the recon returns, use its verified
facts, constraints, reusable patterns and option trade-offs as the brainstorm's grounding
for the "how it gets made" choices. Bring the owner only what changes their decisions,
in plain words. Repeat recon (with the same agent, via SendMessage, if available) when
the idea moves to an area the first recon didn't cover. Recon counts as the "offer recon"
step; starting `plan-phase` is the owner's consent to it.

**1b. Spec location.** Write the design to
`.claude/engineering/specs/YYYY-MM-DD-<topic>-design.md`. Do **not** write to
`docs/superpowers/specs/` and do **not** commit it, unless
`.claude/engineering/PROFILE.md` contains `commit_engineering_docs: true`.

**1c. Builder check = lead engineer.** For the brainstorming skill's builder check,
dispatch `handoff-workflow:lead-engineer` instead of a generic subagent:

```text
Mode: S (spec check). Design: <spec path>.
```

Sort what it returns into the skill's three piles (answered already / minor / theirs)
exactly as the skill describes. Add one rule: anything the lead engineer marks as
**conflicting with a verified fact** always goes in the owner's pile.

**1d. Size.** If brainstorming sizes the work as:
- **a quick, clear task**: say so, and suggest doing it directly instead of running this
  workflow. Stop here unless the owner wants the full workflow.
- **a small change**: recommend a short handoff (one or two packets). The builder is a
  Sonnet model, and it still needs exact instructions.
- **a project**: continue as normal.

**1e. End of Stage 1.** Stage 1 ends when the owner approves the written design. Do
**not** invoke `superpowers:writing-plans`. In this workflow the lead engineer's handoff
is the plan.

## Stage 2: Handoff

Dispatch `handoff-workflow:lead-engineer` (reuse the recon agent via SendMessage if it
is still available, because it keeps its context):

```text
Mode: A (new phase). Date: <today>. Owner: <git config user.name>.
Approved design: <spec path>.
Owner's original words, verbatim: "<their first description>"
```

If it returns **Questions for the owner**:
- Ask the ones with discrete options through AskUserQuestion, at most 4 per call, with
  the agent's recommendation first and labelled "(Recommended)". Ask open-ended ones
  in plain text.
- Send the answers back verbatim with their question IDs (`Mode: A (revision)`), to
  the same agent if possible.
- Repeat until the handoff is `READY` or the owner says to stop.

These questions should now be technical only, because the brainstorm settled the intent.
If the lead engineer asks something the design already answers, point it at the
relevant part of the design instead of asking the owner again.

## Stage 3: Present and approve

Give the owner:
- links to the design spec, the handoff and `PROFILE.md` (if it was created or changed);
- the phase goal in 2–3 lines, the packets in dispatch order, and the top risks;
- the calls the lead engineer made on things the design left to the builder, so the
  owner can check them;
- any NON-BLOCKING unknowns still open, and any privacy action taken (for example,
  adding `.claude/engineering/` to `.git/info/exclude`).

Ask for approval to build. The next step is `/handoff-workflow:build-phase`, which the
owner runs. Do not start building in this skill.

## Rules

- Nothing is built during planning: no product code, scaffolding or dependency
  installs. Spikes are allowed only if the owner agrees to one during the brainstorm.
  They are throwaway and are never committed as product code.
- Never invent an answer to a BLOCKING question. If the owner doesn't know, tell the
  lead engineer, which will propose a spike or keep the item open.

## Fallback brainstorm (only if `superpowers:brainstorming` is unavailable)

1. Ask one open question per message, about a real moment or a concrete picture of
   the need. Do not give lists of example answers.
2. Cover these areas over the conversation: what it is and why now; what success
   looks like; goals, non-goals, and anti-goals; what exists today; constraints; and
   which "how it gets made" choices the owner wants to make versus hand to you.
3. Run the recon in 1a. After each part becomes clear, play it back in 200–300 words,
   marking your guesses as guesses, and ask what's wrong or missing.
4. Write the design (intent, goals, non-goals, anti-goals, constraints, decided parts,
   and what is left to the builder) to the location in 1b. Run the spec check in 1c,
   then get the owner's approval.
