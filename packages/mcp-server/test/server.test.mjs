// Exercise starting version: the server registers no tools yet (see README, "Exercise").
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { connectServer } from './stdio-session.mjs';

await test('stdio server speaks MCP 2026-07-28 and offers an empty tool list', { timeout: 30_000 }, async t => {
  const { client, sent } = await connectServer({
    ERPNEXT_BASE_URL: 'http://127.0.0.1:9', ERPNEXT_API_KEY: 'test-key', ERPNEXT_API_SECRET: 'test-secret',
  });
  t.after(() => client.close());

  await t.test('the tools capability is advertised and the list is empty', async () => {
    assert.ok(client.getServerCapabilities()?.tools);
    const { tools } = await client.listTools();
    assert.deepEqual(tools, []);
  });
  await t.test('an unknown tool is rejected', async () => {
    const result = await client.callTool({ name: 'get_product_inventory', arguments: { itemCode: 'MCP-EL-001' } })
      .catch(error => ({ isError: true, error }));
    assert.equal(result.isError, true);
  });
  await t.test('requests carry modern metadata and never initialize a session', () => {
    const requests = sent.filter(message => message.method);
    assert.ok(requests.some(message => message.method === 'tools/list'));
    assert.ok(!requests.some(message => message.method === 'initialize'));
    for (const message of requests) {
      assert.equal(message.params._meta['io.modelcontextprotocol/protocolVersion'], '2026-07-28');
    }
  });
});

await test('missing credentials fail at startup without stdout or secrets', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], {
    env: { ...process.env, ERPNEXT_BASE_URL: 'http://localhost:8080', ERPNEXT_API_KEY: '', ERPNEXT_API_SECRET: 'not-for-output' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(code, 1); assert.equal(stdout, '');
  assert.match(stderr, /Missing ERPNEXT_API_KEY/);
  assert.ok(!stderr.includes('not-for-output'));
});

await test('legacy initialization is rejected instead of silently using an older MCP revision', { timeout: 10_000 }, async t => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], {
    env: { ...process.env, ERPNEXT_BASE_URL: 'http://localhost:8080', ERPNEXT_API_KEY: 'test-key', ERPNEXT_API_SECRET: 'test-secret' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const lines = createInterface({ input: child.stdout });
  const answer = once(lines, 'line', { signal: t.signal });
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy-test', version: '1.0.0' },
    },
  }) + '\n');
  const [line] = await answer;
  const response = JSON.parse(line);
  assert.equal(response.id, 1);
  assert.ok(response.error);
  assert.match(JSON.stringify(response.error), /2026-07-28/);
  assert.equal(response.result, undefined);
  const closed = once(child, 'close');
  child.stdin.end();
  await closed;
  lines.close();
});
