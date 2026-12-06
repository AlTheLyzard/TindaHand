"""
Backfill product.opening_quantity / opening_cost_centavos for products created
before starting stock was tracked, so build_journal_entries() can post their
"Opening stock" entry (Dr Paninda / Cr Puhunan).

DEFAULT IS A READ-ONLY DRY RUN: it prints a report and writes nothing.

    # dry run (read-only) against any database:
    python scripts/backfill_opening_stock.py --database-url "<URL>" [--csv report.csv]

    # real run (only after the dry-run report was approved):
    python scripts/backfill_opening_stock.py --database-url "<URL>" --apply \
        --confirm-db <database name shown in the report> --expect-fills <N from the report>

How the starting quantity is worked out (per product, soft-deleted included):

    starting = current stock + units sold (POS sale lines)
                             + units lent on credit (receivable lines, debts WITHOUT a sale)
                             - units restocked (restock rows)

It is only trusted when ALL of these hold; otherwise the product is reported as
UNKNOWN and left NULL (no opening entry is posted for it):
    * product.created_at is known
    * product.stock equals the sum of its batches
    * the result is >= 0
    * batches created later than the product (restock batches) hold no more than was restocked
    * batches created with the product hold no more than the result
Unlogged manual batch edits/deletions cannot be detected, and the cost used is the
product's CURRENT cost (cost edits are not logged) — both are shown in the report.

Only products whose opening_quantity AND opening_cost_centavos are both NULL are ever
filled; filled products are skipped on re-runs.
"""

import argparse
import csv
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

CREATION_BATCH_WINDOW = timedelta(seconds=60)


def _parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--database-url", default=os.getenv("BACKFILL_DATABASE_URL"),
                   help="SQLAlchemy/Postgres URL (or set BACKFILL_DATABASE_URL). Required.")
    p.add_argument("--owner-id", type=int, help="Limit to one store (may_ari.id).")
    p.add_argument("--csv", help="Also write the report to this CSV file.")
    p.add_argument("--apply", action="store_true", help="Write the values. Default is a read-only dry run.")
    p.add_argument("--confirm-db", help="With --apply: the database name (must match the target).")
    p.add_argument("--expect-fills", type=int, help="With --apply: the FILL count from the approved report.")
    args = p.parse_args(argv)
    if not args.database_url:
        p.error("--database-url (or BACKFILL_DATABASE_URL) is required")
    if args.apply and (args.confirm_db is None or args.expect_fills is None):
        p.error("--apply requires --confirm-db and --expect-fills")
    return args


def _aware(dt):
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def analyse(session, models, owner_id=None):
    """Return one dict per product (read-only)."""
    from sqlalchemy import func

    Product, StockBatch = models.Product, models.StockBatch
    SaleLine, Restock = models.SaleLine, models.Restock
    DebtLine, Debt = models.CustomerDebtLine, models.CustomerDebt

    sold = dict(session.query(SaleLine.product_id, func.coalesce(func.sum(SaleLine.quantity), 0))
                .filter(SaleLine.product_id.isnot(None)).group_by(SaleLine.product_id).all())
    lent = dict(session.query(DebtLine.product_id, func.coalesce(func.sum(DebtLine.quantity), 0))
                .join(Debt, Debt.id == DebtLine.debt_id)
                .filter(DebtLine.product_id.isnot(None), Debt.sale_id.is_(None))
                .group_by(DebtLine.product_id).all())
    restocked = dict(session.query(Restock.product_id, func.coalesce(func.sum(Restock.quantity), 0))
                     .group_by(Restock.product_id).all())

    q = session.query(Product)   # NO is_deleted filter: past sales of deleted products still post COGS
    if owner_id is not None:
        q = q.filter(Product.owner_id == owner_id)

    rows = []
    for p in q.order_by(Product.owner_id, Product.created_at, Product.id).all():
        row = dict(owner_id=p.owner_id, product_id=p.id, name=p.name, deleted=bool(p.is_deleted),
                   created=str(_aware(p.created_at).date()) if p.created_at else "",
                   stock=p.stock or 0, sold=int(sold.get(p.id, 0)), lent=int(lent.get(p.id, 0)),
                   restocked=int(restocked.get(p.id, 0)), cost=p.cost_centavos or 0,
                   estimate=None, value=0, status="", reason="")
        if p.opening_quantity is not None or p.opening_cost_centavos is not None:
            row.update(status="SKIP", reason="already set", estimate=p.opening_quantity,
                       value=(p.opening_quantity or 0) * (p.opening_cost_centavos or 0))
            rows.append(row)
            continue

        batches = list(p.batches)
        created = _aware(p.created_at)
        creation = [b for b in batches if created and b.created_at and abs(_aware(b.created_at) - created) <= CREATION_BATCH_WINDOW]
        later = [b for b in batches if b not in creation]
        estimate = row["stock"] + row["sold"] + row["lent"] - row["restocked"]
        row["estimate"] = estimate

        problems = []
        if created is None:
            problems.append("no created_at")
        if row["stock"] != sum(b.quantity or 0 for b in batches):
            problems.append(f"stock {row['stock']} != batch total {sum(b.quantity or 0 for b in batches)}")
        if estimate < 0:
            problems.append("estimate is negative (stock was added another way)")
        if sum(b.quantity or 0 for b in later) > row["restocked"]:
            problems.append("restock batches hold more than was restocked")
        if sum(b.quantity or 0 for b in creation) > max(estimate, 0):
            problems.append("creation batches hold more than the estimate")

        if problems:
            row.update(status="UNKNOWN", reason="; ".join(problems), estimate=estimate if estimate >= 0 else None)
        else:
            row.update(status="FILL", value=estimate * row["cost"],
                       reason="cost is 0, so no entry will post" if row["cost"] == 0 else
                              ("starting quantity is 0" if estimate == 0 else ""))
        rows.append(row)
    return rows


