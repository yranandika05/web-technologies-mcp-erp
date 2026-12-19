import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpClientManager } from '../dist/client-manager.js';
import { ERP_SERVER_SCRIPT, startMockErp } from './helpers/mock-erp.mjs';

// Exercise starting version: packages/mcp-server registers no tools yet, so only connection
// handling is tested here. Tool listing and routing are covered on main.

await test('one MCP client per configured server, also without tools', { timeout: 60_000 }, async t => {
  const erp = await startMockErp();
  t.after(erp.close);
  const server = name => ({ name, command: process.execPath, args: [ERP_SERVER_SCRIPT], env: erp.env, cwd: process.cwd() });
  const manager = await McpClientManager.connect([
    server('erp-a'),
    server('erp-b'),
    { name: 'broken', command: process.execPath, args: ['does-not-exist.js'], env: {}, cwd: process.cwd() },
  ]);
  t.after(() => manager.close());

  await t.test('status reports connected and failed servers', () => {
    const status = Object.fromEntries(manager.status().map(s => [s.name, s]));
    assert.equal(status['erp-a'].connected, true);
    assert.equal(status['erp-b'].connected, true);
    assert.equal(status['erp-a'].toolCount, 0);
    assert.equal(status.broken.connected, false);
    assert.match(status.broken.error, /\S/);
  });

  await t.test('a server without tools contributes an empty tool list', () => {
    assert.deepEqual(manager.listTools(), []);
  });

  await t.test('unknown tools give an error result instead of throwing', async () => {
    const result = await manager.callTool('nope__tool', {});
    assert.equal(result.isError, true);
    assert.match(result.text, /nope__tool/);
  });
});
