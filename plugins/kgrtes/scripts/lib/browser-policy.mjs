// Host guard for the Kgrtes browser tools (PreToolUse and PostToolUse).
import { win32, posix } from 'node:path';
import { kgrtesHome, sessionsDir, isInside } from './paths.mjs';
import { loadAllowedHosts, isUrlAllowed } from './hosts.mjs';
import { getOffList, setOffList } from './state.mjs';
import { refsKgrtesPrivate } from './private.mjs';

export const BROWSER_PREFIX = 'mcp__plugin_kgrtes_browser__';

const deny = (reason) => ({ allow: false, reason });
const ALLOW = { allow: true };

function pathApi(ctx) {
  return ctx.platform === 'win32' ? win32 : posix;
}

function hostOf(url) {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function isAlwaysRefused(t) {
  return (
    t === 'browser_network_request' ||
    t.startsWith('browser_evaluate') ||
    t.startsWith('browser_run_code') ||
    t.startsWith('browser_cookie_') ||
    t.startsWith('browser_localstorage_') ||
    t.startsWith('browser_sessionstorage_')
  );
}

function checkUrl(url, ctx) {
  if (typeof url !== 'string' || !isUrlAllowed(url, loadAllowedHosts(ctx.projectDir))) {
    return deny(`navigation to ${typeof url === 'string' ? url : '(no url)'} is outside the allowed hosts.`);
  }
  return ALLOW;
}

// Throws when toolInput is not an object, so the caller can fail closed.
export function decideBrowserPre(toolName, toolInput, ctx) {
  if (!toolName.startsWith(BROWSER_PREFIX)) return ALLOW;
  const t = toolName.slice(BROWSER_PREFIX.length).toLowerCase();
  if (toolInput === null || typeof toolInput !== 'object' || Array.isArray(toolInput)) {
    throw new TypeError('tool_input must be an object');
  }

  // 1. Always refused.
  if (isAlwaysRefused(t)) {
    return deny(`${t} is refused: it could expose session values or bypass the host guard.`);
  }

  // 2. Off-list lock.
  const off = getOffList(ctx);
  if (off) {
    const lockReason = `the browser is off the allowed hosts (${off}); only browser_navigate to an allowed host, browser_navigate_back and browser_close are permitted until it returns.`;
    if (t === 'browser_navigate_back' || t === 'browser_close') return ALLOW;
    if (t === 'browser_navigate' && checkUrl(toolInput.url, ctx).allow) return ALLOW;
    return deny(lockReason);
  }

  // 3. Navigation. browser_navigate must carry an allowed url; any other tool
  //    that carries a url (browser_tabs with action new, or a future tool) must
  //    carry an allowed one too. browser_tabs new without a url opens about:blank.
  if (t === 'browser_navigate' || toolInput.url !== undefined) {
    const d = checkUrl(toolInput.url, ctx);
    if (!d.allow) return d;
  }

  // 4. Storage state files live in the sessions dir, nowhere else.
  if (t === 'browser_storage_state' || t === 'browser_set_storage_state') {
    const f = toolInput.filename;
    if (typeof f !== 'string' || f === '' || !pathApi(ctx).isAbsolute(f)) {
      return deny(`${t} needs an absolute filename inside the Kgrtes sessions directory.`);
    }
    if (!isInside(f, sessionsDir(ctx.homeDir), ctx.platform)) {
      return deny(`${t} may only use files inside the Kgrtes sessions directory.`);
    }
    return ALLOW;
  }

  // 5. Other file paths.
  if (toolInput.filename !== undefined) {
    const f = toolInput.filename;
    if (typeof f !== 'string' || f === '' || !pathApi(ctx).isAbsolute(f)) {
      return deny(`${t} needs an absolute filename inside the Kgrtes home directory.`);
    }
    const home = kgrtesHome(ctx.homeDir);
    if (!isInside(f, home, ctx.platform) || isInside(f, sessionsDir(ctx.homeDir), ctx.platform)) {
      return deny(`${t} may only write inside the Kgrtes home directory, never the sessions directory.`);
    }
  }
  if (toolInput.paths !== undefined) {
    if (!Array.isArray(toolInput.paths)) return deny(`${t} needs paths to be a list.`);
    for (const p of toolInput.paths) {
      if (typeof p !== 'string' || refsKgrtesPrivate(p) || isInside(p, kgrtesHome(ctx.homeDir), ctx.platform)) {
        return deny(`${t} may not read files from the Kgrtes home directory.`);
      }
    }
  }

  // 6. Otherwise allow.
  return ALLOW;
}

function pageUrlsOf(toolResponse) {
  let text;
  try {
    text = JSON.stringify(toolResponse);
  } catch {
    return [];
  }
  if (typeof text !== 'string') return [];
  // In the stringified form a line break is the two characters backslash-n,
  // so a URL ends at whitespace, a quote or a backslash.
  return [...text.matchAll(/- Page URL: ([^\s"\\]+)/g)].map((m) => m[1]);
}

export function extractPageUrl(toolResponse) {
  return pageUrlsOf(toolResponse)[0] ?? null;
}

export function decideBrowserPost(toolName, toolResponse, ctx) {
  // Every "- Page URL:" line counts, not just the first: page text can echo
  // such a line, and one off-list URL anywhere must keep the lock on.
  const urls = pageUrlsOf(toolResponse);
  if (urls.length === 0) return { block: false };
  const entries = loadAllowedHosts(ctx.projectDir);
  const bad = urls.find((u) => !isUrlAllowed(u, entries));
  if (bad === undefined) {
    setOffList(ctx, null);
    return { block: false };
  }
  try {
    setOffList(ctx, bad);
  } catch {
    // The block below still goes out: failing to save the lock must not let
    // an off-list landing pass unrecorded.
  }
  return {
    block: true,
    reason: `Left the allowed hosts: ${hostOf(bad)}. Navigate back or to an allowed host; other browser actions are refused until then.`,
  };
}
