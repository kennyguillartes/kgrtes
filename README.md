# kenny-plugins

Install Kgrtes from a terminal, then restart Claude Code
([requirements and other ways to install](#install-once-per-machine)):

```bash
claude plugin install kgrtes --marketplace kennyguillartes/kgrtes
```

> [!WARNING]
> **Install [Node.js 18 or newer](https://nodejs.org) first.** Kgrtes's safety check runs on it.
> Without Node.js, Claude Code refuses every command and file edit, in all your projects, until you
> install Node.js or turn Kgrtes off. To check, run `node --version`.

Two Claude Code plugins live in this repo:

| Plugin | Status | What it is |
|---|---|---|
| **`kgrtes`** | current | A multi-role sprint: Think → Plan → Build → Review → Test → Ship → Reflect. One background agent per step, each with its own rulebook, plus a QA engineer that drives a real browser. |
| `handoff-workflow` | legacy | The original lead-engineer → builder workflow. Unchanged, and kept until projects that are mid-build on it have switched. See [Legacy](#legacy-handoff-workflow). |

# Kgrtes

You start a sprint once, in your own words. Kgrtes runs it to an open pull request (or, if
you choose so, publishes each finished group) and a retro, and stops for you only on a **security risk** or an **uncertainty in the plan**.

| Step | Agent | Model | What happens |
|---|---|---|---|
| Think | main session, with you | your session's | Brainstorm to a design you approve (`superpowers:brainstorming`, grounded by the lead engineer's survey of the codebase). |
| Plan | `lead-engineer` | your session's | Turns the design into an Engineering Handoff Document with task packets. Every fact is tagged `VERIFIED` / `ASSUMED` / `UNKNOWN`. |
| Build | `builder` | Sonnet | Implements one packet, exactly as written. Several builders work side by side. |
| Review | `reviewer` | your session's | Reviews each packet against the handoff. Up to 2 fix rounds. |
| Test | `qa-engineer` | Sonnet | Opens the app in a guarded browser, clicks through the flows the packet changed, reports bugs with reproduction steps, and writes Playwright regression tests. |
| Ship | `release-engineer` | Sonnet | Runs the full test suite, checks the changes for secrets, pushes the sprint branch and opens a PR. Never merges. |
| Reflect | `retro` | Sonnet | Writes a retro to the project log and adds lasting lessons to the project's hazard list. |

A packet is accepted only when Review **and** Test both pass. Packets are built and reviewed
side by side, up to four at once, each in its own copy of the project with its own port. The main session only
coordinates: it dispatches each step agent in the background, and checks every report
against evidence (git, files, re-run tests) before accepting it.

## Commands

| Command | What it does |
|---|---|
| `/kgrtes:sprint <what you want>` | Start a sprint. With no argument, resume the sprint that is in progress. |
| `/qa [what to test]` | Run the QA engineer on demand. `/kgrtes:qa` is the full name, for when another plugin also has a `/qa`. |
| `/kgrtes:leadengineer` | Turn this session into the lead engineer (planning, design questions, reviews). |
| `/kgrtes:builder` | Turn this session into the builder. For a hard guarantee (Sonnet, file and shell tools only), start it as `claude --agent kgrtes:builder`. |

Only you can start a sprint or `/qa`; Claude never starts them on its own.

## Requirements

- **Node.js 18+ with `npx`**, **git**, and **Google Chrome**. (Publishing groups needs git 2.38+.) Kgrtes runs its own copy of the
  Playwright browser (`@playwright/mcp`, pinned to 0.0.84). The first run downloads it.
- **GitHub CLI** (`gh`), signed in, for the Ship step. (Cloud sessions have it set up.)
- The **superpowers** plugin (`superpowers@claude-plugins-official`) is recommended for the
  Think step. Without it, Kgrtes uses a simpler built-in brainstorm.
- The project under test needs `@playwright/test`. If it has none, the lead engineer adds a
  setup packet at the start of the first sprint. `/qa` on a project without it only
  explores and reports.

## Install (once per machine)

Install [Node.js 18+](https://nodejs.org), git and Google Chrome first (without Node.js, Claude
Code can't run commands or edit files while Kgrtes is on). Then run this in a terminal:

```bash
claude plugin install kgrtes --marketplace kennyguillartes/kgrtes
```

Restart Claude Code afterwards. `/kgrtes:sprint` and `/qa` are then available.

If your version of Claude Code doesn't know `--marketplace`, update it, or run these two
commands inside Claude Code instead:

```text
/plugin marketplace add kennyguillartes/kgrtes
/plugin install kgrtes@kenny-plugins
```

For the Ship step, also install the [GitHub CLI](https://cli.github.com) and sign in once
with `gh auth login`.

To install from a local clone instead, give the path to your clone of this repo:

```text
/plugin marketplace add <path to your clone of kgrtes>
```

**Uninstall.** `claude plugin uninstall kgrtes@kenny-plugins`

**Updates.** `kgrtes` has a version number in `plugins/kgrtes/.claude-plugin/plugin.json`.
Installed copies stay on that version until the number changes, so **every change to
Kgrtes must bump it**. Then run `/plugin marketplace update kenny-plugins`.

## First sprint in a project

1. `/kgrtes:sprint <what you want>`. Answer the brainstorm, and approve the written design.
2. The lead engineer writes `.claude/engineering/PROFILE.md` on its first run. Check §3
   *Code ownership* and §9 *Hazards*. It will ask you three things for §11 *QA*:
   - **Hosts.** QA may open `localhost` by default. Name any dev or staging address you
     want it to reach; they go in `.claude/engineering/qa/allowed-hosts.txt`. Never list a
     production address.
   - **Disposable data.** Which environments hold data QA may delete or change. Until
     you say so, QA doesn't perform destructive actions anywhere, `localhost` included.
   - **Sign-in.** Whether the flows need a signed-in user.
3. **Signing in.** The first time QA meets a sign-in page, the sprint stops. A browser
   window opens at that page; you type your own password, then say "done". The session is
   saved to `~/.kgrtes/sessions/` and reused by later QA runs and by the regression tests.
   When it expires, the sprint stops and asks again. Sign-in through Google, Microsoft or
   another outside provider isn't supported.
4. After that the sprint runs on its own, and you get one report at the end: every packet
   with its review and QA result, the bugs QA found, the PR link, how long each step took, and
   anything still open.

**Side by side.** Each packet gets a git worktree in `.claude/worktrees/`. A packet that changes
the same file as an earlier one starts when the earlier one has passed review, from a copy that
contains it. Browser tests share a queue (two runs at once; `KGRTES_BROWSER_SLOTS` changes that),
and the QA agent goes through packets one at a time, because there is one browser. Approved
packets are merged in order, and every changed file is checked against the version that was
reviewed. Each packet runs a short list of tests; the full suite runs once, on the joined result.
The copies are removed at the end of the sprint.

**Asking for something in the middle.** Just type it. It is written down word for word, you get one
line on where it goes, and the running work carries on. Ask "what's still open?" at any time.

**How it ships.** The sprint asks once: **one pull request at the end** (the default), or **publish
each finished group**. Publishing pushes to your default branch, so it goes live without you
looking at it again. It happens only for the groups you said yes to, only after the full test
suite and the secret scan passed on exactly that commit, and the sprint then checks that the live
site runs the new version. The site has to show its commit ID somewhere for that; the lead
engineer plans it.

**Bugs.** A bug in what a packet changed goes back to the builder (up to 2 QA fix rounds,
then the sprint stops for you). A bug that was already there is confirmed by the reviewer,
listed in the final report as a known bug, and gets a test marked "known failing". A
security bug always stops the sprint.

## Safety: what the plugin enforces, and what it can't

Kgrtes ships a guard (a hook, `scripts/guard.mjs`) that checks tool calls before they
run. It acts only on Kgrtes's own browser and on Kgrtes agents; your own commands and
other plugins are untouched.

**Enforced by the guard**

- **The Kgrtes browser** opens only `localhost`-type addresses and the hosts in
  `allowed-hosts.txt`. If a click or redirect lands anywhere else, every further browser
  action is refused until it navigates back.
- **Session values never enter the conversation.** The browser tools that read cookies,
  local storage or request headers are refused, and so are the tools that run arbitrary
  script. Saved sign-ins can only be written to and restored from `~/.kgrtes/sessions/`.
- **The QA agent is fenced.**
  - Its shell runs only a short list of command forms: Playwright tests, npm scripts, a type
    check, and a few git commands.
  - Its file reads stay inside the project, its screenshots folder and the saved output of its own
    commands.
  - Its file writes go only to the project's e2e test folder and `.claude/engineering/qa/`.
  - It can't install packages, and it can't edit its own allowed-hosts list.
- **Pushing.** Only the release engineer may push, only as `git push -u origin <sprint
  branch>`, never to the default branch and never with force. The push is refused if the
  repository's git settings could redirect it or run code on push (a custom hooks folder
  such as husky's, a `pre-push` hook, or a URL rewrite that
  changes where the push goes). The sprint then stops, you run
  that one push yourself, and the release engineer opens the PR.
- **Publishing to the default branch** is refused too, unless you chose it. Then the coordinator
  writes a one-time permit for one exact commit, valid for an hour. The permit is refused when
  that commit holds anything outside the packets you approved. The guard lets one plain push of
  that commit through and uses the permit up.
- **`~/.kgrtes/`** (saved sign-ins and publish permits) is closed to every Kgrtes agent, except
  QA's screenshots and restoring a saved sign-in.
- **When in doubt, no.** If the guard crashes or takes too long, the command is refused. So while
  the plugin is on, Node.js must be on the machine: without it, shell commands and file edits are
  refused in every session, yours included.
- **Every Kgrtes agent** is refused merges, publishes, deploys and git-config changes.

**Limits you should know**

- **QA runs the test code it writes.** A test file can do whatever a test can do, and no
  hook can change that. The safeguards are the coordinator, which reads QA's committed
  tests and stops for you if one does more than drive the browser and check results, and
  a fixture that fails any test leaving the allowed hosts.
- **The builder, reviewer, lead engineer, release engineer and retro need a general
  shell.** For them, the push, deploy and git-config block is a safety net that catches
  the usual command forms. It is not a sandbox.
- **The checks read the text of a command or path.** They can't see what a script does
  once it runs, and they don't follow symbolic links.
- **Playwright's own "allowed origins" setting isn't used**, because its documentation
  says it is not a security boundary. The guard does that job.
- **Saved sign-ins are sensitive.** A file in `~/.kgrtes/sessions/` can act as you on that
  dev host until the session expires. Delete the file to revoke it.

## Where things live

In the project, everything is under `.claude/engineering/` (the same workspace
`handoff-workflow` uses):

```text
PROFILE.md                         verified project facts, incl. §11 QA
LOG.md                             session log and retros
specs/                             designs you approved
handoffs/<date>-<slug>.md          one Engineering Handoff Document per phase
handoffs/<date>-<slug>/T<n>.md     one file per packet
handoffs/<…>.progress.md           per-packet status: build, review, QA
sprints/<date>-<slug>.md           sprint state, your requests, known bugs, stops
sprints/<date>-<slug>.ship.md      the release engineer's Ship record
reviews/                           the reviewer's full reviews
qa/allowed-hosts.txt               hosts you named
qa/<date>-<slug>-T<n>.md           QA reports
```

The lead engineer adds `.claude/engineering/` to `.git/info/exclude` (a local-only ignore),
so architecture notes don't reach a public repo by accident. To version them on purpose,
set `commit_engineering_docs: true` in `PROFILE.md`.

During a sprint, the packets' copies and their logs are in `.claude/worktrees/`, which git
ignores. Outside every repo: `~/.kgrtes/sessions/` (saved sign-ins), `~/.kgrtes/publish/`
(one-time permits) and `~/.kgrtes/browser-output/` (screenshots).

# Legacy: handoff-workflow

`handoff-workflow` is unchanged, and it keeps working while both plugins are installed.

| Piece | Job |
|---|---|
| `/handoff-workflow:plan-phase` | Brainstorm, then the lead engineer writes the handoff, and you approve it. |
| `/handoff-workflow:build-phase` | Build → review → fix for each packet. |
| `/leadengineer`, `/builder` | Turn the session into that role. |
| `claude --agent handoff-workflow:builder` | The builder as a hard-restricted agent. |

Install it with `/plugin install handoff-workflow@kenny-plugins`. It has no version number,
so it follows this repo's commits.

## Moving a project to Kgrtes

The project files don't move: both plugins use `.claude/engineering/`.

1. Finish or pause the current build at a packet boundary.
2. `/plugin install kgrtes@kenny-plugins`, then restart the session.
3. Use the Kgrtes commands:

   | With handoff-workflow | With Kgrtes |
   |---|---|
   | `/handoff-workflow:plan-phase`, then `/handoff-workflow:build-phase` | `/kgrtes:sprint` |
   | — | `/qa` |
   | `/leadengineer` | `/kgrtes:leadengineer` |
   | `/builder` | `/kgrtes:builder` |
   | `claude --agent handoff-workflow:builder` | `claude --agent kgrtes:builder` |

   While both plugins are enabled, the short `/leadengineer` and `/builder` exist in both,
   so type the `kgrtes:` forms. Disable `handoff-workflow` in `/plugin` to remove the
   ambiguity.
4. On its first run, the Kgrtes lead engineer adds §11 *QA* to `PROFILE.md` and asks you
   its three questions. Handoffs written by `handoff-workflow` have no QA field, so on
   those `/qa` works out the flows from each packet's goal and acceptance criteria.

`/qa` also works on a project that is still on `handoff-workflow`: install `kgrtes`
alongside it, and run `/qa Handoff: <path>. Packet: T<n>.`

# Repo layout

```text
.claude-plugin/marketplace.json     marketplace "kenny-plugins"
plugins/kgrtes/
  .claude-plugin/plugin.json        name, version
  .mcp.json                         the Kgrtes browser server
  hooks/hooks.json                  runs the guard and the timing
  scripts/browser-server.mjs        starts the pinned Playwright MCP
  scripts/guard.mjs, scripts/lib/   the guard and its rules
  scripts/copies.mjs                one copy per packet: make, run, approve, join
  scripts/publish.mjs               publish permits and the live check
  scripts/timing.mjs                how long each step took, for the final report
  templates/playwright/             test setup the first sprint adds to a project
  agents/                           lead-engineer, builder, reviewer, qa-engineer,
                                    release-engineer, retro
  skills/sprint/                    the coordinator, one file per step
  skills/qa/                        /qa and the sign-in step
  skills/leadengineer/, skills/builder/
plugins/handoff-workflow/           legacy plugin
tests/kgrtes/                       plugin tests (not shipped)
.github/workflows/kgrtes.yml        runs them on Windows, macOS and Linux
docs/superpowers/                   Kgrtes design and build plan
```

After any edit, validate and test:

```bash
claude plugin validate . && claude plugin validate ./plugins/kgrtes
```

```bash
node --test "tests/kgrtes/*.test.mjs"
```

```bash
node tests/kgrtes/smoke-browser-tools.mjs
```

# License

[MIT](LICENSE)
