import * as z from 'zod/v4';

export const flag = z.union([z.literal(0), z.literal(1), z.boolean()]);

export const itemRow = z.object({
  item_code: z.string().min(1),
  item_name: z.string(),
  item_group: z.string(),
  stock_uom: z.string(),
  is_stock_item: flag,
});

export const itemFields = Object.keys(itemRow.shape);

export const productSchema = z.object({
  itemCode: z.string(), itemName: z.string(), itemGroup: z.string(),
  stockUom: z.string(), isStockItem: z.boolean(),
});

export function toProduct(row: z.infer<typeof itemRow>): z.infer<typeof productSchema> {
  return {
    itemCode: row.item_code,
    itemName: row.item_name,
    itemGroup: row.item_group,
    stockUom: row.stock_uom,
    isStockItem: Boolean(row.is_stock_item),
  };
}
