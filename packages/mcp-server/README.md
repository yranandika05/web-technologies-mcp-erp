# ERPNext MCP Server

> **Übungsversion:** Auf diesem Branch sind noch keine Tools registriert; die Tool-Beschreibungen unten gelten für `main`. `npm test` und `npm run test:live` prüfen hier nur Start, MCP-Revision und die Verbindung zu ERPNext.

A small read-only TypeScript server. It calls the Frappe REST API directly using `src/erpnext.ts`; there is no separate ERP adapter package or application-side Host/Client here.

```text
MCP-capable AI application / MCP Client
                    ↓ stdio
                MCP Server
                    ↓ HTTP GET
          ERPNext / Frappe REST API
                    ↓
                 ERPNext
```

## Install and run

For the complete fresh-clone setup, demo data and Unsloth configuration, follow the [root getting-started guide](../../README.md). This page covers server development, protocol behavior and tests.

Use Node.js 22+ and npm. ERPNext must already be available, normally at `http://localhost:8080`. In the repository root `.env`, configure:

```dotenv
ERPNEXT_BASE_URL=http://localhost:8080
ERPNEXT_API_KEY=
ERPNEXT_API_SECRET=
```

Fill the two empty values with your API user's credentials. Grant read access to Item, Item Group, Bin, Warehouse and, for pricing, Item Price. Item and warehouse/company visibility also applies. The default `Stock User` role lacks Item Price read permission in ERPNext v16.55.0. See the [API reference](../../docs/erpnext-api-reference.md). Node loads the root `.env` relative to the server module, independent of the working directory. Existing process environment values take precedence. Keep dotenv values literal. Tool errors omit credentials and upstream exception bodies.

From `packages/mcp-server`:

```bash
npm ci
npm run build
npm start
```

