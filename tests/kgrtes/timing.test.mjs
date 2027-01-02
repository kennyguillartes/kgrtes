import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeSprint, readRun, report } from '../../plugins/kgrtes/scripts/timing.mjs';

const script = fileURLToPath(new URL('../../plugins/kgrtes/scripts/timing.mjs', import.meta.url));
const user = (timestamp, content, more = {}) => JSON.stringify({ type: 'user', timestamp, message: { role: 'user', content }, ...more });
const sprintFile = (status) => `# Sprint\n\n| Field | Value |\n|---|---|\n| Status | ${status} |\n`;

function project(sprints) {
  const root = mkdtempSync(join(tmpdir(), 'kg-timing-'));
  const dir = join(root, '.claude', 'engineering', 'sprints');
  mkdirSync(dir, { recursive: true });
  for (const [name, status] of Object.entries(sprints)) writeFileSync(join(dir, name), sprintFile(status));
  return { root, dir };
}
const hook = (root, input) => spawnSync(process.execPath, [script, 'hook'], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });

test('the active sprint is the newest one that is not over', () => {
  const { root, dir } = project({ '2026-11-01-a.md': 'ACTIVE', '2026-11-02-b.md': 'STOPPED: uncertainty', '2026-11-03-c.md': 'DONE', '2026-11-02-b.ship.md': 'x' });
  assert.equal(activeSprint(root), join(dir, '2026-11-02-b.md'));
  assert.equal(activeSprint(project({ 'a.md': 'ABANDONED' }).root), null);
  assert.equal(activeSprint(mkdtempSync(join(tmpdir(), 'kg-none-'))), null);
});

test('a run starts at the last message sent to the agent, and names its packet', () => {
  const t = [
    user('2026-11-06T10:00:00.000Z', 'Repo: /x. Handoff: h.md. Packet: T3. Round: 1.'),
    user('2026-11-06T10:01:00.000Z', [{ type: 'tool_result', content: 'Packet: T9' }]),
    '{broken',
    user('2026-11-06T12:00:00.000Z', [{ type: 'text', text: 'go on' }]),
    user('2026-11-06T12:30:00.000Z', 'a reminder', { isMeta: true }),
  ].join('\n');
  assert.deepEqual(readRun(t), { start: '2026-11-06T12:00:00.000Z', packet: 'T3' });
  assert.equal(readRun(user('x', 'Mode: A (revision). Handoff: h. Reviewer escalation for T7, verbatim: …')).packet, 'T7');
});

test('the hook writes one line per run, with no text from the conversation', () => {
  const { root, dir } = project({ '2026-11-06-x.md': 'ACTIVE' });
  const transcript = join(root, 'agent.jsonl');
  writeFileSync(transcript, user(new Date(Date.now() - 120_000).toISOString(), 'Packet: T2. secret words'));
  const r = hook(root, { agent_type: 'kgrtes:builder', agent_id: 'a1', agent_transcript_path: transcript, cwd: root });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  const log = readFileSync(join(dir, '2026-11-06-x.timing.jsonl'), 'utf8');
  assert.match(log, /"role":"builder","packet":"T2"/);
  assert.doesNotMatch(log, /secret/);
  const out = spawnSync(process.execPath, [script, 'report', join(dir, '2026-11-06-x.md')], { encoding: 'utf8' }).stdout;
  assert.match(out, /\| Build \| 1 \| 2 min \| 2 min \(T2\) \| 2 min \|/);
});

test('the hook is silent when there is nothing to record or something is wrong', () => {
  const { root, dir } = project({ '2026-11-06-x.md': 'ACTIVE' });
  for (const input of ['', 'null', '{broken', { agent_type: 'Explore' }, { agent_type: 'kgrtes:builder' }, { agent_type: 'kgrtes:builder', agent_transcript_path: '/nope' }]) {
    const r = hook(root, input);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], JSON.stringify(input));
  }
  assert.equal(existsSync(join(dir, '2026-11-06-x.timing.jsonl')), false);
});

test('the report adds up runs per step and packet', () => {
  const row = (agent, role, packet, from, to) => JSON.stringify({ agent, role, packet, start: `2026-11-06T${from}:00.000Z`, end: `2026-11-06T${to}:00.000Z` });
  const text = report([row('1', 'lead-engineer', null, '08:00', '09:30'), row('2', 'builder', 'T1', '09:30', '09:40'), row('3', 'builder', 'T2', '09:30', '09:50'), row('3', 'builder', 'T2', '09:30', '10:00'), row('4', 'reviewer', 'T1', '09:40', '09:45'), 'broken'].join('\n'));
  assert.match(text, /\| Plan and plan fixes \| 1 \| 1 h 30 min \| 1 h 30 min \| 1 h 30 min \|/);
  assert.match(text, /\| Build \| 2 \| 10 min \| 30 min \(T2\) \| 40 min \|/);
  assert.match(text, /most work: T2 30 min \(1 run\), T1 15 min \(2 runs\)/);
  assert.match(text, /finished: 2 h 00 min, pauses included; at most 2 agents at once/);
  assert.equal(report(''), 'No times were recorded.');
});
