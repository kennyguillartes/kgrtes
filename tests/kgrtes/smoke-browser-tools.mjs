// Manual smoke check (not part of `node --test`): starts the Kgrtes browser server the
// way Claude Code does, lists its MCP tools, and exits. Needs network access the first
// time (npx downloads the pinned @playwright/mcp). No browser window opens.
//   node tests/kgrtes/smoke-browser-tools.mjs
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../../plugins/kgrtes/scripts/browser-server.mjs', import.meta.url));
const child = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'inherit'] });
const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');

let buffer = '';
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id === 1) {
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    } else if (msg.id === 2) {
      const names = msg.result.tools.map((t) => t.name).sort();
      console.log(`count=${names.length}`);
      console.log(names.join(' '));
      child.kill();
      process.exit(0);
    }
  }
});

send({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kgrtes-smoke', version: '0' } },
});
setTimeout(() => { console.error('timeout: no tools/list reply within 90s'); child.kill(); process.exit(1); }, 90000);
