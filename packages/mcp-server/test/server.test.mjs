import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { connectServer } from './stdio-session.mjs';

const item = {
  item_code: 'MCP-EL-001', item_name: 'Wireless Mouse', item_group: 'Products',
  stock_uom: 'Nos', description: 'Compact wireless mouse for office use.',
  is_stock_item: 1, disabled: 0, has_variants: 0, internal_secret: 'must not be returned',
};
const row = warehouse => ({
  item_code: 'MCP-EL-001', warehouse, actual_qty: 48, projected_qty: 48, reserved_qty: 0,
});
const catalogItem = (item_code, item_name, fields = {}) => ({ ...item, item_code, item_name, ...fields });
const specialQuery = 'Mäuse & 100%_ \\ "?#+';
const items = [
  catalogItem('AAA', 'Deluxe Wireless Mouse'),
  catalogItem('DISABLED', 'USB-C', { disabled: 1 }),
  item,
  catalogItem('MCP-EL-003', 'USB-C Hub'),
  catalogItem('MCP-EL-006', 'USB-C Charger'),
  catalogItem('MCP-FR-001', `Set ${specialQuery}`, { item_group: 'Accessories', is_stock_item: false }),
  catalogItem('MCP-FR-002', `Set ${specialQuery.replace('%_', 'abcX')}`, { item_group: 'Accessories' }),
];
const stockBin = (name, item_code, warehouse, actual_qty) => ({
  name, item_code, warehouse, actual_qty, projected_qty: 200, reserved_qty: 30,
});
const bins = [
  stockBin('b01', 'AAA', 'Stores - MCP', 2),
  stockBin('b02', 'AAA', 'Second warehouse', 3),
  stockBin('b03', 'MCP-EL-001', 'Stores - MCP', 10),
  stockBin('b04', 'MCP-EL-001', 'Second warehouse', 5),
  stockBin('b05', 'MCP-EL-003', 'Stores - MCP', 0),
  stockBin('b06', 'MCP-FR-002', 'Stores - MCP', 0.1),
  stockBin('b07', 'MCP-FR-002', 'Second warehouse', 0.2),
  stockBin('b08', 'MCP-FR-001', 'Stores - MCP', -50),
  stockBin('b09', 'DISABLED', 'Stores - MCP', -99),
];
const warehouses = [
  { name: 'Stores - MCP', is_group: 0 }, { name: 'Second warehouse', is_group: 0 },
  { name: 'All Warehouses', is_group: 1 }, { name: 'Empty warehouse', is_group: 0 },
];
const sellingPrice = {
  name: 'price-0001', item_code: 'MCP-EL-001', price_list: 'Standard Selling', price_list_rate: 29.5,
  currency: 'EUR', selling: 1, buying: 0, uom: 'Nos', valid_from: '2026-01-01', valid_upto: '2027-01-01',
  customer: null, supplier: null, batch_no: null, packing_unit: 0,
};
const buyingPrice = {
  ...sellingPrice, name: 'price-0002', price_list: 'Supplier List & EUR', price_list_rate: 90,
  selling: false, buying: true, uom: 'Box', packing_unit: 10, valid_from: null, valid_upto: null,
  supplier: 'private-supplier-id', batch_no: 'private-batch-id',
};

function listResponse(url, rows) {
  const filters = JSON.parse(url.searchParams.get('filters') ?? '[]');
  const orFilters = JSON.parse(url.searchParams.get('or_filters') ?? '[]');
  const fields = JSON.parse(url.searchParams.get('fields'));
  const [sortKey, direction] = url.searchParams.get('order_by').split(' ');
  assert.equal(direction, 'asc');
  const matches = (entry, [field, operator, value]) => {
    const stored = entry[field];
    const equal = typeof stored === 'string' ? stored.toLowerCase() === value.toLowerCase() : stored === value;
    if (operator === '=') return equal;
    if (operator === '!=') return !equal;
    assert.equal(operator, 'like');
    assert.match(value, /^%.*%$/s);
    const literal = value.slice(1, -1).replace(/\\([\\%_])/g, '$1');
    return stored.toLowerCase().includes(literal.toLowerCase());
  };
  const offset = Number(url.searchParams.get('limit_start'));
  const limit = Number(url.searchParams.get('limit_page_length'));
  assert.ok(Number.isInteger(limit) && limit > 0);
  return { data: rows
    .filter(entry => filters.every(filter => matches(entry, filter)) && (!orFilters.length || orFilters.some(filter => matches(entry, filter))))
    .sort((a, b) => a[sortKey].localeCompare(b[sortKey]))
    .slice(offset, offset + limit)
    .map(entry => Object.fromEntries(fields.map(field => [field, entry[field]]))),
  };
}

