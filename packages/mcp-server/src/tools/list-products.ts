import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { erpnextList, ErpnextError, type ErpnextConfig } from '../erpnext.js';
import { itemFields, itemRow, productSchema, toProduct } from './product.js';
import { pagingInput, pagingOutput, readOnlyAnnotations, toolResult } from './result.js';

const groupRow = z.object({ name: z.string().min(1) });

export function registerListProducts(server: McpServer, config: ErpnextConfig): void {
  server.registerTool('list_products', {
    description: 'List enabled ERPNext products in pages, optionally filtered by an exact item group name. Use this to browse the catalogue. Fetch the next page using nextOffset with the same filters. To find a product by name or partial code, use search_products.',
    inputSchema: pagingInput.extend({
      itemGroup: z.string().trim().min(1).max(140).optional().describe('Exact ERPNext Item Group name, for example Products'),
    }),
    outputSchema: pagingOutput.extend({ itemGroup: z.string().nullable(), products: z.array(productSchema) }),
    annotations: readOnlyAnnotations,
  }, async ({ itemGroup, limit, offset }, ctx) => toolResult(async () => {
    const signal = ctx.mcpReq.signal;
    let group: string | null = null;
    if (itemGroup !== undefined) {
      const [match] = await erpnextList(config, 'Item Group', groupRow, {
        fields: ['name'], filters: [['name', '=', itemGroup]], orderBy: 'name asc', limit: 1,
      }, signal);
      if (!match) throw new ErpnextError('No visible ERPNext Item Group matched. Check the exact group name and the API user’s permissions.');
      group = match.name;
    }

    const rows = await erpnextList(config, 'Item', itemRow, {
      fields: itemFields,
      filters: group ? [['disabled', '=', 0], ['item_group', '=', group]] : [['disabled', '=', 0]],
      orderBy: 'item_code asc', limit: limit + 1, offset,
    }, signal);
    const products = rows.slice(0, limit).map(toProduct);
    return {
      itemGroup: group, products, offset,
      nextOffset: rows.length > limit ? offset + limit : null,
      ...(products.length === 0 && { message: 'No enabled products found on this page.' }),
    };
  }));
}
