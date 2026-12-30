import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { buildArgs, toShellCommand } from '../../plugins/kgrtes/scripts/browser-server.mjs';

test('buildArgs pins Playwright MCP 0.0.84, isolated, storage caps, output dir under .kgrtes', () => {
  assert.deepEqual(buildArgs('/h'), [
    '-y', '@playwright/mcp@0.0.84', '--isolated', '--caps', 'storage', '--output-dir', join('/h', '.kgrtes'),
  ]);
});

test('toShellCommand quotes only arguments that contain spaces', () => {
  assert.equal(
    toShellCommand('npx', ['-y', '--output-dir', 'C:\\Users\\Jane Doe\\.kgrtes']),
    'npx -y --output-dir "C:\\Users\\Jane Doe\\.kgrtes"',
  );
  assert.equal(toShellCommand('npx', ['-y', 'x']), 'npx -y x');
});
