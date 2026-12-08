import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { erpnextGet, ErpnextError, type ErpnextConfig } from '../erpnext.js';
import { flag, itemRow, productSchema, toProduct } from './product.js';
import { itemInput, readOnlyAnnotations, toolResult } from './result.js';

const itemResponse = z.object({
  data: itemRow.extend({
    description: z.string().nullable(),
    is_stock_item: flag,
    disabled: flag,
  }),
});

export function registerProductInformation(server: McpServer, config: ErpnextConfig): void {
  server.registerTool('get_product_information', {
    description: 'Get product details for a known ERPNext item code: name, group, stock unit, description and stock/disabled flags. Use search_products to resolve a product name first.',
    inputSchema: itemInput,
    outputSchema: productSchema.extend({ description: z.string().nullable(), disabled: z.boolean() }),
    annotations: readOnlyAnnotations,
  }, async ({ itemCode }, ctx) => toolResult(async () => {
    const { data } = await erpnextGet(config, `Item/${encodeURIComponent(itemCode)}`, itemResponse, {}, ctx.mcpReq.signal);
    if (data.item_code !== itemCode) throw new ErpnextError('ERPNext returned an unexpected item code.');
    return {
      ...toProduct(data),
      description: data.description,
      disabled: Boolean(data.disabled),
    };
  }));
}
