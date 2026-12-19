// Übung 2: Gerüst für das Tool get_product_inventory(itemCode).
// Liefert den Bestand eines Artikels pro Lager aus dem ERPNext-Doctype Bin (Tabelle tabBin).
// Hilfsfunktionen: erpnextGet (../erpnext.ts), itemInput, readOnlyAnnotations, toolResult (./result.ts).
// Registrieren in src/index.ts: registerProductInventory(server, config);
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { erpnextGet, type ErpnextConfig } from '../erpnext.js';
import { itemInput, readOnlyAnnotations, toolResult } from './result.js';

const binResponse = z.object({ data: z.array(z.object({
  warehouse: z.string(), actual_qty: z.number(), // TODO: weitere Felder?
})) });

export function registerProductInventory(server: McpServer, config: ErpnextConfig): void {
  server.registerTool('get_product_inventory', {
    description: 'TODO: Wofür soll das Modell dieses Tool nutzen, wofür nicht?',
    inputSchema: itemInput,
    annotations: readOnlyAnnotations,
  }, async ({ itemCode }, ctx) => toolResult(async () => {
    const { data } = await erpnextGet(config, 'Bin', binResponse, {
      filters: JSON.stringify([['item_code', '=', itemCode]]),
      fields: JSON.stringify(['warehouse', 'actual_qty']),
    }, ctx.mcpReq.signal);
    return { itemCode, warehouses: data }; // TODO: lesbare Feldnamen, leeres Ergebnis
  }));
}
