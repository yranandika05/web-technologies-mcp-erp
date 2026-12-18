import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { erpnextList, type ErpnextConfig } from '../erpnext.js';
import { itemFields, itemRow, productSchema, toProduct } from './product.js';
import { readOnlyAnnotations, toolResult } from './result.js';

export function registerSearchProducts(server: McpServer, config: ErpnextConfig): void {
  server.registerTool('search_products', {
    description: 'Find ERPNext item codes by exact or partial product name or code. Use this before calling product details, inventory or prices when the user gives a name. The catalogue is in English and product names are singular: if the user names a product in another language or in the plural, translate the term to the English singular first (for example the German word Mäuse becomes mouse). If nothing matches, retry once with a shorter English term before reporting that nothing was found. Exact matches come first. Use the returned itemCode and clarify ambiguous matches with the user.',
    inputSchema: z.object({
      query: z.string().trim().min(1).max(140).describe('Product name, item code or text fragment, for example Wireless Mouse'),
      limit: z.int().min(1).max(50).default(10).describe('Maximum number of products to return'),
    }),
    outputSchema: z.object({
      query: z.string(), products: z.array(productSchema), hasMore: z.boolean(), message: z.string().optional(),
    }),
    annotations: readOnlyAnnotations,
  }, async ({ query, limit }, ctx) => toolResult(async () => {
    const signal = ctx.mcpReq.signal;
    const select = { fields: itemFields, orderBy: 'item_code asc' };
    const exact = await erpnextList(config, 'Item', itemRow, {
      ...select,
      filters: [['disabled', '=', 0]],
      orFilters: [['item_code', '=', query], ['item_name', '=', query]],
      limit: limit + 1,
    }, signal);

    // Keep literal search terms literal in MariaDB LIKE, then add the substring wildcards.
    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const partial = exact.length > limit ? [] : await erpnextList(config, 'Item', itemRow, {
      ...select,
      filters: [['disabled', '=', 0], ['item_code', '!=', query], ['item_name', '!=', query]],
      orFilters: [['item_code', 'like', pattern], ['item_name', 'like', pattern]],
      limit: limit + 1 - exact.length,
    }, signal);

    const products = [...exact, ...partial].slice(0, limit).map(toProduct);
    return {
      query, products, hasMore: exact.length + partial.length > limit,
      ...(products.length === 0 && { message: 'No enabled products matched the name or code. The catalogue is in English: retry once with the English singular term before telling the user that nothing was found.' }),
    };
  }));
}
