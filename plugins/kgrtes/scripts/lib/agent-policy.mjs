// Guard policy for Kgrtes agents (PreToolUse). Node built-ins only.
//
// Two kinds of rule, with different strength:
//
//  * QA engineer: ALLOW-LISTS. Its shell may only run a short list of exact
//    command forms, its Read/Grep/Glob may only touch the project,
//    ~/.kgrtes/browser-output and its own saved command output, and its Write/Edit may only touch the e2e folder
//    and .claude/engineering/qa/. Anything else is refused. This is the part
//    that can be relied on, because it enumerates what is permitted instead of
//    guessing at what is dangerous.
//
//  * Every other Kgrtes role (and a second layer under QA): a DENY-LIST over
//    shell text for pushes, git config changes, merges, publishes and deploys.
//    This is defence in depth, NOT a sandbox. Their Bash is otherwise
//    unrestricted, and a deny-list over shell text can always be got around.
//
// Known limits (say so in the README):
//  * Everything here is lexical. It cannot see shell variables, command
//    substitution, `eval`, string concatenation in a one-liner, symlinks or
//    junctions, or what a script does once it runs.
//  * QA can still write a spec file (allowed: it is inside the e2e folder) and
//    run it with `npx playwright test`. That code runs with the user's full
//    rights and no hook can see inside it. Review QA's diff before re-running
//    its specs outside the guard.
//  * `npm run <script>` runs whatever the script says; `npm run deploy` is out
//    of reach of a lexical guard.
//  * The other roles' Bash is unrestricted apart from the deny-list above.
import { tmpdir } from 'node:os';
import { win32, posix } from 'node:path';
import { kgrtesHome, sessionsDir, browserOutputDir, isInside } from './paths.mjs';
import { loadAllowedHosts, isUrlAllowed } from './hosts.mjs';
import { readE2eDir, defaultBranch, effectivePushUrl, pushConfigProblem } from './project.mjs';
import { usePermit } from './permit.mjs';
import { refsKgrtesPrivate } from './private.mjs';

export const ROLES = ['lead-engineer', 'builder', 'reviewer', 'qa-engineer', 'release-engineer', 'retro'];

const deny = (reason) => ({ allow: false, reason });
const ALLOW = { allow: true };

// The agent_type of a plugin agent is `<plugin>:<name>` in some form. The role
// is the last `:` segment; it counts when there is nothing else (a bare role)
// or when one of the other segments is `kgrtes`. Case-insensitive.
export function kgrtesRole(agentType) {
  if (typeof agentType !== 'string') return null;
  const parts = agentType.split(':').map((s) => s.trim().toLowerCase());
  const role = parts[parts.length - 1];
  if (!ROLES.includes(role)) return null;
  if (parts.length === 1) return role;
  return parts.slice(0, -1).includes('kgrtes') ? role : null;
}

function pathApi(ctx) {
  return ctx.platform === 'win32' ? win32 : posix;
}

// ------------------------------------------------- shell text (deny-list layer)

