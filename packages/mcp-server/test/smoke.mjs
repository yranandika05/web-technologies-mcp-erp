// Read-only smoke test against the real ERPNext instance and repository .env.
import assert from 'node:assert/strict';
import { connectServer } from './stdio-session.mjs';

const itemCode = 'MCP-EL-001';
let client;
try {
  ({ client } = await connectServer());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'get_product_information', 'get_product_inventory', 'get_product_prices', 'list_products', 'search_inventory', 'search_products',
  ]);
  console.log('PASS: stdio startup, MCP 2026-07-28 and all six tool definitions.');
  const call = (name, args) => client.callTool({ name, arguments: args });
  const text = result => result.content.map(block => block.text ?? '').join('\n');
  const search = await call('search_products', { query: 'Wireless Mouse' });
  assert.ok(!search.isError, text(search));
  const found = search.structuredContent.products.find(product => product.itemName === 'Wireless Mouse');
  assert.equal(found?.itemCode, itemCode);
  console.log('PASS: product name resolves to the demo ERPNext item code.');

  for (const name of ['get_product_information', 'get_product_inventory']) {
    const result = await call(name, { itemCode: found.itemCode });
    assert.ok(!result.isError, text(result));
    const data = result.structuredContent;
    assert.equal(data.itemCode, itemCode);
    if (name === 'get_product_information') {
      assert.equal(data.itemName, 'Wireless Mouse');
      assert.equal(data.isStockItem, true);
    } else {
      // Checks the stated demo quantity across returned warehouses; no warehouse name is hard-coded.
      assert.ok(data.warehouses.length > 0, 'The demo item has no inventory records.');
      assert.equal(data.warehouses.reduce((sum, row) => sum + row.actualQty, 0), 48);
      assert.equal(data.warehouses.reduce((sum, row) => sum + row.projectedQty, 0), 48);
      assert.equal(data.warehouses.reduce((sum, row) => sum + row.reservedQty, 0), 0);
    }
    console.log(`PASS: ${name}(${itemCode}).`);
  }
  const listed = await call('list_products', { itemGroup: found.itemGroup, limit: 50 });
  assert.ok(!listed.isError, text(listed));
  assert.ok(listed.structuredContent.products.some(product => product.itemCode === itemCode));
  const stock = await call('search_inventory', { minQuantity: 48, maxQuantity: 48, limit: 50 });
  assert.ok(!stock.isError, text(stock));
  assert.ok(stock.structuredContent.products.some(product => product.itemCode === itemCode && product.hasBinRecords));
  console.log('PASS: product listing and aggregated actual stock.');

  const prices = await call('get_product_prices', { itemCode: found.itemCode });
  if (prices.isError && /permission denied/i.test(text(prices))) {
    console.log('SKIP: the API user needs Item Price read permission to verify pricing.');
  } else {
    assert.ok(!prices.isError, text(prices));
    assert.equal(prices.structuredContent.itemCode, itemCode);
    assert.ok(Array.isArray(prices.structuredContent.prices));
    console.log(`PASS: pricing lookup returned ${prices.structuredContent.prices.length} visible records on the first page.`);
  }
  for (const name of ['get_product_information', 'get_product_inventory']) {
    const invalid = await call(name, { itemCode: '' });
    assert.equal(invalid.isError, true);
  }
  // Dot segments cannot be Item document names under this server's input schema;
  // this other non-empty value must be absent from the workshop dataset.
  const missingCode = '__MCP_SMOKE_MISSING_ITEM__';
  const missing = await call('get_product_information', { itemCode: missingCode });
  assert.equal(missing.isError, true);
  assert.match(JSON.stringify(missing.content), /not found/i);
  const empty = await call('get_product_inventory', { itemCode: missingCode });
  assert.ok(!empty.isError);
  assert.deepEqual(empty.structuredContent.warehouses, []);
  console.log('PASS: invalid arguments, missing item and empty inventory behavior.');
} catch (error) {
  console.error(`Smoke test failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client?.close();
}
