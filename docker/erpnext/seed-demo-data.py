"""Seeds the ERPNext demo data from docs/*.csv (described in docs/demo-data.md).

Runs inside the backend container (started by scripts/seed-demo-data.sh):
    python - <site> <csv-dir> [--with-injection]  (cwd: ~/frappe-bench/sites)

Safe to run repeatedly: existing items are kept, an item only gets opening stock when it has
no stock ledger entries yet, and a price is only added when the item has none in that price list.
"""
import csv
import os
import sys

import frappe
from frappe import _
from frappe.utils import add_days, getdate, today

OPENING_DAYS_AGO = 60


def read_csv(path):
    # utf-8-sig: the CSVs were exported with a byte order mark.
    with open(path, encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


def resolve_company(name):
    if name and frappe.db.exists("Company", name):
        return name
    default = frappe.db.get_default("company")
    if not default:
        sys.exit("No company found. Finish the ERPNext setup wizard first.")
    return default


def resolve_warehouse(name, company, label="Stores"):
    """The CSV says "Stores - MCP"; ERPNext names its default warehouses in the site language."""
    if name and frappe.db.exists("Warehouse", name):
        return name
    warehouse = frappe.db.get_value(
        "Warehouse", {"company": company, "warehouse_name": _(label), "is_group": 0}, "name")
    if not warehouse:
        sys.exit(f'Warehouse "{name or label}" not found and company "{company}" has no "{_(label)}" warehouse.')
    return warehouse


def posting_fields(date):
    """Backdated entries need set_posting_time; today's entries use the current time."""
    if getdate(date) >= getdate(today()):
        return {}
    return {"set_posting_time": 1, "posting_date": date, "posting_time": "12:00:00"}


def seed_item_groups(rows):
    """Creates the item groups of the CSV below the root group ("All Item Groups" in the site language)."""
    root = frappe.db.get_value("Item Group", {"lft": 1}, "name")
    for group in sorted({row["Item Group"] for row in rows}):
        if not frappe.db.exists("Item Group", group):
            frappe.get_doc({"doctype": "Item Group", "item_group_name": group,
                            "parent_item_group": root, "is_group": 0}).insert()


def item_fields(row, warehouse):
    level = row.get("Reorder Level")
    reorder = [{"warehouse": warehouse, "warehouse_reorder_level": float(level),
                "warehouse_reorder_qty": float(row["Reorder Qty"]),
                "material_request_type": "Purchase"}] if level else []
    return {
        "item_name": row["Item Name"],
        "item_group": row["Item Group"],
        "stock_uom": row["Default Unit of Measure"],
        "is_stock_item": int(row["Maintain Stock"] or 0),
        "disabled": int(row.get("Disabled") or 0),
        "description": row["Description"],
        "reorder_levels": reorder,
    }


def sync_existing_item(row, warehouse):
    """Brings group, disabled flag and reorder level of an existing item in line with the CSV."""
    item = frappe.get_doc("Item", row["Item Code"])
    wanted = item_fields(row, warehouse)
    current_reorder = [(r.warehouse, r.warehouse_reorder_level, r.warehouse_reorder_qty) for r in item.reorder_levels]
    wanted_reorder = [(r["warehouse"], r["warehouse_reorder_level"], r["warehouse_reorder_qty"])
                      for r in wanted["reorder_levels"]]
    if (item.item_group, item.disabled, current_reorder) == (wanted["item_group"], wanted["disabled"], wanted_reorder):
        return False
    item.item_group = wanted["item_group"]
    item.disabled = wanted["disabled"]
    item.set("reorder_levels", wanted["reorder_levels"])
    item.save()
    return True


def seed_items(rows, warehouse):
    seed_item_groups(rows)
    created = updated = 0
    for row in rows:
        if frappe.db.exists("Item", row["Item Code"]):
            updated += sync_existing_item(row, warehouse)
            continue
        frappe.get_doc({"doctype": "Item", "item_code": row["Item Code"], **item_fields(row, warehouse)}).insert()
        created += 1
    print(f"Items: {created} created, {updated} updated, {len(rows) - created - updated} unchanged.")


def seed_stock(rows, company, warehouse):
    todo = [row for row in rows
            if not frappe.db.exists("Stock Ledger Entry", {"item_code": row["Item Code (Items)"], "is_cancelled": 0})]
    if not todo:
        print(f"Stock: all {len(rows)} items already have stock.")
        return
    entry = frappe.get_doc({
        "doctype": "Stock Entry",
        "stock_entry_type": "Material Receipt",
        "company": company,
        "to_warehouse": warehouse,
        "remarks": "MCP workshop demo data (scripts/seed-demo-data.sh)",
        **posting_fields(add_days(today(), -OPENING_DAYS_AGO)),
        "items": [{
            "item_code": row["Item Code (Items)"],
            "qty": float(row["Qty (Items)"]),
            "uom": row["UOM (Items)"],
            "conversion_factor": float(row["Conversion Factor (Items)"] or 1),
            "basic_rate": float(row["Basic Rate (as per Stock UOM) (Items)"]),
            "t_warehouse": warehouse,
        } for row in todo],
    })
    entry.insert()
    entry.submit()
    print(f"Stock: {len(todo)} items booked into {warehouse} ({entry.name}), "
          f"{len(rows) - len(todo)} already had stock.")


def seed_movements(rows, company, warehouses):
    """Books each movement as its own Stock Entry, marked by its key in the remarks.

    The posting date is "Days Ago" before today, but never before the item's opening stock: on
    an installation seeded before the movements existed they all land on later dates.
    """
    created = 0
    for row in sorted(rows, key=lambda r: -int(r["Days Ago"])):
        remarks = f"MCP demo movement {row['Key']}"
        if frappe.db.exists("Stock Entry", {"remarks": remarks, "docstatus": 1}):
            continue
        opening = frappe.db.get_value("Stock Ledger Entry", {"item_code": row["Item Code"], "is_cancelled": 0},
                                      "posting_date", order_by="posting_date asc")
        date = max(getdate(add_days(today(), -int(row["Days Ago"]))), getdate(opening or today()))
        source = warehouses.get(row["From"])
        target = warehouses.get(row["To"])
        item = {"item_code": row["Item Code"], "qty": float(row["Qty"]),
                "s_warehouse": source, "t_warehouse": target}
        if row["Rate"]:
            item["basic_rate"] = float(row["Rate"])
        entry = frappe.get_doc({
            "doctype": "Stock Entry",
            "stock_entry_type": row["Type"],
            "company": company,
            "from_warehouse": source,
            "to_warehouse": target,
            "remarks": remarks,
            "items": [item],
            **posting_fields(date),
        })
        entry.insert()
        entry.submit()
        created += 1
    print(f"Movements: {created} booked, {len(rows) - created} already there.")


def resolve_price_list(kind):
    """kind is "buying" or "selling"; the default lists are named in the site language."""
    names = frappe.get_all("Price List", filters={kind: 1, "enabled": 1}, pluck="name", order_by="creation")
    if not names:
        sys.exit(f"No enabled {kind} price list found.")
    return names[0]


def seed_prices(rows):
    created = 0
    for column, kind in (("Buying Rate", "buying"), ("Selling Rate", "selling")):
        price_list = resolve_price_list(kind)
        for row in rows:
            if frappe.db.exists("Item Price", {"item_code": row["Item Code"], "price_list": price_list}):
                continue
            frappe.get_doc({
                "doctype": "Item Price",
                "item_code": row["Item Code"],
                "price_list": price_list,
                "price_list_rate": float(row[column]),
            }).insert()
            created += 1
    print(f"Prices: {created} created, {2 * len(rows) - created} already there.")


def main(site, csv_dir, with_injection=False):
    def read(name):
        return read_csv(os.path.join(csv_dir, name))

    frappe.init(site=site, sites_path=".")
    frappe.connect()
    try:
        frappe.set_user("Administrator")
        # Translate "Stores" etc. like the setup wizard did.
        frappe.local.lang = frappe.db.get_default("lang") or "en"
        stock_rows = read("Stock Entry - Demo Material Receipts.csv")
        company = resolve_company(stock_rows[0]["Company"])
        stores = resolve_warehouse(stock_rows[0]["Default Target Warehouse"], company)
        seed_items(read("erpnext_dummy_items.csv"), stores)
        if with_injection:
            # A prompt-injection example for the workshop, only loaded on request.
            seed_items(read("demo-injection-item.csv"), stores)
        seed_stock(stock_rows, company, stores)
        warehouses = {"stores": stores, "finished": resolve_warehouse(None, company, "Finished Goods")}
        seed_movements(read("demo-stock-movements.csv"), company, warehouses)
        seed_prices(read("demo-item-prices.csv"))
        frappe.db.commit()
    finally:
        frappe.destroy()


if __name__ == "__main__":
    args = sys.argv[1:]
    flag = "--with-injection" in args
    args = [arg for arg in args if arg != "--with-injection"]
    if len(args) != 2:
        sys.exit("Usage: python - <site> <csv-dir> [--with-injection]")
    main(*args, with_injection=flag)