`npm run dev` runs the TypeScript entry with `tsx`. `npm start` runs the compiled entry and waits for MCP requests. For a desktop host, use the absolute Node executable as its command and the absolute path to `packages/mcp-server/dist/index.js` as the argument. Launching Node directly keeps npm banners out of the protocol channel. Follow the [Unsloth Desktop connection guide](../../README.md#connect-unsloth-desktop).

## Tools

`?` marks an optional input or result field. Counts and offsets are integers. Quantity bounds are finite numbers and can be fractional or negative. Text inputs are trimmed. `query`, `itemGroup`, `warehouse` and `priceList` accept 1–140 characters when supplied as strings. `itemCode` is required for the three code-based tools and accepts a non-empty string other than the dot path segments `.` and `..`.

| Tool | Input object | Structured result |
| --- | --- | --- |
| `search_products` | `query: string`, `limit?: 1..50` (default 10) | `query: string`, `products: Product[]`, `hasMore: boolean`, `message?: string` |
| `list_products` | `itemGroup?: string`, `limit?: 1..50` (default 20), `offset?: int ≥ 0` (default 0) | `itemGroup: string or null`, `products: Product[]`, pagination fields |
| `get_product_information` | `itemCode: string` | `Product` fields plus `description: string or null`, `disabled: boolean` |
| `get_product_inventory` | `itemCode: string` | `itemCode: string`, `warehouses: WarehouseStock[]`, `message?: string` |
| `search_inventory` | `minQuantity?: number`, `maxQuantity?: number`, `maxQuantityExclusive?: boolean` (default false), `warehouse?: string`, `sort?: itemCode / actualQtyAsc / actualQtyDesc` (default `itemCode`), `limit?: 1..50` (default 20), `offset?: int ≥ 0` (default 0) | `warehouse: string or null`, `products: InventoryProduct[]`, pagination fields |
| `get_product_prices` | `itemCode: string`, `priceList?: string or null` (default null), `limit?: 1..50` (default 20), `offset?: int ≥ 0` (default 0) | `itemCode: string`, `priceList: string or null`, `prices: Price[]`, pagination fields |

- **Product** has `itemCode`, `itemName`, `itemGroup` and `stockUom` as strings, and `isStockItem` as a boolean.
- **WarehouseStock** has `warehouse` as a string and `actualQty`, `projectedQty` and `reservedQty` as numbers.
- **InventoryProduct** adds `actualQty: number` and `hasBinRecords: boolean` to the Product fields.
- **Price** has `priceList: string`, `rate: number`, `packingUnit: integer or null`, `currency`, `uom`, `validFrom` and `validUpto` as nullable strings, and `buying`, `selling`, `isCustomerSpecific`, `isSupplierSpecific` and `isBatchSpecific` as booleans. Dates use `YYYY-MM-DD` when set.
- **Pagination** returns `offset: integer`, `nextOffset: integer or null`, and `message?: string`. Use `nextOffset` with the same arguments to continue. `null` marks the final page for those filters and the API user's current visibility.

`search_products` returns enabled Item candidates and prefers exact name or code matches over substring matches. `hasMore: true` means the candidate list hit its limit. Refine the query or ask the user to clarify ambiguous candidates. Pass a returned `itemCode` to the code-based tools. Matching uses the catalogue's text and database collation. Translation, synonyms and spelling correction depend on the host model. `list_products` checks a supplied Item Group name, filters on direct membership, and returns a distinct error for unknown or inaccessible groups.

`get_product_inventory` returns each visible Bin, paging through ERPNext in batches of 100. An empty `warehouses` array leaves Item existence unconfirmed. `search_inventory` starts from visible enabled stock Items and excludes variant templates. It sums `actual_qty` across visible warehouses, or uses exactly one named leaf Warehouse. It keeps `hasBinRecords: false` for an item whose visible total is zero because no Bin was returned in scope. Hidden warehouse stock may still exist. Filtering, sorting and pagination operate on the aggregated product quantities. Use `maxQuantityExclusive: true` with `maxQuantity: 10` for strictly below ten, or both bounds at zero for exactly zero. Minimum bounds are inclusive and supplied bounds must form a non-empty range. The scan is capped at 100 eligible Items and 1,000 visible Bin rows in scope. Exceeding either cap returns a tool error. At the Bin cap, specifying one warehouse can narrow the scan. Reads across pages can reflect concurrent changes.

`get_product_prices` verifies the Item exists and returns the configured Item Price records visible to the API user. An empty price page can mean the item has no configured price in the requested list. A missing Item or permission failure produces a tool error. Check `selling`, currency, UOM, validity dates and applicability before quoting a rate. A record can be for buying, selling or both, and can be limited to a party or batch. The tool returns stored rates and dates, including expired and future records. ERPNext transaction pricing can also depend on price-list status, pricing rules, taxes and other transaction context. Demo Stock Entry Basic Rates are stock movement rates, so prices come exclusively from `Item Price`.

Successful results contain both `structuredContent` and JSON text. HTTP errors, malformed ERPNext responses and permission failures produce `isError: true` tool results. All ERP requests use GET, follow MCP cancellation and have a 20-second timeout per request. Redirects are rejected to protect API credentials.

## MCP revision and transport

The runtime dependency is pinned to `@modelcontextprotocol/server` **2.4.0**, with Zod v4 input/output schemas. The server uses the current [`serveStdio(factory)` entry](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio.html), `registerTool`, `supportedProtocolVersions: ['2026-07-28']` and `legacy: 'reject'`.

The SDK handles [2026-07-28 request metadata and wire behavior](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio); this code does not implement an initialization/session handshake. Only MCP JSON-RPC goes to stdout; startup/transport diagnostics go to stderr. Closing stdin shuts down the connection; SIGINT/SIGTERM also close the SDK handle.

A host must support the 2026-07-28 revision. The server rejects the legacy `initialize` exchange. The project previously verified the Unsloth Desktop connection and a code-based product prompt. Use the checklist below to verify the six-tool workflow and language handling with your installed version and model. See the official [v2 revision guide](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28.html).

## Development and live tests

```bash
npm test
npm run test:live
```

`npm test` uses Node's test runner, a loopback mock ERP server and the official test-only `@modelcontextprotocol/client` **2.4.0**. It launches the built server over stdio and checks all six tools, pagination, inventory scope limits, argument validation, HTTP errors, credential redaction, modern metadata and legacy rejection. It needs loopback access and runs independently of ERPNext.

`npm run test:live` uses the root `.env` against the real ERPNext instance, through the same stdio server. It expects the prepared demo Item `MCP-EL-001` to be **Wireless Mouse**, a stock Item, with totals of **29 actual**, **29 projected** and **0 reserved** units across returned warehouses (after the seeded stock movements, see [docs/demo-data.md](../../docs/demo-data.md)). These assertions live only in the test, not in the tools. If the dataset changes, review the assertions. The missing-item check assumes `__MCP_SMOKE_MISSING_ITEM__` does not exist. It verifies name resolution, listing, both inventory lookups, and price lookup when the API user has the required access. An empty `Item Price` page passes. A permission error is reported as a skipped pricing check. It also checks empty-code rejection and empty inventory for that missing code. The smoke test performs no writes and prints pass/fail summaries rather than credentials or complete ERP documents. A successful scripted test does not test LLM tool selection; use the [chat examples](../../README.md#6-test-the-complete-mcp-flow) for that separate check.

## Manual Unsloth Desktop checklist

1. Start the demo ERPNext instance, submit the demo stock entries, and build the MCP server with `npm run build`. Configure Unsloth Desktop using the [root guide](../../README.md#connect-unsloth-desktop) and confirm that all six tools appear. Use a tool-capable local model and record the Desktop and model versions with your results.
2. Ask each question in a fresh chat. Inspect the tool calls, arguments and ERP-backed tool results. For a name-based lookup, verify that the subsequent call uses `itemCode` from `search_products`. Compare the answer to the tool result and, where needed, the ERPNext item, stock or price record.
3. If a query matches several candidates or none, check that the answer reflects that result. Record whether the model translated or normalized the German wording successfully. For the pricing question, distinguish a missing configured price from a permission error.

| German question | Expected tool behavior |
| --- | --- |
| Wie viele Wireless Mäuse haben wir auf Lager? | `search_products` for `Wireless Mouse`, then `get_product_inventory` with returned `MCP-EL-001`. After the seeded movements the demo has 29 actual units (24 + 5). |
| Wie viel Bestand haben wir von der kabellosen Maus? | Verify whether the model translates the synonym to a catalogue term and uses the returned code. If unresolved, report the missing match. |
| Was ist eine Wireless Mouse für ein Produkt? | `search_products` then `get_product_information`. Use the ERPNext description and group. |
| Welche USB-C-Produkte haben wir? | `search_products` for `USB-C`. Expect multiple name/code matches in the demo. For an ambiguous single-product question, ask which candidate the user means. |
| Welche Produkte gibt es in unserem Sortiment? | `list_products`, following `nextOffset` if the answer is intended to be complete. |
| Welche Artikel haben weniger als 10 Stück auf Lager? | `search_inventory` with `maxQuantity: 10` and `maxQuantityExclusive: true`. Inspect the actual totals. |
| Welche Artikel sind ausverkauft? | `search_inventory` with both bounds at zero. Qualify the warehouse scope and distinguish missing visible Bins from explicit zero balances. |
| In welchen Lagern liegt die Wireless Mouse? | `search_products` then `get_product_inventory`. Use warehouse names and actual quantities from the result. |
| Was kostet die Wireless Mouse? | `search_products` then `get_product_prices`. Quote configured selling prices supported by the returned records or report unavailable price data. |
| Gib mir die Produktinformationen und den aktuellen Bestand der Wireless Mouse. | Resolve the code once and pass it to both `get_product_information` and `get_product_inventory`. |
| Wie viele Stück von MCP-EL-001 haben wir? | Call `get_product_inventory` directly with the supplied code. |
