import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { erpnextList, ErpnextError, type ErpnextConfig } from '../erpnext.js';
import { actualBinRow } from './get-product-inventory.js';
import { flag, itemFields, itemRow, productSchema, toProduct } from './product.js';
import { pagingInput, pagingOutput, readOnlyAnnotations, toolResult } from './result.js';

const itemCap = 100;
const binCap = 1000;
const binPageSize = 100;
const inventoryRow = productSchema.extend({
  actualQty: z.number(),
  hasBinRecords: z.boolean().describe('Whether ERPNext returned any visible Bin record for this item in the requested warehouse scope'),
});
const warehouseRow = z.object({ name: z.string().min(1), is_group: flag });
const binRow = actualBinRow.extend({ name: z.string().min(1) });

// Frappe stores Bin Float fields as DECIMAL(21,9) on MariaDB. Sum those decimals
// before converting back to a JSON number so, for example, 0.1 + 0.2 matches 0.3.
const binQuantity = new Intl.NumberFormat('en-US', {
  useGrouping: false, minimumFractionDigits: 9, maximumFractionDigits: 9,
});

async function stockTotals(config: ErpnextConfig, warehouse: string | null, signal: AbortSignal): Promise<Map<string, bigint>> {
  const totals = new Map<string, bigint>();
  const seen = new Set<string>();
  for (let offset = 0; offset <= binCap; offset += binPageSize) {
    const limit = Math.min(binPageSize, binCap + 1 - offset);
    const rows = await erpnextList(config, 'Bin', binRow, {
      fields: Object.keys(binRow.shape), filters: warehouse ? [['warehouse', '=', warehouse]] : [],
      orderBy: 'name asc', limit, offset,
    }, signal);
    if (offset + rows.length > binCap) {
      throw new ErpnextError(`Inventory search exceeds ${binCap} visible Bin records. Specify a narrower warehouse scope or check individual items.`);
    }
    for (const row of rows) {
      if (seen.has(row.name) || (warehouse && row.warehouse !== warehouse)) {
        throw new ErpnextError('ERPNext returned inconsistent Bin pages. Retry the inventory search.');
      }
      seen.add(row.name);
      const quantity = BigInt(binQuantity.format(row.actual_qty).replace('.', ''));
      totals.set(row.item_code, (totals.get(row.item_code) ?? 0n) + quantity);
    }
    if (rows.length < limit) break;
  }
  return totals;
}

export function registerSearchInventory(server: McpServer, config: ErpnextConfig): void {
  server.registerTool('search_inventory', {
    description: 'Find enabled stock items by total actual physical stock, across visible warehouses or in one named leaf warehouse. Use minQuantity and maxQuantity of 0 for exactly zero, or maxQuantityExclusive for strictly below a threshold. A zero with hasBinRecords=false means no visible Bin record in scope. Sorting and paging apply after aggregation. Excessively broad searches return an error. For per-warehouse details of one known item code, use get_product_inventory.',
    inputSchema: pagingInput.extend({
      minQuantity: z.number().optional().describe('Inclusive minimum actual quantity'),
      maxQuantity: z.number().optional().describe('Inclusive maximum actual quantity unless maxQuantityExclusive is true'),
      maxQuantityExclusive: z.boolean().default(false).describe('Use a strict upper bound when maxQuantity is supplied'),
      warehouse: z.string().trim().min(1).max(140).optional().describe('ERPNext leaf Warehouse document name, for example Stores - MCP. Omit for all visible warehouses.'),
      sort: z.enum(['itemCode', 'actualQtyAsc', 'actualQtyDesc']).default('itemCode').describe('Sort by item code or by actual quantity with item code as the tiebreaker'),
    }).refine(
      ({ minQuantity, maxQuantity, maxQuantityExclusive }) =>
        (maxQuantity !== undefined || !maxQuantityExclusive) &&
        (minQuantity === undefined || maxQuantity === undefined || (maxQuantityExclusive ? minQuantity < maxQuantity : minQuantity <= maxQuantity)),
      'Provide maxQuantity for an exclusive bound and use a non-empty quantity range.',
    ),
    outputSchema: pagingOutput.extend({
      warehouse: z.string().nullable().describe('The selected Warehouse name, or null for all warehouses visible to the API user'),
      products: z.array(inventoryRow),
    }),
    annotations: readOnlyAnnotations,
  }, async ({ minQuantity, maxQuantity, maxQuantityExclusive, warehouse, sort, limit, offset }, ctx) => toolResult(async () => {
    const signal = ctx.mcpReq.signal;
    let warehouseName: string | null = null;
    if (warehouse !== undefined) {
      const [match] = await erpnextList(config, 'Warehouse', warehouseRow, {
        fields: ['name', 'is_group'], filters: [['name', '=', warehouse]], orderBy: 'name asc', limit: 1,
      }, signal);
      if (!match) throw new ErpnextError('No visible ERPNext Warehouse matched. Check its document name and the API user’s permissions.');
      if (match.is_group) throw new ErpnextError('Select a leaf Warehouse. Group warehouses are not expanded.');
      warehouseName = match.name;
    }

    const items = await erpnextList(config, 'Item', itemRow, {
      fields: itemFields, filters: [['disabled', '=', 0], ['is_stock_item', '=', 1], ['has_variants', '=', 0]],
      orderBy: 'item_code asc', limit: itemCap + 1,
    }, signal);
    if (items.length > itemCap) {
      throw new ErpnextError(`Inventory search exceeds ${itemCap} visible enabled stock items. Use list_products and get_product_inventory to check individual items.`);
    }

    const totals = items.length ? await stockTotals(config, warehouseName, signal) : new Map<string, bigint>();
    const matches = items.map(row => ({
      ...toProduct(row),
      actualQty: Number(`${totals.get(row.item_code) ?? 0n}e-9`),
      hasBinRecords: totals.has(row.item_code),
    })).filter(({ actualQty }) =>
      (minQuantity === undefined || actualQty >= minQuantity) &&
      (maxQuantity === undefined || (maxQuantityExclusive ? actualQty < maxQuantity : actualQty <= maxQuantity)),
    );
    // Keep the Item query's stable code ordering for ties.
    if (sort === 'actualQtyAsc') matches.sort((a, b) => a.actualQty - b.actualQty);
    if (sort === 'actualQtyDesc') matches.sort((a, b) => b.actualQty - a.actualQty);
    const products = matches.slice(offset, offset + limit);
    return {
      warehouse: warehouseName, products, offset,
      nextOffset: offset + limit < matches.length ? offset + limit : null,
      ...(products.length === 0 && { message: 'No enabled stock items matched on this page in the visible warehouse scope.' }),
    };
  }));
}
