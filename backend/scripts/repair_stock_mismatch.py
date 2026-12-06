"""
Repair products whose stored stock disagrees with their batches.

Cause (fixed in routers/inventory.py): restocking added a new batch but left
product.stock unchanged, so POS (which reads product.stock) showed "Out of Stock"
while Inventory (which sums the batches) showed the restocked amount.

DEFAULT IS A READ-ONLY DRY RUN: it prints a report and writes nothing.

    # dry run (read-only):
    python scripts/repair_stock_mismatch.py --database-url "<URL>" [--csv report.csv]

    # real run (only after the dry-run report was approved):
    python scripts/repair_stock_mismatch.py --database-url "<URL>" --apply \
        --confirm-db <database name shown in the report> --expect-fixes <N from the report>

Rule (the same one the backend uses, _recalc_stock): batch total = sum of the
quantities of the product's batches that are > 0.
  * FIX    product has batch rows and stock != batch total  -> stock is set to the batch total
  * REVIEW product has NO batch rows but stock > 0 (legacy)   -> reported, never changed
Soft-deleted products are included. Each UPDATE only runs if the stock is still the value
shown in the report (WHERE stock = <reported>), so a concurrent sale is never overwritten.

Run this BEFORE scripts/backfill_opening_stock.py: that script works out starting
quantities from product.stock, so it must see the corrected numbers.
"""

import argparse
import csv
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--database-url", default=os.getenv("REPAIR_DATABASE_URL") or os.getenv("BACKFILL_DATABASE_URL"),
                   help="SQLAlchemy/Postgres URL (or set REPAIR_DATABASE_URL / BACKFILL_DATABASE_URL). Required.")
    p.add_argument("--owner-id", type=int, help="Limit to one store (may_ari.id).")
    p.add_argument("--csv", help="Also write the report to this CSV file.")
    p.add_argument("--apply", action="store_true", help="Write the corrections. Default is a read-only dry run.")
    p.add_argument("--confirm-db", help="With --apply: the database name (must match the target).")
    p.add_argument("--expect-fixes", type=int, help="With --apply: the FIX count from the approved report.")
    args = p.parse_args(argv)
    if not args.database_url:
        p.error("--database-url (or REPAIR_DATABASE_URL) is required")
    if args.apply and (args.confirm_db is None or args.expect_fixes is None):
        p.error("--apply requires --confirm-db and --expect-fixes")
    return args


def analyse(session, models, owner_id=None):
    """Return a dict per product whose stock != batch total (read-only), plus counts."""
    q = session.query(models.Product)   # soft-deleted included
    if owner_id is not None:
        q = q.filter(models.Product.owner_id == owner_id)
    rows, checked = [], 0
    for p in q.order_by(models.Product.owner_id, models.Product.name, models.Product.id).all():
        checked += 1
        batches = list(p.batches)
        total = sum(b.quantity for b in batches if b.quantity > 0)
        stock = p.stock or 0
        if stock == total:
            continue
        status = "FIX" if batches else "REVIEW"
        rows.append(dict(owner_id=p.owner_id, product_id=p.id, name=p.name, deleted=bool(p.is_deleted),
                         stock=stock, batch_total=total, batches=len(batches), diff=total - stock, status=status,
                         reason="" if batches else "no batch rows; legacy stock — not changed"))
    return rows, checked


def print_report(rows, checked, db_label, mode):
    print(f"\nDatabase: {db_label}    Mode: {mode}\n")
    cols = ["owner_id", "product_id", "name", "deleted", "stock", "batch_total", "batches", "diff", "status", "reason"]
    widths = {c: max(len(c), *(len(str(r[c])) for r in rows)) if rows else len(c) for c in cols}
    widths["name"] = min(widths["name"], 28)
    widths["reason"] = min(widths["reason"], 50)
    line = "  ".join(c.upper().ljust(widths[c]) for c in cols)
    print(line); print("-" * len(line))
    for r in rows:
        print("  ".join(str(r[c])[:widths[c]].ljust(widths[c]) for c in cols))
    fixes = [r for r in rows if r["status"] == "FIX"]
    print(f"\nproducts checked: {checked}   FIX: {len(fixes)}   REVIEW (not changed): {len(rows) - len(fixes)}   "
          f"in sync: {checked - len(rows)}")
    print(f"Net units that would be added to product.stock: {sum(r['diff'] for r in fixes):+d}")


def main(argv=None):
    args = _parse_args(argv if argv is not None else sys.argv[1:])

    # Point database.py at the requested DB BEFORE importing it; PG* variables on this
    # machine must not override that choice.
    for var in ("PGHOST", "RAILWAY_PRIVATE_DOMAIN", "PGUSER", "POSTGRES_USER", "PGPASSWORD", "POSTGRES_PASSWORD", "PGDATABASE", "POSTGRES_DB"):
        os.environ.pop(var, None)
    os.environ["DATABASE_URL"] = args.database_url

    import sqlalchemy
    from sqlalchemy.orm import Session
    import database
    import models

    engine = database.engine
    url = engine.url
    db_label = f"{url.drivername} host={url.host or '(local file)'} db={url.database}"
    dialect = engine.dialect.name

    with engine.connect() as conn:
        if not args.apply:
            # Read-only: the database itself rejects any write on this connection.
            if dialect == "postgresql":
                conn.execute(sqlalchemy.text("SET TRANSACTION READ ONLY"))
            elif dialect == "sqlite":
                conn.execute(sqlalchemy.text("PRAGMA query_only = ON"))
        session = Session(bind=conn)
        rows, checked = analyse(session, models, args.owner_id)
        print_report(rows, checked, db_label, "APPLY" if args.apply else "DRY RUN (read-only, nothing written)")

        if args.csv:
            with open(args.csv, "w", newline="", encoding="utf-8") as fh:
                writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else ["empty"])
                writer.writeheader(); writer.writerows(rows)
            print(f"\nCSV written: {args.csv}")

        if not args.apply:
            session.close(); conn.rollback()
            print("\nDry run only. Nothing was changed.")
            return 0

        fixes = [r for r in rows if r["status"] == "FIX"]
        if url.database != args.confirm_db:
            print(f"\nABORTED: --confirm-db {args.confirm_db!r} does not match the target database {url.database!r}.", file=sys.stderr)
            conn.rollback(); return 3
        if len(fixes) != args.expect_fixes:
            print(f"\nABORTED: the report now has {len(fixes)} FIX rows but --expect-fixes is {args.expect_fixes}. "
                  "Data changed since the approved report — re-run the dry run.", file=sys.stderr)
            conn.rollback(); return 4

        updated = 0
        for r in fixes:
            res = conn.execute(sqlalchemy.text(
                "UPDATE product SET stock = :total WHERE id = :id AND stock = :old"),
                {"total": r["batch_total"], "id": r["product_id"], "old": r["stock"]})
            updated += res.rowcount
        conn.commit()
        print(f"\nApplied: {updated} product(s) corrected (of {len(fixes)} in the report).")
        return 0 if updated == len(fixes) else 5


if __name__ == "__main__":
    sys.exit(main())