await test('stdio server speaks MCP 2026-07-28 and exposes safe, read-only ERP tools', { timeout: 30_000 }, async t => {
  let behavior = 'normal';
  const requests = [];
  const http = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ url, method: req.method });
    assert.equal(req.headers.authorization, 'token test-key:test-secret');
    const respond = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (['401', '403', '500'].includes(behavior)) return respond(Number(behavior), { exception: 'test-secret: private ERP traceback' });
    if (behavior === 'invalid-json') { res.writeHead(200); return res.end('<html>not JSON</html>'); }
    if (behavior === 'invalid-shape') return respond(200, { data: { internal_secret: 'test-secret' } });
    if (behavior === 'bad-row') return respond(200, { data: [{ ...row('Other'), actual_qty: '48' }] });
    if (behavior === 'redirect') { res.writeHead(302, { Location: '/login' }); return res.end(); }
    if (url.pathname.startsWith('/api/resource/Item/')) {
      const code = decodeURIComponent(url.pathname.slice('/api/resource/Item/'.length));
      const record = items.find(row => row.item_code === code);
      return record ? respond(200, { data: record }) : respond(404, { exception: 'test-secret' });
    }
    if (url.pathname === '/api/resource/Item') {
      if (behavior === 'item-cap') {
        const catalog = Array.from({ length: 101 }, (_, i) => catalogItem(`CODE-${i}`, `Product ${i}`));
        return respond(200, listResponse(url, catalog));
      }
      const catalog = behavior === 'variant-template'
        ? [...items, catalogItem('TEMPLATE', 'Template Item', { has_variants: 1 })] : items;
      return respond(200, listResponse(url, catalog));
    }
    if (url.pathname === '/api/resource/Item%20Group') {
      return respond(200, listResponse(url, ['Products', 'Accessories', 'Empty Group'].map(name => ({ name }))));
    }
    if (url.pathname === '/api/resource/Warehouse') return respond(200, listResponse(url, warehouses));
    if (url.pathname === '/api/resource/Item%20Price') {
      if (behavior === 'price-forbidden') return respond(403, { exception: 'test-secret: private ERP traceback' });
      return respond(200, listResponse(url, [sellingPrice, buyingPrice]));
    }
    assert.equal(url.pathname, '/api/resource/Bin');
    const fields = JSON.parse(url.searchParams.get('fields'));
    if (fields.includes('name')) {
      if (behavior === 'paged-bins' || behavior === 'bin-cap') {
        const count = behavior === 'bin-cap' ? 1001 : 100;
        const rows = Array.from({ length: count }, (_, i) => stockBin(`bin${i}`, 'OLD-ITEM', `Warehouse ${i}`, 48));
        rows.push(stockBin('zz-last', 'MCP-EL-006', 'Second warehouse', 4));
        return respond(200, listResponse(url, rows));
      }
      return respond(200, listResponse(url, behavior === 'empty' ? [] : bins));
    }
    const requestedItem = JSON.parse(url.searchParams.get('filters'))[0][2];
    assert.deepEqual(fields, ['item_code', 'warehouse', 'actual_qty', 'projected_qty', 'reserved_qty']);
    if (requestedItem !== 'MCP-EL-001' || behavior === 'empty') return respond(200, { data: [] });
    const rows = behavior === 'paged' ? Array.from({ length: 102 }, (_, i) => row(`Warehouse ${i}`)) : [row('Stores - MCP'), row('Second warehouse')];
    const offset = Number(url.searchParams.get('limit_start'));
    return respond(200, { data: rows.slice(offset, offset + Number(url.searchParams.get('limit_page_length'))) });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => { http.closeAllConnections(); http.close(); });
  const { client, sent, stderr } = await connectServer({
    ERPNEXT_BASE_URL: `http://127.0.0.1:${http.address().port}`,
    ERPNEXT_API_KEY: 'test-key', ERPNEXT_API_SECRET: 'test-secret',
  });
  t.after(() => client.close());
  const call = (name, args = { itemCode: 'MCP-EL-001' }) => client.callTool({ name, arguments: args });
  const text = result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');

  await t.test('discovery lists all validated read-only tools', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
      'get_product_information', 'get_product_inventory', 'get_product_prices', 'list_products', 'search_inventory', 'search_products',
    ]);
    for (const tool of tools) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.ok(tool.outputSchema);
    }
    for (const tool of tools.filter(tool => tool.name.startsWith('get_product_'))) {
      assert.deepEqual(tool.inputSchema.required, ['itemCode']);
      assert.equal(tool.inputSchema.properties.itemCode.type, 'string');
    }
    const search = tools.find(tool => tool.name === 'search_products');
    assert.deepEqual(search.inputSchema.required, ['query']);
    assert.equal(search.inputSchema.properties.limit.maximum, 50);
    assert.equal(search.inputSchema.properties.limit.default, 10);
  });
  await t.test('search finds exact names before partial names and preserves real codes', async () => {
    const exact = await call('search_products', { query: '  Wireless Mouse  ' });
    assert.ok(!exact.isError, text(exact));
    assert.equal(exact.structuredContent.query, 'Wireless Mouse');
    assert.deepEqual(exact.structuredContent.products.map(product => product.itemCode), ['MCP-EL-001', 'AAA']);
    assert.deepEqual(exact.structuredContent.products[0], {
      itemCode: 'MCP-EL-001', itemName: 'Wireless Mouse', itemGroup: 'Products', stockUom: 'Nos', isStockItem: true,
    });
    const partial = await call('search_products', { query: 'reless Mou' });
    assert.deepEqual(partial.structuredContent.products.map(product => product.itemCode), ['AAA', 'MCP-EL-001']);
    const code = await call('search_products', { query: 'mcp-el-001' });
    assert.deepEqual(code.structuredContent.products.map(product => product.itemCode), ['MCP-EL-001']);
    const partialCode = await call('search_products', { query: 'EL-00' });
    assert.deepEqual(partialCode.structuredContent.products.map(product => product.itemCode), ['MCP-EL-001', 'MCP-EL-003', 'MCP-EL-006']);
  });
  await t.test('search returns ambiguous candidates, excludes disabled items, and respects result limits', async () => {
    const candidates = await call('search_products', { query: 'USB-C' });
    assert.deepEqual(candidates.structuredContent.products.map(product => product.itemCode), ['MCP-EL-003', 'MCP-EL-006']);
    assert.equal(candidates.structuredContent.hasMore, false);
    const limited = await call('search_products', { query: 'Wireless Mouse', limit: 1 });
    assert.deepEqual(limited.structuredContent.products.map(product => product.itemCode), ['MCP-EL-001']);
    assert.equal(limited.structuredContent.hasMore, true);
    const missing = await call('search_products', { query: 'Product unknown' });
    assert.deepEqual(missing.structuredContent.products, []);
    assert.equal(missing.structuredContent.hasMore, false);
    assert.match(missing.structuredContent.message, /No enabled products matched/);
  });
  await t.test('search validates input and encodes text and literal LIKE metacharacters', async () => {
    const before = requests.length;
    for (const args of [{}, { query: '' }, { query: '  ' }, { query: 'USB-C', limit: 0 }, { query: 'USB-C', limit: 51 }]) {
      assert.equal((await call('search_products', args)).isError, true);
    }
    assert.equal(requests.length, before);
    const special = await call('search_products', { query: specialQuery });
    assert.ok(!special.isError, text(special));
    assert.deepEqual(special.structuredContent.products.map(product => product.itemCode), ['MCP-FR-001']);
    const [exact, partial] = requests.slice(before).map(request => request.url);
    assert.match(exact.search, /M%C3%A4use\+%26\+100%25_/);
    assert.equal(exact.hash, '');
    assert.equal(JSON.parse(exact.searchParams.get('or_filters'))[0][2], specialQuery);
    assert.deepEqual(JSON.parse(partial.searchParams.get('or_filters')), [
      ['item_code', 'like', '%Mäuse & 100\\%\\_ \\\\ "?#+%'], ['item_name', 'like', '%Mäuse & 100\\%\\_ \\\\ "?#+%'],
    ]);
  });
  await t.test('listing returns enabled products with a stable page order and explicit continuation', async () => {
    const all = await call('list_products', {});
    assert.ok(!all.isError, text(all));
    assert.equal(all.structuredContent.itemGroup, null);
    assert.equal(all.structuredContent.nextOffset, null);
    assert.equal(all.structuredContent.products.length, 6);
    assert.ok(!all.structuredContent.products.some(product => product.itemCode === 'DISABLED'));
    const before = requests.length;
    const first = await call('list_products', { limit: 3 });
    assert.equal(first.structuredContent.nextOffset, 3);
    const last = await call('list_products', { limit: 3, offset: first.structuredContent.nextOffset });
    assert.equal(last.structuredContent.nextOffset, null);
    assert.deepEqual([...first.structuredContent.products, ...last.structuredContent.products], all.structuredContent.products);
    assert.deepEqual(requests.slice(before).map(({ url }) => [url.searchParams.get('limit_start'), url.searchParams.get('limit_page_length')]), [['0', '4'], ['3', '4']]);
  });
  await t.test('listing filters by exact group and distinguishes invalid groups and empty pages', async () => {
    const filtered = await call('list_products', { itemGroup: ' accessories ' });
    assert.ok(!filtered.isError, text(filtered));
    assert.equal(filtered.structuredContent.itemGroup, 'Accessories');
    assert.deepEqual(filtered.structuredContent.products.map(product => product.itemCode), ['MCP-FR-001', 'MCP-FR-002']);
    for (const args of [{ itemGroup: 'Empty Group' }, { offset: 20 }]) {
      const empty = await call('list_products', args);
      assert.deepEqual(empty.structuredContent.products, []);
      assert.equal(empty.structuredContent.nextOffset, null);
      assert.match(empty.structuredContent.message, /No enabled products/);
    }
    const invalid = await call('list_products', { itemGroup: 'Empty' });
    assert.equal(invalid.isError, true);
    assert.match(text(invalid), /No visible ERPNext Item Group/);
    const before = requests.length;
    for (const args of [{ itemGroup: '  ' }, { limit: 51 }, { offset: -1 }]) {
      assert.equal((await call('list_products', args)).isError, true);
    }
    assert.equal(requests.length, before);
  });
  await t.test('inventory filters summed actual stock and distinguishes missing from recorded zero', async () => {
    const low = await call('search_inventory', { maxQuantity: 10, maxQuantityExclusive: true, sort: 'actualQtyAsc' });
    assert.ok(!low.isError, text(low));
    assert.equal(low.structuredContent.warehouse, null);
    assert.deepEqual(low.structuredContent.products.map(({ itemCode, actualQty, hasBinRecords }) => [itemCode, actualQty, hasBinRecords]), [
      ['MCP-EL-003', 0, true], ['MCP-EL-006', 0, false], ['MCP-FR-002', 0.3, true], ['AAA', 5, true],
    ]);
    const zero = await call('search_inventory', { minQuantity: 0, maxQuantity: 0 });
    assert.deepEqual(zero.structuredContent.products.map(product => product.itemCode), ['MCP-EL-003', 'MCP-EL-006']);
    const fractional = await call('search_inventory', { minQuantity: 0.3, maxQuantity: 0.3 });
    assert.deepEqual(fractional.structuredContent.products.map(product => product.itemCode), ['MCP-FR-002']);
    behavior = 'variant-template';
    try {
      const withTemplate = await call('search_inventory', { minQuantity: 0, maxQuantity: 0 });
      assert.deepEqual(withTemplate.structuredContent.products, zero.structuredContent.products);
    } finally {
      behavior = 'normal';
    }
  });
  await t.test('inventory applies exact warehouse filters, threshold boundaries and result pagination', async () => {
    const exact = await call('search_inventory', { warehouse: 'stores - mcp', minQuantity: 10, maxQuantity: 10 });
    assert.ok(!exact.isError, text(exact));
    assert.equal(exact.structuredContent.warehouse, 'Stores - MCP');
    assert.deepEqual(exact.structuredContent.products.map(({ itemCode, actualQty }) => [itemCode, actualQty]), [['MCP-EL-001', 10]]);
    const below = await call('search_inventory', { warehouse: 'Stores - MCP', maxQuantity: 10, maxQuantityExclusive: true });
    assert.equal(below.structuredContent.products.length, 4);
    const args = { sort: 'actualQtyDesc', limit: 2 };
    const first = await call('search_inventory', args);
    assert.equal(first.structuredContent.nextOffset, 2);
    assert.deepEqual(first.structuredContent.products.map(({ itemCode, actualQty }) => [itemCode, actualQty]), [['MCP-EL-001', 15], ['AAA', 5]]);
    const second = await call('search_inventory', { ...args, offset: first.structuredContent.nextOffset });
    assert.equal(second.structuredContent.nextOffset, 4);
    assert.deepEqual(second.structuredContent.products.map(product => product.itemCode), ['MCP-FR-002', 'MCP-EL-003']);
    const last = await call('search_inventory', { ...args, offset: second.structuredContent.nextOffset });
    assert.equal(last.structuredContent.nextOffset, null);
    assert.deepEqual(last.structuredContent.products.map(product => product.itemCode), ['MCP-EL-006']);
    const empty = await call('search_inventory', { minQuantity: 100 });
    assert.deepEqual(empty.structuredContent.products, []);
    assert.match(empty.structuredContent.message, /No enabled stock items matched/);
  });
  await t.test('inventory considers every Bin page within the cap before assigning zero stock', async () => {
    const noBins = await call('search_inventory', { warehouse: 'Empty warehouse', minQuantity: 0, maxQuantity: 0 });
    assert.ok(!noBins.isError, text(noBins));
    assert.equal(noBins.structuredContent.products.length, 5);
    assert.ok(noBins.structuredContent.products.every(product => product.actualQty === 0 && !product.hasBinRecords));
    behavior = 'paged-bins';
    try {
      const before = requests.length;
      const result = await call('search_inventory', { maxQuantity: 0 });
      assert.ok(!result.isError, text(result));
      assert.deepEqual(result.structuredContent.products.map(product => product.itemCode), ['AAA', 'MCP-EL-001', 'MCP-EL-003', 'MCP-FR-002']);
      assert.deepEqual(requests.slice(before).filter(({ url }) => url.pathname.endsWith('/Bin')).map(({ url }) => url.searchParams.get('limit_start')), ['0', '100']);
    } finally {
      behavior = 'normal';
    }
  });
  await t.test('inventory rejects invalid scopes and refuses to report stock from a capped scan', async () => {
    for (const [args, message] of [
      [{ warehouse: 'Missing warehouse' }, /No visible ERPNext Warehouse/],
      [{ warehouse: 'All Warehouses' }, /leaf Warehouse/],
      [{ minQuantity: 10, maxQuantity: 1 }, /quantity range/],
      [{ maxQuantityExclusive: true }, /Provide maxQuantity/],
      [{ minQuantity: 0, maxQuantity: 0, maxQuantityExclusive: true }, /quantity range/],
    ]) {
      const result = await call('search_inventory', args);
      assert.equal(result.isError, true);
      assert.match(text(result), message);
    }
    for (const [mode, message] of [['item-cap', /exceeds 100 visible enabled stock items/], ['bin-cap', /exceeds 1000 visible Bin records/]]) {
      behavior = mode;
      try {
        const result = await call('search_inventory', { maxQuantity: 0 });
        assert.equal(result.isError, true);
        assert.equal(result.structuredContent, undefined);
        assert.match(text(result), message);
      } finally {
        behavior = 'normal';
      }
    }
  });
  await t.test('pricing returns configured records with distinct selling/buying flags and applicability', async () => {
    const selling = await call('get_product_prices', { itemCode: item.item_code, priceList: 'Standard Selling' });
    assert.ok(!selling.isError, text(selling));
    assert.deepEqual(selling.structuredContent, {
      itemCode: item.item_code, priceList: 'Standard Selling', offset: 0, nextOffset: null,
      prices: [{
        priceList: 'Standard Selling', rate: 29.5, currency: 'EUR', selling: true, buying: false,
        uom: 'Nos', validFrom: '2026-01-01', validUpto: '2027-01-01', packingUnit: 0,
        isCustomerSpecific: false, isSupplierSpecific: false, isBatchSpecific: false,
      }],
    });
    const both = await call('get_product_prices', { itemCode: item.item_code, priceList: null });
    assert.ok(!both.isError, text(both));
    assert.equal(both.structuredContent.prices.length, 2);
    assert.deepEqual(both.structuredContent.prices[1], {
      priceList: buyingPrice.price_list, rate: 90, currency: 'EUR', selling: false, buying: true,
      uom: 'Box', validFrom: null, validUpto: null, packingUnit: 10,
      isCustomerSpecific: false, isSupplierSpecific: true, isBatchSpecific: true,
    });
    assert.doesNotMatch(JSON.stringify(both), /private-supplier-id|private-batch-id/);
    const [pageOne, pageTwo] = await Promise.all([0, 1].map(offset =>
      call('get_product_prices', { itemCode: item.item_code, limit: 1, offset })));
    assert.equal(pageOne.structuredContent.nextOffset, 1);
    assert.equal(pageTwo.structuredContent.nextOffset, null);
    assert.deepEqual([...pageOne.structuredContent.prices, ...pageTwo.structuredContent.prices], both.structuredContent.prices);
    await call('get_product_prices', { itemCode: item.item_code, priceList: buyingPrice.price_list });
    assert.match(requests.at(-1).url.search, /Supplier\+List\+%26\+EUR/);
  });
  await t.test('pricing distinguishes unpriced items, invalid item codes, and permission errors', async () => {
    const noPrice = await call('get_product_prices', { itemCode: 'MCP-EL-003' });
    assert.ok(!noPrice.isError, text(noPrice));
    assert.deepEqual(noPrice.structuredContent.prices, []);
    assert.match(noPrice.structuredContent.message, /No visible configured Item Price/);
    const unknown = await call('get_product_prices', { itemCode: 'MADE-UP' });
    assert.equal(unknown.isError, true);
    assert.match(text(unknown), /not found/i);
    assert.equal(requests.at(-1).url.pathname, '/api/resource/Item/MADE-UP');
    const before = requests.length;
    for (const args of [{}, { itemCode: ' ' }, { itemCode: '..' }, { itemCode: item.item_code, priceList: '' }]) {
      assert.equal((await call('get_product_prices', args)).isError, true);
    }
    assert.equal(requests.length, before);
    behavior = 'price-forbidden';
    try {
      const result = await call('get_product_prices');
      assert.equal(result.isError, true);
      assert.match(text(result), /permission denied/i);
      assert.ok(!JSON.stringify(result).includes('test-secret'));
    } finally {
      behavior = 'normal';
    }
  });
  await t.test('product maps only business fields', async () => {
    const result = await call('get_product_information');
    assert.ok(!result.isError, text(result));
    assert.deepEqual(result.structuredContent, {
      itemCode: 'MCP-EL-001', itemName: 'Wireless Mouse', itemGroup: 'Products', stockUom: 'Nos',
      description: item.description, isStockItem: true, disabled: false,
    });
    assert.ok(!JSON.stringify(result).includes('internal_secret'));
  });
  await t.test('inventory returns all warehouses and follows pagination', async () => {
    const result = await call('get_product_inventory');
    assert.ok(!result.isError, text(result));
    assert.equal(result.structuredContent.warehouses.length, 2);
    assert.deepEqual(result.structuredContent.warehouses[0], { warehouse: 'Stores - MCP', actualQty: 48, projectedQty: 48, reservedQty: 0 });
    behavior = 'paged';
    const paged = await call('get_product_inventory');
    assert.equal(paged.structuredContent.warehouses.length, 102);
    assert.equal(paged.structuredContent.warehouses[101].warehouse, 'Warehouse 101');
    behavior = 'normal';
  });
  await t.test('schema rejects missing, empty, whitespace, wrong-type and dot-path item codes before HTTP', async () => {
    const before = requests.length;
    for (const tool of ['get_product_information', 'get_product_inventory']) {
      for (const args of [{}, { itemCode: '' }, { itemCode: '   ' }, { itemCode: 12 }, { itemCode: '..' }]) {
        const result = await call(tool, args);
        assert.equal(result.isError, true);
        assert.match(text(result), /itemCode|arguments/i);
      }
    }
    assert.equal(requests.length, before);
  });
  await t.test('not found is an error; no Bin rows are an explicit empty result', async () => {
    const missing = await call('get_product_information', { itemCode: 'MISSING' });
    assert.equal(missing.isError, true); assert.match(text(missing), /not found/i);
    const empty = await call('get_product_inventory', { itemCode: 'MISSING' });
    assert.ok(!empty.isError);
    assert.deepEqual(empty.structuredContent.warehouses, []);
    assert.match(empty.structuredContent.message, /No inventory records/);
  });
  await t.test('item codes and filters are URL encoded', async () => {
    await call('get_product_information', { itemCode: 'A/B ?#' });
    assert.equal(requests.at(-1).url.pathname, '/api/resource/Item/A%2FB%20%3F%23');
    const code = 'A" OR 1=1';
    await call('get_product_inventory', { itemCode: code });
    assert.deepEqual(JSON.parse(requests.at(-1).url.searchParams.get('filters')), [['item_code', '=', code]]);
  });
  await t.test('HTTP and malformed responses are understandable and do not expose upstream secrets', async () => {
    for (const [mode, message, tool] of [
      ['401', /authentication failed/i, 'get_product_information'],
      ['403', /permission denied/i, 'get_product_inventory'],
      ['500', /unavailable/i, 'get_product_information'],
      ['invalid-json', /invalid JSON/i, 'get_product_information'],
      ['invalid-shape', /unexpected response/i, 'get_product_information'],
      ['bad-row', /unexpected response/i, 'get_product_inventory'],
      ['redirect', /unavailable/i, 'get_product_information'],
    ]) {
      behavior = mode;
      const result = await call(tool);
      assert.equal(result.isError, true, mode); assert.match(text(result), message);
      assert.ok(!JSON.stringify(result).includes('test-secret'));
    }
    behavior = 'normal';
  });
  await t.test('requests carry modern metadata and never initialize a session', () => {
    const requests = sent.filter(message => message.method);
    assert.ok(requests.some(message => message.method === 'tools/call'));
    assert.ok(!requests.some(message => message.method === 'initialize'));
    for (const message of requests) {
      assert.equal(message.params._meta['io.modelcontextprotocol/protocolVersion'], '2026-07-28');
      assert.ok(message.params._meta['io.modelcontextprotocol/clientCapabilities']);
    }
    assert.ok(!stderr().includes('test-secret'));
  });
  await t.test('unavailable ERPNext produces a tool error', async () => {
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
    const result = await call('get_product_information');
    assert.equal(result.isError, true); assert.match(text(result), /unavailable/i);
  });
  assert.ok(requests.every(request => request.method === 'GET'));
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