// Three readings of the command with quoting and escape characters removed, so
// `g"i"t push`, `g\it push` and `C:\Program Files\Git\cmd\git.exe push` all
// show their real words. Backslash-newline (line continuation) becomes a space.
function variants(command) {
  const joined = command.replace(/[\\`^]\r?\n/g, ' ');
  const base = joined.replace(/['"`^]/g, '').replace(/(?<!\d)\d*>&\d+/g, ' ');
  // A backtick is an escape in PowerShell, but in sh what it wraps is a command.
  const substituted = blankLiterals(joined).replace(/`/g, '\n').replace(/['"^]/g, '');
  const all = [base.replace(/\\/g, '/'), base.replace(/\\/g, ''), substituted];
  // `repos/{owner}/{repo}/…` and `git {push,x}`: braces that don't end a command.
  if (/\{[^\s{}]*\}/.test(base)) all.push(base.replace(/[{}]/g, ' '));
  return [...new Set(all)];
}

// Text the shell itself never runs: single-quoted strings and the bodies of here-documents
// with a quoted name. A backtick in there is only a character (Markdown, mostly). Used for
// the backtick reading alone, and not when another program could run that text.
const RUNS_TEXT_RE = /\b(?:sh|bash|zsh|dash|ksh|eval|ssh|source|su|xargs|parallel|cmd|pwsh|powershell|iex|Invoke-Expression|trap)\b|^\s*\.\s|\$'|\(\(|[‘’‚‛]/i;
function blankLiterals(text) {
  if (!text.includes('`') || RUNS_TEXT_RE.test(text)) return text;
  let out = '';
  let double = false;
  let heredoc = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      out += c + (text[++i] ?? '');
    } else if (double) {
      if (c === '"') double = false;
      out += c;
    } else if (c === '"') {
      double = true;
      out += c;
    } else if (c === '#') {
      return text; // perhaps a comment, whose quotes would not count
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return text;
      out += '_';
      i = end;
    } else if (c === '<' && text[i + 1] === '<') {
      const m = /^<<-?[ \t]*(['"])([A-Za-z_]\w{0,60})\1/.exec(text.slice(i, i + 80));
      if (!m || heredoc) return text;
      heredoc = m[2];
      i += m[0].length - 1;
    } else if (c === '\n' && heredoc) {
      const end = new RegExp(`^[ \\t]*${heredoc}[ \\t]*\\r?$`, 'm').exec(text.slice(i + 1));
      if (!end) return text;
      out += '\n';
      i += end.index + end[0].length;
      heredoc = null;
    } else {
      out += c;
    }
  }
  return double ? text : out;
}

function splitSegments(text) {
  return text
    .split(/&&|\|\||\$\(|[;|&\n\r(){}]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

// Zero or more option tokens, each with optional `=value` and loose values:
// `-C dir`, `--git-dir /x`, `-c a=b`, `--no-pager`.
// (The option name starts with a word character so `--x` has one parse, not two.)
// Bounded (12 options of up to 6 values): unbounded is quadratic when a hostile
// command repeats `git` thousands of times, and the hook has a 10 s timeout.
const OPTS = String.raw`(?:\s+-{1,2}\w[\w-]*(?:=\S+)?(?:\s+[^\s-]\S*){0,6}){0,12}`;
const rx = (src) => new RegExp(src, 'i');

const GIT = String.raw`\bgit(?:\.exe)?\b`;
const GIT_RE = rx(GIT);
const GH = String.raw`\bgh(?:\.exe)?\b` + OPTS;

// A pushable branch name: plain, not a refspec, not protected.
function branchProblem(branch, protectedNames) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)) return 'is not a plain branch name';
  if (/(?:^|\/)\.|\.\.|\/\/|\/$|\.lock$/.test(branch)) return 'is not a valid branch name';
  if (/^(?:refs|heads|tags|remotes)\//i.test(branch)) return 'is a full ref name';
  if (protectedNames.includes(branch.toLowerCase())) return 'is a protected branch';
  return null;
}

// Stable start of every refusal that only the owner can clear (the repository
// reroutes pushes, or the check could not run). Rulebooks branch on it.
const OWNER_PUSH = 'push needs the owner: ';

// The only two pushes anyone may run, each as the whole command: the sprint branch, or one
// exact commit to a protected branch, for which the coordinator wrote a one-time permit.
const PERMIT_PUSH_RE = /^git push origin ([0-9a-f]{40}):refs\/heads\/([A-Za-z0-9][A-Za-z0-9._/-]*)$/;
const EXACT_PUSH_RE = /^git[ \t]+push(?:[ \t]+(?:-u|--set-upstream))?[ \t]+origin[ \t]+(\S+)$/;

// A command that can build words at run time: a variable, a command
// substitution, a splat, the PowerShell stop-parsing token, xargs, eval or iex,
// or a nested shell. For these the strict substring rules below apply.
const DYNAMIC_RE =
  /\$|`|@\(|--%|\bxargs\b|\beval\b|\biex\b|\bInvoke-Expression\b|\b(?:sh|bash|zsh|dash)(?:\.exe)?\s+(?:-\S+\s+)*-\w*c\b|\bcmd(?:\.exe)?\s+\/c\b|\b(?:powershell|pwsh)(?:\.exe)?\s+(?:-\S+\s+)*-c(?:ommand)?\b/i;

const GIT_WORD_RE = /(?:^|[\\/])(?:git|hub)(?:\.exe)?$/i; // a token that is the git (or hub) program
const tokensOf = (seg) => seg.split(/[\s,]+/).filter(Boolean); // PowerShell: -ArgumentList push,origin,main
// The push programs themselves (`git-push`, also as a full path).
const GIT_PUSH_PROGRAM_RE = /(?:^|[\s/\\])git-(?:push|send-pack|http-push)(?:\.exe)?(?=\s|$)/i;

// True when `word` is a standalone token that comes after a git (or hub) token
// in the same segment. `push-fix`, `src/push.ts` and `feat/merge-queue` are not
// the word; `git push` and `git stash push` are. In a command that can build
// words at run time any whole-word mention anywhere near git counts instead.
function gitWordProblem(vs, word, dynamic, anyRe, tokenRe) {
  const wordRe = new RegExp(String.raw`\b${word}\b`, 'i');
  if (dynamic) return vs.some((v) => anyRe.test(v) && wordRe.test(v));
  return vs.some((v) =>
    splitSegments(v).some((seg) => {
      const toks = tokensOf(seg);
      const gi = toks.findIndex((t) => tokenRe.test(t));
      return gi >= 0 && toks.slice(gi + 1).some((t) => t.toLowerCase() === word);
    }),
  );
}

// `git` and the standalone word `push` in one segment (see gitWordProblem);
// under a dynamic command, `git $X push`, `git${IFS}push`, `git @('push')`.
function pushProblem(role, command, ctx, deps, vs, dynamic) {
  // `hub` is git with extras (`hub push`).
  if (!vs.some((v) => GIT_PUSH_PROGRAM_RE.test(v)) && !gitWordProblem(vs, 'push', dynamic, /\b(?:git|hub)(?:\.exe)?\b/i, GIT_WORD_RE)) return null;
  if (role !== 'release-engineer') return `${role} may not git push. Only the release-engineer pushes.`;
  const publish = PERMIT_PUSH_RE.exec(command.trim());
  if (publish) return publishProblem(publish[1], publish[2], ctx, deps);
  const m = EXACT_PUSH_RE.exec(command.trim().replace(/(?<![ \t])[ \t]+2>&1$/, ''));
  if (!m) {
    return 'release-engineer may only run, as the whole command: git push [-u|--set-upstream] origin <branch> (no other options, no refspec, nothing before or after).';
  }
  const branch = m[1];
  const def = String(deps.defaultBranch(ctx.projectDir)).toLowerCase();
  const problem = branchProblem(branch, ['head', 'main', 'master', def]);
  if (problem) return `release-engineer may not push "${branch}": it ${problem}.`;
  return rerouteProblem(branch, ctx, deps);
}

function publishProblem(commit, branch, ctx, deps) {
  const rerouted = rerouteProblem(branch, ctx, deps);
  if (rerouted) return rerouted;
  const why = usePermit(ctx.homeDir, { commit, branch, url: deps.pushUrl(ctx.projectDir) });
  return why && `publishing to "${branch}" is refused: ${why}. Only the coordinator can prepare one.`;
}

// The repository itself must not reroute the push.
function rerouteProblem(branch, ctx, deps) {
  let rerouted;
  try {
    rerouted = deps.pushCheck(ctx.projectDir, branch);
  } catch (err) {
    return `${OWNER_PUSH}the push check failed (${err instanceof Error ? err.message : err}).`;
  }
  if (rerouted) return String(rerouted).startsWith(OWNER_PUSH) ? rerouted : `${OWNER_PUSH}${rerouted}.`;
  return null;
}

const GIT_OTHER_PUSH_RE = rx(GIT + OPTS + String.raw`\s+(?:send-pack|http-push)\b`);
const GIT_ENV_RE =/\bGIT_(?:CONFIG|SSH|ASKPASS|EXEC_PATH|PROXY_COMMAND)/i;
// A config key as a word of its own (`alias.p`, `core.hooksPath=x`), not inside a path (`src/alias.ts`).
const GIT_KEYS_RE =
  /(?:^|[\s=])(?:core\.(?:hookspath|sshcommand|fsmonitor)|include\.path|includeif\.\S*|alias\.[\w-]+|url\.\S*insteadof)/i;

// `-c key=value` / `--config-env` among git's own options, before the subcommand.
// After the subcommand `-c` belongs to that command (`git switch -c`, `git log -c`).
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--exec-path', '--attr-source']);
function gitDashC(seg) {
  const toks = tokensOf(seg);
  const gi = toks.findIndex((t) => GIT_WORD_RE.test(t));
  if (gi < 0) return false;
  for (let i = gi + 1; i < toks.length; i++) {
    const t = toks[i];
    if (!t.startsWith('-')) return false; // the subcommand
    if (t === '-c' || /^-c./.test(t) || t.startsWith('--config-env')) return true;
    if (GIT_OPTIONS_WITH_VALUE.has(t)) i++;
  }
  return false;
}
const GIT_CONFIG_RE = rx(GIT + OPTS + String.raw`\s+config\b([\s\S]*)$`);
const GIT_REMOTE_EDIT_RE = rx(GIT + OPTS + String.raw`\s+remote\s+(?:-\S+\s+)*(?:add|set-url|rename|remove|rm|set-head|set-branches)\b`);
const CONFIG_SCOPE_FLAGS = new Set(['--global', '--local', '--system', '--worktree', '--show-origin', '--show-scope', '--name-only', '--includes', '--no-includes', '-z', '--null']);
const CONFIG_READ_FLAGS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l']);
const CONFIG_WRITE_FLAGS = new Set(['--add', '--unset', '--unset-all', '--replace-all', '--edit', '-e', '--rename-section', '--remove-section', '--set']);

// `git config` may only read: --get, --get-all, --get-regexp, --list.
function gitConfigWrites(rest) {
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].toLowerCase();
    if (CONFIG_SCOPE_FLAGS.has(t)) continue;
    if (t === '--file' || t === '-f') {
      i++;
      continue;
    }
    kept.push(t);
  }
  if (kept.length === 0 || !CONFIG_READ_FLAGS.has(kept[0])) return true;
  return kept.some((t) => CONFIG_WRITE_FLAGS.has(t));
}

// Where git could be told to run something else or to send a push elsewhere.
function gitConfigProblem(v, segs) {
  if (segs.some((seg) => GIT_OTHER_PUSH_RE.test(seg))) return 'git send-pack and git http-push are refused: they push like git push.';
  if (GIT_ENV_RE.test(v)) return 'GIT_CONFIG*, GIT_SSH*, GIT_ASKPASS and similar environment settings are refused: they can reroute or hide a push.';
  if (GIT_RE.test(v) && GIT_KEYS_RE.test(v)) {
    return 'git settings that add aliases, hooks, includes, URL rewrites or helper commands are refused.';
  }
  for (const seg of segs) {
    if (!GIT_RE.test(seg)) continue;
    if (gitDashC(seg)) return 'git -c is refused: it can set an alias, a hook path or a push target for one command.';
    const cfg = GIT_CONFIG_RE.exec(seg);
    if (cfg && gitConfigWrites(cfg[1])) return 'git config may only read (--get, --get-regexp, --list); changing it is refused.';
    if (GIT_REMOTE_EDIT_RE.test(seg)) return 'git remote add/set-url/rename/remove is refused: it changes where a push goes.';
  }
  return null;
}

const GH_MERGE_RE = rx(GH + String.raw`\s+pr\s+merge\b`);
const GH_RELEASE_RE = rx(GH + String.raw`\s+release\b`);
const GH_WORKFLOW_RE = rx(GH + String.raw`\s+(?:workflow\s+run|run\s+rerun|repo\s+(?:edit|sync|delete|create|rename|archive))\b`);
const GH_ALIAS_RE = rx(GH + String.raw`\s+alias\b`);
const GH_API_RE = rx(GH + String.raw`\s+api\b`);
const GH_API_MUTATION_RE = /(?:^|\s)(?:-X|--method|-f|-F|--field|--raw-field|--input)(?=[\s=A-Za-z]|$)/;
// The one write through gh api: open a pull request on this project, its text from the ship file.
// (Cloud sessions refuse what `gh pr create` needs.)
const GH_API_PR_RE =
  /^gh api repos\/\{owner\}\/\{repo\}\/pulls -f title="[^"$`\\\r\n]{1,200}" -f head=[A-Za-z0-9][\w./-]* -f base=[A-Za-z0-9][\w./-]* -F body=@((?:[\w-][\w.-]*|\.claude)(?:\/[\w-][\w.-]*)*\.pr-body\.md)(?: --jq \.html_url)?$/;
const GH_PR_CREATE_RE = rx(GH + String.raw`\s+pr\s+create\b`);
const PUBLISH_RE = rx(
  String.raw`\b(?:npm|pnpm|yarn|bun|lerna|cargo|changesets?)(?:\.cmd)?\b(?:\s+\S+){0,3}?\s+publish\b`,
);
const OTHER_PUBLISH_RES = [
  rx(String.raw`\bdocker(?:\.exe)?\b` + OPTS + String.raw`\s+(?:push|login)\b`),
  rx(String.raw`\bgem\b(?:\s+\S+){0,2}?\s+push\b`),
  rx(String.raw`\bnuget\b(?:\s+\S+){0,2}?\s+push\b`),
];

// `prisma … migrate deploy`, in two searches: one pattern would be quadratic.
function prismaDeploy(seg) {
  const at = seg.search(/\bprisma\b/i);
  return at >= 0 && /\bmigrate\s+deploy\b/i.test(seg.slice(at));
}

// A deploy tool as the command word: at the start of a segment, or after anything that
// runs another command (env assignments, npx, sudo, timeout, `bash -c`, eval, `then`…).
const DEPLOY_WORDS = new Set(
  ('vercel vc netlify netlify-cli firebase firebase-tools wrangler flyctl heroku railway gcloud aws ' +
    'kubectl terraform pulumi serverless sls twine semantic-release release-it supabase eas-cli').split(' '),
);
// Deploy tools whose names are also everyday words in source code. They count only where the
// shell would run them: not in the code given to `node -e` or `python3 - <<EOF` (dropSource),
// and not as a variable (`az = 3`).
const COMMON_DEPLOY_WORDS = new Set('fly render surge az helm tofu np eas'.split(' '));
const ASSIGNS_RE = /^(?:[-+*/%|&]?=|===?|!==?|\+)$/;
// Many projects have a `render` of their own; Render's tool always gets one of these.
const RENDER_VERBS = new Set(
  ('blueprint blueprints build builds deploy deploys environment environments instances jobs keyvalue kv kv-cli login logout logs ' +
    'pgcli postgres projects psql restart service services ssh workflow workflows workspace workspaces').split(' '),
);
const RUNNERS = new Set(
  ('npx pnpx bunx exec command builtin sudo doas env time call start nohup setsid stdbuf nice ionice timeout gtimeout watch ' +
    'xargs parallel busybox start-process saps eval iex invoke-expression bash sh zsh dash ksh fish powershell pwsh cmd ' +
    'if then elif else while until do !').split(' '),
);
// `pnpm dlx x`, `yarn exec x`, `bun x x`: these run a command only with that subcommand.
// (A Map: in a plain object, a program called `constructor` would find the built-in one.)
const PACKAGE_RUNNERS = new Map([['pnpm', ['dlx', 'exec']], ['yarn', ['dlx', 'exec']], ['npm', ['exec', 'x']], ['bun', ['x']]]);
const programOf = (token) =>
  token.replace(/^.*\//, '').replace(/(?!^)@.*$/, '').replace(/\.(?:cmd|exe)$/i, '').toLowerCase();

const FETCHES_RE = /^(?:npx|pnpx|bunx|dlx|exec|x)$/; // what runs a package by its name

// Walks from the start of the segment to every word that could be the command. An option
// may or may not take a value, so both readings are followed; `seen` keeps it linear.
// `common`: look for the everyday words instead. `dynamic`: words may appear at run time.
function runsDeployTool(seg, common = false, dynamic = false) {
  const toks = tokensOf(seg);
  const isTool = (program, i) => {
    if (!common) return DEPLOY_WORDS.has(program);
    if (!COMMON_DEPLOY_WORDS.has(program) || ASSIGNS_RE.test(toks[i + 1] ?? '')) return false;
    if (program !== 'render' || dynamic || toks.slice(0, i).some((t) => FETCHES_RE.test(programOf(t)))) return true;
    return toks.slice(i + 1).some((t) => RENDER_VERBS.has(t.toLowerCase()));
  };
  const seen = new Set();
  const todo = [[0, 0]]; // [word index, 0 = start | 1 = after a runner | 2 = after ssh, before its host]
  const next = (i, ...states) => states.forEach((st) => todo.push([i, st]));
  while (todo.length > 0) {
    const [i, state] = todo.pop();
    if (i >= toks.length || seen.has(i * 3 + state)) continue;
    seen.add(i * 3 + state);
    const t = toks[i];
    if (/^[A-Za-z_]\w*=/.test(t)) {
      next(i + 1, state);
    } else if (state > 0 && /^(?:-|\/[a-z]$)/i.test(t)) {
      next(i + 1, state);
      next(i + 2, state);
    } else if (state === 2) {
      next(i + 1, 1);
    } else {
      const program = programOf(t);
      if (isTool(program, i)) return true;
      if (state === 1 && /^\d+(?:\.\d+)?[smhd]?$/.test(t)) next(i + 1, 1); // timeout 5 …
      if (program === 'ssh') next(i + 1, 2);
      else if (RUNNERS.has(program)) next(i + 1, 1);
      if (PACKAGE_RUNNERS.get(program)?.includes(toks[i + 1]?.toLowerCase())) next(i + 2, 1);
    }
  }
  return false;
}

// The command without source code that a language other than the shell reads: the text after
// `node -e` or `python3 -c`, and here-documents fed to such a program or written to a file.
// Used only to look for COMMON_DEPLOY_WORDS. Whatever this small reader isn't sure of, code
// that starts other programs itself, and a command that also hands text to a shell, all
// leave the command as it is.
const LANGUAGES = /^(?:node|nodejs|deno|bun|tsx|python[\d.]*)$/; // not ruby or perl: there a backtick runs a program
const CODE_FLAG_RE = /^(?:-[a-z]{0,3}[ecpr]|--eval|--print)$/;
const STARTS_PROGRAMS_RE = /child_process|\bexeca|\bspawn|\bsubprocess\b.*shell|\bos\.(?:system|popen|exec|spawn|posix_spawn)|\bpopen|\bsystem\b|(?<!\.)\bexec\b|\bpty\b|Deno\.(?:run|Command)|Bun\.|\bzx\b|\bsh\b|\$`|%x|\bshell/i;
// `subprocess.run(['ffmpeg', …])` is fine as long as no list or text starts with a deploy word.
const COMMON_IN_TEXT_RE = new RegExp(String.raw`["'\[(\s/](?:${[...COMMON_DEPLOY_WORDS].join('|')})(?:["']\s*,|\s+[a-z./-])`, 'i');
function dropSource(text) {
  if (/[“”„‟‘’‚‛]|\$'/.test(text)) return text;
  const cuts = [];
  let words = [''];
  let heredoc = null;
  const reads = () => LANGUAGES.test(programOf(words.find((w) => !/^(?:[A-Za-z_]\w*=.*|)$/.test(w)) ?? ''));
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1;
      if (end >= text.length) return text;
      const body = text.slice(i + 1, end);
      const isCode = words.at(-1) === '' && CODE_FLAG_RE.test(words.at(-2) ?? '') && reads();
      if (isCode && (c === "'" || !/\$|`/.test(body))) cuts.push([i + 1, end]);
      words[words.length - 1] += body || '_';
      i = end;
    } else if (c === '#' || c === '`' || (c === '\\' && /["'\\]/.test(text[i + 1] ?? ''))) {
      return text;
    } else if (c === '<' && text[i + 1] === '<') {
      const m = /^<<-?[ \t]*(['"]?)([A-Za-z_]\w{0,60})\1(?=[\s>])/.exec(text.slice(i, i + 80));
      if (!m || heredoc) return text;
      const line = text.slice(i).split('\n', 1)[0];
      const toFile = /^(?:cat|tee)$/.test(words.find((w) => w !== '') ?? '') && !line.includes('|');
      heredoc = { tag: m[2], quoted: m[1] !== '', data: toFile || reads() };
      i += m[0].length - 1;
    } else if (c === '\n' && heredoc) {
      const end = new RegExp(`^[ \\t]*${heredoc.tag}[ \\t]*\\r?$`, 'm').exec(text.slice(i + 1));
      if (!end) return text;
      const stop = i + 1 + end.index;
      if (heredoc.data && (heredoc.quoted || !/\$|`/.test(text.slice(i, stop)))) cuts.push([i + 1, stop]);
      i = stop + end[0].length - 1;
      heredoc = null;
      words = [''];
    } else if (/[;|&\n\r(){}]/.test(c)) {
      words = [''];
    } else if (/\s/.test(c)) {
      if (words.at(-1) !== '') words.push('');
    } else {
      words[words.length - 1] += c;
    }
  }
  let rest = '';
  let from = 0;
  for (const [start, end] of cuts) {
    const code = text.slice(start, end);
    if (STARTS_PROGRAMS_RE.test(code) || (/\bsubprocess\b/.test(code) && COMMON_IN_TEXT_RE.test(code))) return text;
    rest += `${text.slice(from, start)}_`;
    from = end;
  }
  rest += text.slice(from);
  return RUNS_TEXT_RE.test(rest) ? text : rest;
}

// The coordinator's publish permits, packet approvals and the saved sign-ins, for every role.
// `.kgrtes/browser-output` is fine, and so is reading `.kgrtes-copy.json`.
const PRIVATE_RE = /\bkgrtes-packet\.json|\bwritePermit\b|\bimport\b[^\n]{0,300}\bpermit\.mjs|(?:~|\bHOME\}?|\bUSERPROFILE[%}]?)[\"']?[\\/]\.[a-z]*[*?[{]/i;

const PRIVATE_MSG = 'The private Kgrtes files (~/.kgrtes, packet approvals) are refused for every Kgrtes agent.';
const namesPrivate = (text) => refsKgrtesPrivate(text) || PRIVATE_RE.test(text);

// Approving, joining and removing packets is the coordinator's job, never a step agent's.
const COORDINATOR_VERBS = {
  'copies.mjs': new Set(['add', 'refresh', 'serve', 'adopt', 'stop', 'approve', 'join', 'sync', 'remove']),
  'publish.mjs': new Set(['permit', 'withdraw']),
};
function runsCoordinatorScript(seg) {
  const toks = tokensOf(seg).map((t) => t.toLowerCase());
  return Object.entries(COORDINATOR_VERBS).some(([script, verbs]) => {
    const at = toks.findIndex((t) => t === script || t.endsWith(`/${script}`));
    return at >= 0 && toks.slice(at + 1).some((t) => verbs.has(t));
  });
}

const DEPLOY_MSG = 'Deploy and cloud tools are refused for every Kgrtes agent.';
function segmentProblem(role, seg) {
  if (runsCoordinatorScript(seg)) return 'copies.mjs and publish.mjs are refused for every Kgrtes agent. Only the coordinator manages copies and permits.';
  if (GH_MERGE_RE.test(seg)) return 'gh pr merge is refused for every Kgrtes agent. The owner merges.';
  if (GH_RELEASE_RE.test(seg)) return 'gh release is refused for every Kgrtes agent.';
  if (GH_WORKFLOW_RE.test(seg)) return 'gh workflow run, run rerun and repo changes are refused for every Kgrtes agent.';
  if (GH_ALIAS_RE.test(seg)) return 'gh alias is refused: an alias could hide a merge or release.';
  if (GH_API_RE.test(seg) && GH_API_MUTATION_RE.test(seg)) {
    return 'gh api with a method or fields is refused: it could merge or release.';
  }
  if (GH_PR_CREATE_RE.test(seg) && role !== 'release-engineer') {
    return `${role} may not open a pull request. Only the release-engineer does.`;
  }
  if (PUBLISH_RE.test(seg) || OTHER_PUBLISH_RES.some((re) => re.test(seg)) || prismaDeploy(seg)) {
    return 'Publishing a package or image is refused for every Kgrtes agent.';
  }
  if (runsDeployTool(seg)) return DEPLOY_MSG;
  return null;
}

// A commit message is text, not shell: it may span lines, contain `;`, `|`, `&`,
// parentheses, or the words `push` and `vercel deploy`. Remove the quoted
// argument that follows `-m` / `--message` / `--message=` in a `git commit`
// before the push and deploy checks look at the command. Everything else in
// the command is still judged. A message that could run code (a double-quoted
// one with `$` or a backtick) is left in place, and so is anything unterminated.
// (At most 12 tokens between `git` and `commit`: unbounded is quadratic on a hostile command.)
const COMMIT_RE = /\bgit(?:\.exe)?\b(?:\s+[^\s"';|&]+){0,12}?\s+commit\b/gi;
const MESSAGE_FLAG_RE = /^(?:\s(?:-m|--message)\s+|\s--message=)(?=["'])/;

function stripCommitMessages(command) {
  let out = '';
  let last = 0;
  COMMIT_RE.lastIndex = 0;
  let m;
  while ((m = COMMIT_RE.exec(command)) !== null) {
    let i = m.index + m[0].length;
    out += command.slice(last, i);
    while (i < command.length) {
      const c = command[i];
      if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '\r') break; // end of the commit command
      const flag = MESSAGE_FLAG_RE.exec(command.slice(i));
      if (flag) {
        const q = command[i + flag[0].length];
        const end = command.indexOf(q, i + flag[0].length + 1);
        if (end < 0) break; // unterminated: leave it visible
        const body = command.slice(i + flag[0].length + 1, end);
        if (q === '"' && /[$`]/.test(body)) {
          out += command.slice(i, end + 1); // may run code: keep it
        } else {
          out += flag[0]; // drop the message, keep the flag
        }
        i = end + 1;
        continue;
      }
      if (c === '"' || c === "'") {
        const end = command.indexOf(c, i + 1);
        if (end < 0) break;
        out += command.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      out += c;
      i++;
    }
    last = i;
    COMMIT_RE.lastIndex = i;
  }
  return out + command.slice(last);
}

// The quoted text a search tool is given (`grep -E "github|vercel" README.md`) is data,
// not a command. Replace it before the push and deploy checks. Only in commands this
// small reader is sure to split exactly as the shell does: anything that could shift a
// quote (escapes, comments, here-documents, `$'…'`, typographic quotes PowerShell
// accepts) or run text (substitution, a pipe into something that isn't a plain filter)
// leaves the whole command as it is.
const SEARCH_TOOLS = new Set(['grep', 'egrep', 'fgrep', 'rg']);
const PLAIN_FILTERS = new Set([...SEARCH_TOOLS, 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'cat']);
const RUNS_A_PROGRAM_RE = /^(?:--pre|--hostname-bin|--open-files-in-pager|-O|--compress-program)/;
const GIT_GREP_RUNS_RE = /^-[A-Za-z]*O|^--op/; // grouped (`-nO…`) and shortened (`--open…`) too

function stripSearchText(original) {
  if (!/\b(?:grep|egrep|fgrep|rg)\b/.test(original) || /[“”„‟‘’‚‛]/.test(original)) return original;
  const command = original.replace(/(?<![$\\])\$\?/g, '00'); // an exit code: only digits
  // Split into pipelines of commands of words; each word keeps its quoted ranges.
  const pipelines = [[{ words: [] }]];
  let word = null;
  const last = () => pipelines[pipelines.length - 1];
  const endWord = () => {
    if (word) last()[last().length - 1].words.push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '"' || c === "'") {
      const end = command.indexOf(c, i + 1);
      if (end < 0) return original;
      const text = command.slice(i + 1, end);
      if (/[\r\n]/.test(text)) return original;
      if (c === '"' && (/`|\$[\w({*@#?!$-]/.test(text) || text.endsWith('\\'))) return original;
      word ??= { text: '', quoted: [] };
      word.text += text;
      word.quoted.push([i + 1, end]);
      i = end;
    } else if ('#$`(){}'.includes(c) || (c === '\\' && /["'\r\n;|&]/.test(command[i + 1] ?? '')) || /^(?:<<|[<>]\()/.test(command.slice(i, i + 2))) {
      return original;
    } else if (/\s/.test(c)) {
      endWord();
      if (c === '\n' || c === '\r') pipelines.push([{ words: [] }]);
    } else if (';|'.includes(c) || (c === '&' && command[i - 1] !== '>' && command[i + 1] !== '>')) {
      endWord();
      if (c === '|' && command[i + 1] !== '|' && command[i - 1] !== '|') last().push({ words: [] });
      else pipelines.push([{ words: [] }]);
    } else {
      word ??= { text: '', quoted: [] };
      word.text += c;
    }
  }
  endWord();

  const cuts = [];
  for (const pipeline of pipelines) {
    pipeline.forEach(({ words }, i) => {
      const w = words.map((x) => x.text);
      const git = w[0] === 'git' && w[1] === 'grep';
      if (!git && !SEARCH_TOOLS.has(w[0])) return;
      if (w.some((x) => RUNS_A_PROGRAM_RE.test(x) || (git && GIT_GREP_RUNS_RE.test(x)))) return;
      if (!pipeline.slice(i + 1).every((next) => PLAIN_FILTERS.has(next.words[0]?.text))) return;
      for (const x of words.slice(git ? 2 : 1)) cuts.push(...x.quoted);
    });
  }
  let out = '';
  let from = 0;
  for (const [start, end] of cuts) {
    out += `${command.slice(from, start)}_`;
    from = end;
  }
  return out + command.slice(from);
}

// `out.push(…)` is a method call in some source text, never the git subcommand.
const METHOD_PUSH_RE = /\.push(?=\()/g;
const GIT_LIBRARY_RE = /\b(?:simple-git|isomorphic-git|nodegit|pygit2|dulwich|gitpython|git\.Repo)\b|\b(?:import|from)\s+git\b/i;

// The deny-list layer, for every Kgrtes role.
function commonShellProblem(role, command, ctx, deps) {
  const stripped = stripSearchText(stripCommitMessages(command)).replace(METHOD_PUSH_RE, '.add');
  const vs = variants(stripped);
  const dynamic = DYNAMIC_RE.test(stripped);
  if (vs.some(namesPrivate)) return PRIVATE_MSG;
  if (role === 'release-engineer' && GH_API_PR_RE.test(command.trim())) return null;
  if (GIT_LIBRARY_RE.test(stripped) && /\bpush\b/.test(command)) return 'Pushing through a git library is refused for every Kgrtes agent.';
  const push = pushProblem(role, command, ctx, deps, vs, dynamic);
  if (push) return push;
  for (const v of vs) {
    const segs = splitSegments(v);
    const cfg = gitConfigProblem(v, segs);
    if (cfg) return cfg;
    if (gitWordProblem([v], 'merge', dynamic, /\bgh(?:\.exe)?\b/i, /(?:^|[\\/])gh(?:\.exe)?$/i)) return 'gh with merge in the same command is refused.';
    for (const seg of segs) {
      const p = segmentProblem(role, seg);
      if (p) return p;
    }
  }
  const shell = dropSource(stripped);
  const mayBuildWords = DYNAMIC_RE.test(shell);
  if (variants(shell).some((v) => splitSegments(v).some((seg) => runsDeployTool(seg, true, mayBuildWords)))) return DEPLOY_MSG;
  return null;
}

// ------------------------------------------------------ QA shell: the allow-list

const FORM_MSG =
  'QA may only run: npx playwright test [args] | npx playwright --version | npm test [args] | npm run <script> [-- args] | git status|diff|log|show|rev-parse|ls-files|branch --show-current | git add <paths> | git commit -m <message> | cd <path inside the project> | npx tsc --noEmit [-p <tsconfig>] | node --version | npm --version | … | grep [flags] <pattern> | head/tail [-n N] at the end of a pipe. Use the Read, Grep, Glob, Write and Edit tools for everything else.';

// Names that mean the guard's own host list.
// (The file name itself, not a spec called `...-allowed-hosts-page-F1.spec.ts`.)
const ALLOWED_HOSTS_RE = /allowed[-_]hosts\.txt|allowe~\d/i;

// Characters QA's shell commands may not contain outside quotes. `$`, backtick,
// backslash and `&` (alone) are shell syntax; `~` and `%` are home and
// variable expansions; `<` `>` redirect; `( ) { } @` group, expand or splat.
// (`@`, `~` and `^` inside a word are text: see midWord.)
const UNQUOTED_FORBIDDEN = new Set(['$', '`', '~', '<', '>', '(', ')', '{', '}', '@', '%', '^', '&', '\\']);

// Where `~` and `^` are git's own (`HEAD~1`, `abc123^`): inside a word of a git command that is
// so far a plain name. The shell leaves them alone there.
const REVISION_WORD_RE = /^[\w./-]*[\w^~]$/;
const midWord = (c, word, words) =>
  c === '@' ? word !== null && word.value !== '' : (c === '~' || c === '^') && words[0]?.value === 'git' && REVISION_WORD_RE.test(word?.value ?? '');

const FORMAT_WORD_RE = /^--(?:format|pretty)=[\w:%-]*$/;

// Splits a QA command into segments of words, honouring quotes. Returns
// { segments } or { error }. Quotes are real: single-quoted text is literal;
// double-quoted text may not contain `$`, backtick or backslash (shell syntax
// inside double quotes); everything else inside quotes is just text.
function lexQa(command) {
  // The only redirection allowed: a trailing ` 2>&1` on a segment.
  const text = command.replace(/(?<![ \t])[ \t]+2>&1(?=[ \t]*(?:$|[\r\n;|]|&&))/g, '');
  const segments = [];
  let cur = { words: [], pipedIn: false, pipesOut: false };
  let word = null;
  let quote = null;

  const endWord = () => {
    if (word) cur.words.push(word);
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (cur.words.length > 0) segments.push(cur);
    else if (cur.pipedIn) return 'A pipe needs a command after it.';
    cur = { words: [], pipedIn: false, pipesOut: false };
    return null;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word.value += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '$' || c === '`' || c === '\\') return { error: `QA commands may not use ${c === '`' ? 'a backtick' : c} inside double quotes. Use single quotes for literal text.` };
      else word.value += c;
      continue;
    }
    if (c === ' ' || c === '\t') {
      endWord();
    } else if (c === '\n' || c === '\r' || c === ';') {
      const e = endSegment();
      if (e) return { error: e };
    } else if (c === '&') {
      if (text[i + 1] !== '&') return { error: 'QA commands may not use & (background, call operator or redirect).' };
      i++;
      const e = endSegment();
      if (e) return { error: e };
    } else if (c === '|') {
      if (text[i + 1] === '|') {
        i++;
        const e = endSegment();
        if (e) return { error: e };
      } else {
        endWord();
        if (cur.words.length === 0) return { error: 'A pipe needs a command before it.' };
        cur.pipesOut = true;
        segments.push(cur);
        cur = { words: [], pipedIn: true, pipesOut: false };
      }
    } else if (c === "'" || c === '"') {
      word ??= { value: '', quoted: true };
      word.quoted = true;
      quote = c;
    } else if (c === '%' && !word?.quoted && FORMAT_WORD_RE.test(word?.value ?? '') && /^%[A-Za-z](?![A-Za-z])/.test(text.slice(i, i + 3))) {
      word.value += c; // `git show --format=%h`: a placeholder, not a variable
    } else if (midWord(c, word, cur.words)) {
      word.value += c;
    } else if (UNQUOTED_FORBIDDEN.has(c)) {
      return { error: `QA commands may not contain ${c === '`' ? 'a backtick' : c} outside quotes. Quote literal text and use forward slashes in paths.` };
    } else {
      word ??= { value: '', quoted: false };
      word.value += c;
    }
  }
  if (quote) return { error: 'The command has an unterminated quote.' };
  const e = endSegment();
  if (e) return { error: e };
  return { segments };
}

const ABS_RE = /^(?:[\\/]|[A-Za-z]:[\\/])/;
// (The scheme is bounded: unbounded, a long word without a colon is quadratic. A
// longer scheme still matches by its last 40 characters, and is still checked.)
const SCHEMED_RE = /[a-z][a-z0-9+.-]{1,40}:[\\/]+\S*/gi;

// Checks for one word of a QA command (not the commit message).
function qaArgProblem(value, ctx, entries) {
  if (refsKgrtesPrivate(value)) return 'It names the private Kgrtes folder.';
  if (ALLOWED_HOSTS_RE.test(value)) return 'It names the allowed-hosts file. Use the Read tool to read it; QA may not change it.';
  if (value.split(/[\\/]/).includes('..')) return 'It uses a .. path segment.';
  for (const m of value.matchAll(SCHEMED_RE)) {
    if (/^file:/i.test(m[0])) return 'It uses a file: URL.';
    // The whole token is parsed as a URL; any scheme is checked as if it were http.
    if (!isUrlAllowed(m[0].replace(/^[a-z][a-z0-9+.-]*:/i, 'http:'), entries)) {
      return `It uses ${m[0]}, which is not an allowed host.`;
    }
  }
  const api = pathApi(ctx);
  const eq = value.indexOf('=');
  for (const c of [value, eq >= 0 ? value.slice(eq + 1) : '']) {
    if (c === '') continue;
    if (/^[A-Za-z]:(?![\\/])/.test(c)) return 'A drive-relative path is not accepted.';
    if (ABS_RE.test(c) && !isInside(api.resolve(c), ctx.projectDir, ctx.platform)) {
      return `It uses the absolute path ${c}, which is outside the project.`;
    }
  }
  return null;
}

const GIT_READ_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files']);
const GIT_UNSAFE_ARG_RE = /^(?:--output|--ext-diff|--textconv|--no-index|--open-files-in-pager|-O)/;
const GIT_ADD_FLAGS = new Set(['-A', '--all', '-u', '--update', '-v', '--verbose', '-n', '--dry-run', '--']);
const SCRIPT_RE = /^[\w:][\w:.-]*$/;

function firstProblem(values, ctx, entries) {
  for (const v of values) {
    const p = qaArgProblem(v, ctx, entries);
    if (p) return p;
  }
  return null;
}

// null when the segment is one of the allowed forms, else the reason.
function qaSegmentProblem(seg, ctx, entries) {
  const w = seg.words.map((x) => x.value);
  switch (w[0]) {
    case 'npx': {
      if (w[1] === 'tsc') return typeCheckProblem(w.slice(2), ctx, entries);
      if (w[1] !== 'playwright') return FORM_MSG;
      if (w[2] === 'test') return firstProblem(w.slice(3), ctx, entries);
      if (w.length === 3 && w[2] === '--version') return null;
      return FORM_MSG;
    }
    case 'npm': {
      if (w.length === 2 && w[1] === '--version') return null;
      let rest;
      if (w[1] === 'test') rest = w.slice(2);
      else if (w[1] === 'run' && SCRIPT_RE.test(w[2] ?? '')) rest = w.slice(3);
      else return FORM_MSG;
      const dd = rest.indexOf('--');
      // Dash options before `--` would be npm's own (--prefix, --userconfig, ...).
      if ((dd === -1 ? rest : rest.slice(0, dd)).some((v) => v.startsWith('-'))) {
        return 'npm options before -- are not allowed. Put script arguments after --.';
      }
      return firstProblem(rest, ctx, entries);
    }
    case 'node':
      return w.length === 2 && w[1] === '--version' ? null : FORM_MSG;
    case 'git': {
      const sub = w[1];
      if (sub === undefined || sub.startsWith('-')) return FORM_MSG; // no -c, -C, --git-dir, ... before the subcommand
      const args = w.slice(2);
      if (GIT_READ_SUBCOMMANDS.has(sub)) {
        if (args.some((a) => GIT_UNSAFE_ARG_RE.test(a))) return 'That git option can write files or run a program.';
        return firstProblem(args, ctx, entries);
      }
      if (sub === 'add') {
        const bad = args.find((a) => a.startsWith('-') && !GIT_ADD_FLAGS.has(a));
        if (bad) return `git add ${bad} is not allowed.`;
        return firstProblem(args, ctx, entries);
      }
      if (sub === 'commit') {
        let i = 0;
        while (i < args.length && args[i] === '-m' && i + 1 < args.length) {
          if (/[$`]/.test(args[i + 1])) return 'A commit message may not contain $ or a backtick.';
          i += 2;
        }
        return i === 0 || i < args.length ? 'QA may only run: git commit -m <message> [-m <message> ...].' : null;
      }
      if (sub === 'branch') return args.length === 1 && args[0] === '--show-current' ? null : FORM_MSG;
      return FORM_MSG;
    }
    case 'cd': {
      const target = w[1];
      if (w.length !== 2 || target === '' || target.startsWith('-') || target.includes('~') || /^[\\/]{2}/.test(target)) {
        return 'QA may only cd to a folder inside the project (no .., no ~).';
      }
      return qaArgProblem(target, ctx, entries);
    }
    case 'head':
    case 'tail': {
      if (!seg.pipedIn || seg.pipesOut) return `${w[0]} is only allowed as the last stage of a pipe.`;
      const ok = w.length === 1 || (w.length === 2 && /^-\d+$/.test(w[1])) || (w.length === 3 && w[1] === '-n' && /^\d+$/.test(w[2]));
      return ok ? null : `${w[0]} may only be used as: ${w[0]} [-n N].`;
    }
    case 'grep':
      return seg.pipedIn && readsOnlyThePipe(w.slice(1)) ? null : 'grep is only allowed after a pipe, with plain flags and one pattern. To search files, use the Grep tool.';
    default:
      return FORM_MSG;
  }
}

// A grep that names no file and no option that reads or walks files (-r, -f, --include).
function readsOnlyThePipe(args) {
  let patterns = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^-[EFGPivncowxhs]*[ABCm]$/.test(a)) {
      if (!/^\d+$/.test(args[++i] ?? '')) return false;
    } else if (/^-[EFGPivncowxhs]*e$/.test(a)) {
      if (args[++i] === undefined) return false;
      patterns++;
    } else if (a.startsWith('-')) {
      if (!/^-(?:[EFGPivncowxhs]+|[ABCm]\d+)$/.test(a)) return false;
    } else patterns++;
  }
  return patterns === 1;
}

// `npx tsc` that can only check: --noEmit, and nothing that could turn it off or write a file.
function typeCheckProblem(args, ctx, entries) {
  let checksOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--noEmit') checksOnly = true;
    else if (args[i] === '-p' || args[i] === '--project') {
      const p = args[++i] === undefined || args[i].startsWith('-') ? FORM_MSG : qaArgProblem(args[i], ctx, entries);
      if (p) return p;
    } else if (args[i] === '--pretty' && /^(?:true|false)$/.test(args[i + 1] ?? '')) i++;
    else return FORM_MSG;
  }
  return checksOnly ? null : FORM_MSG;
}

function qaShellProblem(command, ctx) {
  // Name checks on the raw text too, as a second layer.
  if (refsKgrtesPrivate(command)) return 'It names the private Kgrtes folder.';
  if (ALLOWED_HOSTS_RE.test(command)) return 'It names the allowed-hosts file. Use the Read tool to read it; QA may not change it.';
  const lexed = lexQa(command);
  if (lexed.error) return lexed.error;
  if (lexed.segments.length === 0) return 'The command is empty.';
  const entries = loadAllowedHosts(ctx.projectDir);
  for (const seg of lexed.segments) {
    const p = qaSegmentProblem(seg, ctx, entries);
    if (p) return p;
  }
  return null;
}

// ------------------------------------------------------ QA: Read/Grep/Glob

function* stringLeaves(v, depth = 0) {
  if (typeof v === 'string') yield v;
  else if (v !== null && typeof v === 'object' && depth < 6) {
    for (const x of Object.values(v)) yield* stringLeaves(x, depth + 1);
  }
}

// Long output of this session's own commands: Claude Code keeps it in a file and tells the agent
// to read it there. Only those files, and only of this session.
function isOwnOutput(resolved, ctx) {
  const api = pathApi(ctx);
  if (!/^[\w-]{8,}$/.test(ctx.sessionId ?? '')) return false;
  const [session, folder, file] = resolved.split(/[\\/]/).slice(-3);
  if (session !== ctx.sessionId) return false;
  if (folder === 'tool-results') return /^[\w.-]+\.txt$/.test(file) && isInside(resolved, api.join(ctx.homeDir, '.claude', 'projects'), ctx.platform);
  if (folder !== 'tasks' || !/^[\w.-]+\.output$/.test(file)) return false;
  return [tmpdir(), '/tmp', '/private/tmp'].some((dir) => isInside(resolved, dir, ctx.platform) && /^claude(?:-\d+)?$/.test(api.relative(dir, resolved).split(/[\\/]/)[0]));
}

// QA may read the project, ~/.kgrtes/browser-output and its own command output, nothing else.
function checkQaRead(toolName, toolInput, ctx) {
  const reason = 'QA may only read inside the project and ~/.kgrtes/browser-output.';
  // Each string on its own, not JSON.stringify: stringifying doubles every
  // Windows backslash, which hides `.kgrtes\browser-output\` from the
  // browser-output exemption and would refuse QA's own screenshots.
  for (const s of [...Object.keys(toolInput), ...stringLeaves(toolInput)]) {
    if (refsKgrtesPrivate(s)) return deny('QA may not read the saved browser sessions (~/.kgrtes/sessions).');
  }

  const api = pathApi(ctx);
  const sess = sessionsDir(ctx.homeDir);
  const out = browserOutputDir(ctx.homeDir);
  const holdsSessions = (resolved) => isInside(sess, resolved, ctx.platform) || isInside(resolved, sess, ctx.platform);

  const pathKeys = ['file_path', 'path', 'notebook_path'].filter((k) => toolInput[k] !== undefined);
  if (toolName === 'Read' && pathKeys.length === 0) return deny(`${reason} Read needs a file_path.`);
  for (const key of pathKeys) {
    const raw = toolInput[key];
    if (typeof raw !== 'string' || raw === '') return deny(`${reason} ${key} must be a non-empty string.`);
    if (/^[\\/]{2}/.test(raw)) return deny(`${reason} UNC, device and volume paths are not accepted.`);
    if (raw.includes('~')) return deny(`${reason} Paths with ~ are not accepted.`);
    if (/^[A-Za-z]:(?![\\/])/.test(raw)) return deny(`${reason} Drive-relative paths are not accepted.`);
    if (ctx.platform === 'win32' && raw.split(/[\\/]/).some((s) => s !== '.' && s !== '..' && /[. ]$/.test(s))) {
      return deny(`${reason} Path segments ending in a dot or space are not accepted.`);
    }
    const resolved = api.resolve(ctx.projectDir, raw);
    if (toolName !== 'Glob' && isOwnOutput(resolved, ctx)) continue;
    if (!isInside(resolved, ctx.projectDir, ctx.platform) && !isInside(resolved, out, ctx.platform)) return deny(reason);
    if (holdsSessions(resolved)) return deny(reason);
  }
  // A missing path means the project dir.
  if (!pathKeys.includes('path') && holdsSessions(api.resolve(ctx.projectDir))) return deny(reason);

  // Glob's `pattern` and Grep's `glob` are file globs (Grep's `pattern` is a regex).
  const globKey = toolName === 'Glob' ? 'pattern' : toolName === 'Grep' ? 'glob' : null;
  if (globKey && toolInput[globKey] !== undefined) {
    const g = toolInput[globKey];
    if (typeof g !== 'string') return deny(`${reason} ${globKey} must be a string.`);
    if (/^[\\/]|^[A-Za-z]:|^~/.test(g) || g.split(/[\\/]/).includes('..')) {
      return deny(`${reason} A glob may not be absolute or contain .. (use the path field).`);
    }
  }
  return ALLOW;
}

// --------------------------------------------------- QA: Write/Edit/NotebookEdit

// A segment as Windows sees it: trailing dots and spaces are dropped.
const winSeg = (s) => s.replace(/[. ]+$/, '').toLowerCase();

// scripts/copies.mjs names the worktree of packet T3 `kgrtes-T3`.
const COPY_NAME_RE = /^kgrtes-T\d+$/i;

// The e2e folder of the project, and the same folder inside each packet's copy.
function e2eRoot(ctx, target) {
  const value = readE2eDir(ctx.projectDir);
  if (value === null) return null;
  const api = pathApi(ctx);
  const root = api.resolve(ctx.projectDir, value);
  // Strictly inside the project: `.`, `..`, an absolute path elsewhere or the
  // project root itself would widen the fence to the whole tree.
  if (!isInside(root, ctx.projectDir, ctx.platform) || api.resolve(root) === api.resolve(ctx.projectDir)) return null;
  const first = api.relative(api.resolve(ctx.projectDir), root).split(/[\\/]/)[0];
  if (['.git', '.claude'].includes(winSeg(first))) return null;
  const copies = api.resolve(ctx.projectDir, '.claude', 'worktrees');
  if (!isInside(target, copies, ctx.platform)) return root;
  const name = api.relative(copies, api.resolve(target)).split(/[\\/]/)[0];
  return COPY_NAME_RE.test(name) ? api.resolve(copies, name, value) : root;
}

function checkQaWriteTarget(target, ctx) {
  const api = pathApi(ctx);
  const fence = 'QA may only write inside the project e2e folder and .claude/engineering/qa/.';
  if (typeof target !== 'string' || target === '' || !api.isAbsolute(target)) {
    return deny(`${fence} The target must be an absolute path.`);
  }
  if (ctx.platform === 'win32' && (/^[\\/]{2}[?.]/.test(target) || /[*?<>|"]/.test(target) || /:/.test(target.slice(2)))) {
    return deny(`${fence} That path form is not accepted.`);
  }
  // Windows drops trailing dots and spaces from a segment (`e2e\.. \src` is `e2e\..\src`).
  if (ctx.platform === 'win32' && target.split(/[\\/]/).some((s) => s !== '.' && s !== '..' && /[. ]$/.test(s))) {
    return deny(`${fence} Path segments ending in a dot or space are not accepted.`);
  }
  const qaDir = api.resolve(ctx.projectDir, '.claude', 'engineering', 'qa');
  const roots = [qaDir];
  const e2e = e2eRoot(ctx, target);
  if (e2e) roots.push(e2e);
  if (!roots.some((r) => isInside(target, r, ctx.platform))) return deny(fence);

  if (isInside(target, qaDir, ctx.platform)) {
    // The allowed-hosts file is the host guard's own configuration.
    const rel = api.relative(qaDir, api.resolve(target));
    for (const seg of rel.split(/[\\/]/)) {
      const s = winSeg(seg);
      if (s === 'allowed-hosts.txt' || /~\d/.test(s)) {
        return deny('QA may not change the allowed-hosts file or use short (8.3) names in the qa folder.');
      }
    }
  }
  return ALLOW;
}

// The other roles write anywhere the user allows, except ~/.kgrtes.
function checkPrivateWrite(toolInput, ctx) {
  for (const k of ['file_path', 'notebook_path', 'path']) {
    const target = toolInput[k];
    if (typeof target !== 'string') continue;
    if (namesPrivate(target) || /\.kgrtes-copy\.json/i.test(target) || isInside(pathApi(ctx).resolve(ctx.projectDir, target), kgrtesHome(ctx.homeDir), ctx.platform)) {
      return deny(PRIVATE_MSG);
    }
  }
  return ALLOW;
}

// Every path the tool could write to must be inside the fence: a decoy
// `file_path` must not hide a `notebook_path` outside it.
function checkQaWrite(toolName, toolInput, ctx) {
  const keys = ['file_path', 'notebook_path', 'path'].filter((k) => toolInput[k] !== undefined);
  if (keys.length === 0 || (toolName === 'NotebookEdit' && toolInput.notebook_path === undefined)) {
    return deny('QA may only write inside the project e2e folder and .claude/engineering/qa/. The target path is missing.');
  }
  for (const k of keys) {
    const d = checkQaWriteTarget(toolInput[k], ctx);
    if (!d.allow) return d;
  }
  return ALLOW;
}

// ------------------------------------------------------------------- entry

const CANON = new Map(
  ['Bash', 'PowerShell', 'Read', 'Grep', 'Glob', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].map((n) => [n.toLowerCase(), n]),
);
const SHELLS = new Set(['Bash', 'PowerShell']);
const READS = new Set(['Read', 'Grep', 'Glob']);
const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// Throws when toolInput is not an object, or when a dependency throws, so the
// caller can fail closed. `deps` is { defaultBranch(projectDir), pushCheck(projectDir, branch), pushUrl(projectDir) }.
export function decideAgentPre(role, toolName, toolInput, ctx, deps = { defaultBranch, pushCheck: pushConfigProblem, pushUrl: effectivePushUrl }) {
  const name = CANON.get(String(toolName).toLowerCase()) ?? toolName;
  const qa = role === 'qa-engineer';
  const relevant = SHELLS.has(name) || WRITES.has(name) || (qa && READS.has(name));
  if (!relevant) return ALLOW;
  if (toolInput === null || typeof toolInput !== 'object' || Array.isArray(toolInput)) {
    throw new TypeError('tool_input must be an object');
  }

  if (SHELLS.has(name)) {
    const command = toolInput.command;
    if (typeof command !== 'string') return deny('The command must be a string.');
    const common = commonShellProblem(role, command, ctx, deps);
    if (common) return deny(common);
    if (qa) {
      const p = qaShellProblem(command, ctx);
      if (p) return deny(`QA shell refused. ${p} This does not end your run: use an allowed form or another tool, and go on.`);
    }
    return ALLOW;
  }
  if (READS.has(name)) return checkQaRead(name, toolInput, ctx);
  if (!qa) return checkPrivateWrite(toolInput, ctx);
  return checkQaWrite(name, toolInput, ctx);
}
