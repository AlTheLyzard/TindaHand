"""Run from backend/:  python -m unittest tests.test_backfill_opening_stock"""
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BACKEND)

import models  # noqa: E402
from database import Base  # noqa: E402

SCRIPT = os.path.join(BACKEND, "scripts", "backfill_opening_stock.py")
T0 = datetime(2026, 12, 1, 2, 0, tzinfo=timezone.utc)


class BackfillOpeningStockTest(unittest.TestCase):
    def setUp(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "store.db")
        self.url = f"sqlite:///{self.path}"
        self.engine = create_engine(self.url)
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        db = self.Session()
        db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))

        def product(pid, stock, cost=1000, deleted=False, opening=None):
            db.add(models.Product(id=pid, owner_id=1, name=pid, category=models.ProductCategory.snacks,
                                  unit_price_centavos=1500, cost_centavos=cost, stock=stock, is_deleted=deleted,
                                  opening_quantity=opening, opening_cost_centavos=cost if opening is not None else None,
                                  created_at=T0))

        def batch(bid, pid, qty, at=T0):
            db.add(models.StockBatch(id=bid, product_id=pid, quantity=qty, no_expiry=True, created_at=at))

        def sold(pid, qty):
            sale_id = f"sale-{pid}"
            db.add(models.Sale(id=sale_id, owner_id=1, total_centavos=1, occurred_at=T0 + timedelta(days=1)))
            db.add(models.SaleLine(sale_id=sale_id, product_id=pid, item_name=pid, unit_price_centavos=1500, quantity=qty))

        product("p1", 15); batch("b1", "p1", 15); sold("p1", 5)                       # 15 + 5 = 20
        product("p2", 0, deleted=True); sold("p2", 10)                                # deleted, sold out: 10
        product("p3", 4); batch("b3", "p3", 4); sold("p3", 2)                         # 4 + 2 - 10 restocked < 0
        db.add(models.Restock(id="r3", owner_id=1, product_id="p3", item_name="p3", quantity=10,
                              stock_date="2026-12-02", expiration_date="noExpiry"))
        product("p4", 9, opening=7); batch("b4", "p4", 9)                              # already set -> skipped
        product("p5", 14); batch("b5a", "p5", 6); batch("b5b", "p5", 8, at=T0 + timedelta(days=2))  # 14 + 6 - 10 = 10
        sold("p5", 6)
        db.add(models.Restock(id="r5", owner_id=1, product_id="p5", item_name="p5", quantity=10,
                              stock_date="2026-12-03", expiration_date="noExpiry"))
        product("p6", 5); batch("b6", "p6", 3)                                        # stock != batch total
        db.commit()
        db.close()

    def tearDown(self):
        self.engine.dispose()
        self.tmp.cleanup()

    def run_script(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        return subprocess.run([sys.executable, SCRIPT, "--database-url", self.url, *args],
                              capture_output=True, text=True, cwd=BACKEND, env=env)

    def openings(self):
        db = self.Session()
        try:
            return {p.id: (p.opening_quantity, p.opening_cost_centavos) for p in db.query(models.Product).all()}
        finally:
            db.close()

    def test_dry_run_reports_and_writes_nothing(self):
        before = self.openings()
        out = self.run_script()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.openings(), before)
        self.assertIn("FILL: 3   UNKNOWN: 2   SKIP (already set): 1", out.stdout)
        # p1 20 + p2 10 + p5 10 = 40 pcs at P10 = P400
        self.assertIn("P400.00", out.stdout)
        self.assertIn("of which soft-deleted products: P100.00", out.stdout)

    def test_apply_needs_matching_db_and_expected_count_then_fills_only_null_rows(self):
        self.assertEqual(self.run_script("--apply", "--confirm-db", "wrong", "--expect-fills", "3").returncode, 3)
        self.assertEqual(self.run_script("--apply", "--confirm-db", self.path, "--expect-fills", "2").returncode, 4)
        self.assertEqual(self.openings()["p1"], (None, None))  # aborted runs wrote nothing

        done = self.run_script("--apply", "--confirm-db", self.path, "--expect-fills", "3")
        self.assertEqual(done.returncode, 0, done.stderr)
        got = self.openings()
        self.assertEqual(got["p1"], (20, 1000))
        self.assertEqual(got["p2"], (10, 1000))     # soft-deleted product included
        self.assertEqual(got["p5"], (10, 1000))
        self.assertEqual(got["p4"], (7, 1000))      # already set: untouched
        self.assertEqual(got["p3"], (None, None))   # unknown: left NULL
        self.assertEqual(got["p6"], (None, None))

        again = self.run_script("--apply", "--confirm-db", self.path, "--expect-fills", "0")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.openings(), got)       # idempotent

        # The journal now includes the soft-deleted product's opening stock.
        from sqlalchemy.orm import sessionmaker

        from routers.financial import build_journal_entries

        db = sessionmaker(bind=self.engine)()
        ids = {e.id for e in build_journal_entries(db, 1)}
        db.close()
        self.assertIn("openstock-p2", ids)
        self.assertNotIn("openstock-p3", ids)


if __name__ == "__main__":
    unittest.main()
