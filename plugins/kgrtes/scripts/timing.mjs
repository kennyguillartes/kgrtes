#!/usr/bin/env node
// How long each Kgrtes agent worked.
//
//   timing.mjs hook                      SubagentStop hook: one line per finished run
//   timing.mjs report <sprint file.md>   a summary in Markdown, for the final report
//
// The times come from the agent's own transcript, so nobody has to note or guess them. They
// go to <sprint file without .md>.timing.jsonl: role, packet, start and end. Never any text
// from the conversation. The hook never blocks or delays anything: on any problem it does nothing.
import { appendFileSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kgrtesRole } from './lib/agent-policy.mjs';

// The newest sprint that is not over; null when there is none.
export function activeSprint(projectDir) {
  const dir = join(projectDir, '.claude', 'engineering', 'sprints');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const sprints = names.filter((n) => n.endsWith('.md') && !/\.(?:ship|pr-body|group-[^.]*)\.md$/.test(n)).sort().reverse();
  for (const name of sprints) {
    const status = /^\|\s*Status\s*\|\s*([^|\n]*)/m.exec(readFileSync(join(dir, name), 'utf8'))?.[1] ?? '';
    if (!/^[`*]*(?:DONE|ABANDONED)\b/.test(status)) return join(dir, name);
  }
  return null;
}

const textOf = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) && !content.some((b) => b?.type === 'tool_result') ? content.map((b) => b?.text ?? '').join('\n') : '';

// { start, packet }: when the last message sent to the agent arrived (an agent can be asked to
// go on), and the packet its first message names.
export function readRun(transcript) {
  let start = null;
  let packet = null;
  let first = true;
  for (const line of transcript.split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.type !== 'user' || entry.isMeta || typeof entry.timestamp !== 'string') continue;
    const text = textOf(entry.message?.content);
    if (text === '') continue; // a tool's answer
    if (first) packet = /\bPacket: (T\d+)\b/.exec(text)?.[1] ?? /\b(?:report|escalation|request \S+) for (T\d+)\b/.exec(text)?.[1] ?? null;
    first = false;
    start = entry.timestamp;
  }
  return { start, packet };
}

export function record(input, env = process.env, now = new Date()) {
  const role = kgrtesRole(input?.agent_type);
  const sprint = role && activeSprint(env.CLAUDE_PROJECT_DIR || input.cwd || '.');
  if (!sprint) return null;
  const { start, packet } = readRun(readFileSync(input.agent_transcript_path, 'utf8'));
  if (start === null) return null;
  const row = { agent: String(input.agent_id ?? ''), role, packet, start, end: now.toISOString() };
  appendFileSync(sprint.replace(/\.md$/, '.timing.jsonl'), `${JSON.stringify(row)}\n`);
  return row;
}

const duration = (ms) => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return '<1 min';
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
};

const NAMES = { 'lead-engineer': 'Plan and plan fixes', builder: 'Build', reviewer: 'Review', 'qa-engineer': 'Test', 'release-engineer': 'Ship', retro: 'Reflect' };

export function report(jsonl) {
  const runs = new Map();
  for (const line of jsonl.split('\n')) {
    try {
      const r = JSON.parse(line);
      const from = Date.parse(r.start);
      const to = Date.parse(r.end);
      if (to >= from) runs.set(`${r.agent} ${r.start}`, { ...r, from, to, ms: to - from });
    } catch {
      // An incomplete line.
    }
  }
  const all = [...runs.values()];
  if (all.length === 0) return 'No times were recorded.';
  const sum = (rows) => rows.reduce((total, r) => total + r.ms, 0);
  const lines = ['| Step | Runs | Typical | Longest | Total |', '|---|---|---|---|---|'];
  for (const [role, name] of Object.entries(NAMES)) {
    const rows = all.filter((r) => r.role === role).sort((a, b) => a.ms - b.ms);
    if (rows.length === 0) continue;
    const longest = rows.at(-1);
    lines.push(`| ${name} | ${rows.length} | ${duration(rows[Math.floor((rows.length - 1) / 2)].ms)} | ${duration(longest.ms)}${longest.packet ? ` (${longest.packet})` : ''} | ${duration(sum(rows))} |`);
  }
  const packets = new Map();
  for (const r of all) if (r.packet) packets.set(r.packet, [...(packets.get(r.packet) ?? []), r]);
  const slowest = [...packets].sort((a, b) => sum(b[1]) - sum(a[1])).slice(0, 5).map(([id, rows]) => `${id} ${duration(sum(rows))} (${rows.length} ${rows.length === 1 ? 'run' : 'runs'})`);
  const marks = all.flatMap((r) => [[r.from, 1], [r.to, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  const most = Math.max(...marks.map(([, step]) => (now += step)));
  lines.push('');
  if (slowest.length > 0) lines.push(`- Packets that took the most work: ${slowest.join(', ')}`);
  lines.push(`- First agent started to last agent finished: ${duration(Math.max(...all.map((r) => r.to)) - Math.min(...all.map((r) => r.from)))}, pauses included; at most ${most} agents at once`);
  return lines.join('\n');
}

const isMain = () => {
  try {
    return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const [mode, sprint] = process.argv.slice(2);
  if (mode === 'hook') {
    try {
      record(JSON.parse(readFileSync(0, 'utf8')));
    } catch {
      // Timing is never worth a failed step.
    }
  } else if (mode === 'report' && sprint) {
    let jsonl = '';
    try {
      jsonl = readFileSync(sprint.replace(/\.md$/, '.timing.jsonl'), 'utf8');
    } catch {
      // Nothing recorded.
    }
    console.log(report(jsonl));
  } else {
    console.error(`usage: ${basename(process.argv[1])} hook | report <sprint file.md>`);
    process.exitCode = 1;
  }
}
