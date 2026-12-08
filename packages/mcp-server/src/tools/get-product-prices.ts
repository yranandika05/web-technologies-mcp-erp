import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { erpnextGet, erpnextList, ErpnextError, type ErpnextConfig } from '../erpnext.js';
import { flag, itemRow } from './product.js';
import { itemInput, pagingInput, pagingOutput, readOnlyAnnotations, toolResult } from './result.js';

const itemIdentity = z.object({ data: itemRow.pick({ item_code: true }) });
const nullableText = z.string().nullable();
const priceRow = z.object({
  item_code: z.string().min(1), price_list: z.string().min(1), price_list_rate: z.number(),
  currency: nullableText, buying: flag, selling: flag, uom: nullableText,
  valid_from: nullableText, valid_upto: nullableText, packing_unit: z.int().nullable(),
  customer: nullableText, supplier: nullableText, batch_no: nullableText,
});
const priceSchema = z.object({
  priceList: z.string(), rate: z.number(), currency: nullableText, buying: z.boolean(), selling: z.boolean(),
  uom: nullableText, validFrom: nullableText, validUpto: nullableText, packingUnit: z.int().nullable(),
  isCustomerSpecific: z.boolean(), isSupplierSpecific: z.boolean(), isBatchSpecific: z.boolean(),
});

export function registerProductPrices(server: McpServer, config: ErpnextConfig): void {
  server.registerTool('get_product_prices', {
    description: 'Get configured Item Price records for a known ERPNext item code, optionally restricted to an exact price list. Use search_products to resolve a product name first. Check selling/buying flags, currency, UOM, validity dates and applicability before quoting a rate. An empty page has no visible configured price records. Use nextOffset to continue.',
    inputSchema: itemInput.extend(pagingInput.shape).extend({
      priceList: z.string().trim().min(1).max(140).nullable().default(null).describe('Exact ERPNext Price List name, or null for all price lists'),
    }),
    outputSchema: pagingOutput.extend({ itemCode: z.string(), priceList: nullableText, prices: z.array(priceSchema) }),
    annotations: readOnlyAnnotations,
  }, async ({ itemCode, priceList, limit, offset }, ctx) => toolResult(async () => {
    const signal = ctx.mcpReq.signal;
    const { data: item } = await erpnextGet(config, `Item/${encodeURIComponent(itemCode)}`, itemIdentity, {}, signal);
    if (item.item_code !== itemCode) throw new ErpnextError('ERPNext returned an unexpected item code.');

    const rows = await erpnextList(config, 'Item Price', priceRow, {
      fields: Object.keys(priceRow.shape),
      filters: priceList ? [['item_code', '=', itemCode], ['price_list', '=', priceList]] : [['item_code', '=', itemCode]],
      orderBy: 'name asc', limit: limit + 1, offset,
    }, signal);
    if (rows.some(row => row.item_code !== itemCode)) {
      throw new ErpnextError('ERPNext returned a price record for an unexpected item code.');
    }
    const prices = rows.slice(0, limit).map(row => ({
      priceList: row.price_list, rate: row.price_list_rate, currency: row.currency || null,
      buying: Boolean(row.buying), selling: Boolean(row.selling), uom: row.uom || null,
      validFrom: row.valid_from || null, validUpto: row.valid_upto || null, packingUnit: row.packing_unit,
      isCustomerSpecific: Boolean(row.customer), isSupplierSpecific: Boolean(row.supplier), isBatchSpecific: Boolean(row.batch_no),
    }));
    return {
      itemCode, priceList, prices, offset,
      nextOffset: rows.length > limit ? offset + limit : null,
      ...(prices.length === 0 && { message: 'No visible configured Item Price records found on this page.' }),
    };
  }));
}
