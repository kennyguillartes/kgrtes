# Sign-in step (spec §6.5)

Run by the main session (the sprint coordinator or `/qa`) when QA returns
`NEEDS SIGN-IN`. The owner types their own password. You never type it, never read the
saved session, and never put its path into a test, report or commit.

Inputs from QA's report: the sign-in URL and the host.

1. **Host allowed?** The host must be loopback or a line of
   `.claude/engineering/qa/allowed-hosts.txt`. If not, ask the owner whether to add it
   (never production); add it exactly as the owner names it, or stop.
2. **Session file path.** `<home>` from `node -p "require('os').homedir()"`; `<repo>` is
   the name of the folder that holds `.claude/engineering/`; `<host>_<port>` is the
   sign-in URL's host with every `:` written as `_` (e.g. `localhost_5173`; a URL without
   a port gives just the host name). The path is
   `<home>/.kgrtes/sessions/<repo>/<host>_<port>.json`, written with the platform's
   separator (`\` on Windows). The Playwright config finds the same file by itself.
3. **Open the browser.** Use only the Kgrtes browser tools: call
   `mcp__plugin_kgrtes_browser__browser_navigate` with the sign-in URL. Never another
   browser or browser plugin. If the page fails to load, the browser sits on an error
   page that the guard treats as off the allowed hosts: only `browser_navigate` to an
   allowed URL, `browser_navigate_back` and `browser_close` work. Navigate to the sign-in
   URL again, at most twice; still failing → stop for the owner (the app is probably not
   running; start it as in "The app" of the sprint skill or `/qa`, then retry).
4. **Ask the owner:** "A browser window is open at <sign-in URL>. Sign in there yourself,
   then tell me 'done'." Wait for "done". Do not take snapshots of the sign-in form while
   they type, and never fill a password field.
5. **Save.** Call `mcp__plugin_kgrtes_browser__browser_storage_state` with `filename` set
   to the absolute session path from step 2. Never read that file, never `cat`, Read,
   Grep or Glob it, and never quote anything from it.
6. **Record** in the sprint file's Stops table (kind: Security risk, "QA needs a sign-in",
   answer "owner signed in; session saved for <host>"), and dispatch QA again with the
   same brief.

If the sign-in redirects to a host that isn't allowed (an outside identity provider),
the guard locks the browser: call `mcp__plugin_kgrtes_browser__browser_navigate_back`,
tell the owner that signing in through an outside provider isn't supported, and stop.
When a saved session expires later, QA returns `NEEDS SIGN-IN` again and this step runs
again.