def print_report(rows, db_label, mode):
    print(f"\nDatabase: {db_label}    Mode: {mode}\n")
    cols = ["owner_id", "product_id", "name", "deleted", "created", "stock", "sold", "lent", "restocked",
            "estimate", "cost", "value", "status", "reason"]
    widths = {c: max(len(c), *(len(str(r[c]) if r[c] is not None else "-") for r in rows)) if rows else len(c) for c in cols}
    widths["name"] = min(widths["name"], 28)
    widths["reason"] = min(widths["reason"], 60)
    line = "  ".join(c.upper().ljust(widths[c]) for c in cols)
    print(line); print("-" * len(line))
    for r in rows:
        cells = []
        for c in cols:
            v = "-" if r[c] is None else str(r[c])
            cells.append(v[:widths[c]].ljust(widths[c]))
        print("  ".join(cells))
    fills = [r for r in rows if r["status"] == "FILL"]
    unknown = [r for r in rows if r["status"] == "UNKNOWN"]
    skipped = [r for r in rows if r["status"] == "SKIP"]
    total = sum(r["value"] for r in fills)
    print(f"\nFILL: {len(fills)}   UNKNOWN: {len(unknown)}   SKIP (already set): {len(skipped)}   products: {len(rows)}")
    print(f"Opening stock that would post (Paninda up / Puhunan up): P{total / 100:,.2f}   [{total} centavos]")
    print(f"  of which soft-deleted products: P{sum(r['value'] for r in fills if r['deleted']) / 100:,.2f}")


def main(argv=None):
    args = _parse_args(argv if argv is not None else sys.argv[1:])

    # Point database.py at the requested DB BEFORE importing it, and make sure the
    # Railway/PG* variables on this machine cannot override that choice.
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
        # Refuse to run if the migration has not added the columns yet.
        cols = [c["name"] for c in sqlalchemy.inspect(conn).get_columns("product")]
        if "opening_quantity" not in cols or "opening_cost_centavos" not in cols:
            print("product.opening_quantity / opening_cost_centavos do not exist yet — deploy the backend first "
                  "(its startup migration adds them), then re-run.", file=sys.stderr)
            return 2

        if not args.apply:
            # Read-only: the database itself rejects any write on this connection.
            if dialect == "postgresql":
                conn.execute(sqlalchemy.text("SET TRANSACTION READ ONLY"))
            elif dialect == "sqlite":
                conn.execute(sqlalchemy.text("PRAGMA query_only = ON"))
        session = Session(bind=conn)
        rows = analyse(session, models, args.owner_id)
        print_report(rows, db_label, "APPLY" if args.apply else "DRY RUN (read-only, nothing written)")

        if args.csv:
            with open(args.csv, "w", newline="", encoding="utf-8") as fh:
                writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else ["empty"])
                writer.writeheader(); writer.writerows(rows)
            print(f"\nCSV written: {args.csv}")

        if not args.apply:
            session.close(); conn.rollback()
            print("\nDry run only. Nothing was changed.")
            return 0

        fills = [r for r in rows if r["status"] == "FILL"]
        if url.database != args.confirm_db:
            print(f"\nABORTED: --confirm-db {args.confirm_db!r} does not match the target database {url.database!r}.", file=sys.stderr)
            conn.rollback(); return 3
        if len(fills) != args.expect_fills:
            print(f"\nABORTED: the report now has {len(fills)} FILL rows but --expect-fills is {args.expect_fills}. "
                  "Data changed since the approved report — re-run the dry run.", file=sys.stderr)
            conn.rollback(); return 4

        updated = 0
        for r in fills:
            res = conn.execute(sqlalchemy.text(
                "UPDATE product SET opening_quantity = :q, opening_cost_centavos = :c "
                "WHERE id = :id AND opening_quantity IS NULL AND opening_cost_centavos IS NULL"),
                {"q": r["estimate"], "c": r["cost"], "id": r["product_id"]})
            updated += res.rowcount
        conn.commit()
        print(f"\nApplied: {updated} product(s) filled (only rows that were still NULL).")
        return 0


if __name__ == "__main__":
    sys.exit(main())
