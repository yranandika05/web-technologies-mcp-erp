// Read-only smoke test against the real ERPNext instance and repository .env.
// Exercise starting version: checks startup, that no tools are registered yet, and that the
// service layer reaches ERPNext with the configured API key.
import assert from 'node:assert/strict';
import * as z from 'zod/v4';
import { erpnextGet, readConfig } from '../dist/erpnext.js';
import { connectServer } from './stdio-session.mjs';

let client;
try {
  ({ client } = await connectServer());
  const { tools } = await client.listTools();
  assert.deepEqual(tools, []);
  console.log('PASS: stdio startup with MCP 2026-07-28; no tools registered yet (exercise starting version).');
  const item = z.object({ data: z.object({ item_code: z.string(), item_name: z.string() }) });
  const { data } = await erpnextGet(readConfig(), 'Item/MCP-EL-001', item);
  assert.equal(data.item_name, 'Wireless Mouse');
  console.log('PASS: ERPNext is reachable and returns the demo item MCP-EL-001.');
} catch (error) {
  console.error(`FAIL: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await client?.close();
}
