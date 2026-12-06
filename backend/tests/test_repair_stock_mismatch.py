"""Run from backend/:  python -m unittest tests.test_repair_stock_mismatch"""
import os
import subprocess
import sys
import tempfile
import unittest

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BACKEND)

import models  # noqa: E402
from database import Base  # noqa: E402

SCRIPT = os.path.join(BACKEND, "scripts", "repair_stock_mismatch.py")


class RepairStockMismatchTest(unittest.TestCase):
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

        def product(pid, stock, batches, deleted=False):
            db.add(models.Product(id=pid, owner_id=1, name=pid, category=models.ProductCategory.snacks,
                                  unit_price_centavos=1500, cost_centavos=1000, stock=stock, is_deleted=deleted))
            for i, qty in enumerate(batches):
                db.add(models.StockBatch(id=f"{pid}-b{i}", product_id=pid, quantity=qty, no_expiry=True))

        product("sunsilk", 0, [0, 15])          # restocked 15, stock still 0  -> 15
        product("tuna", 5, [5, 5])              # 5 vs 10                       -> 10
        product("gone", 0, [4], deleted=True)   # soft-deleted, included        -> 4
        product("ok", 7, [3, 4])                # in sync: untouched
        product("legacy", 9, [])                # stock but no batch rows: REVIEW, never changed
        product("over", 12, [3, 4])             # stock higher than batches     -> 7
        db.commit()
        db.close()

    def tearDown(self):
        self.engine.dispose()
        self.tmp.cleanup()

    def run_script(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        return subprocess.run([sys.executable, SCRIPT, "--database-url", self.url, *args],
                              capture_output=True, text=True, cwd=BACKEND, env=env)

    def stocks(self):
        db = self.Session()
        try:
            return {p.id: p.stock for p in db.query(models.Product).all()}
        finally:
            db.close()

    def test_dry_run_lists_mismatches_and_writes_nothing(self):
        before = self.stocks()
        out = self.run_script()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.stocks(), before)
        self.assertIn("FIX: 4   REVIEW (not changed): 1   in sync: 1", out.stdout)
        for name in ("sunsilk", "tuna", "gone", "legacy", "over"):
            self.assertIn(name, out.stdout)

    def test_apply_guards_then_sets_stock_to_batch_total_only_for_fix_rows(self):
        self.assertEqual(self.run_script("--apply", "--confirm-db", "wrong", "--expect-fixes", "4").returncode, 3)
        self.assertEqual(self.run_script("--apply", "--confirm-db", self.path, "--expect-fixes", "3").returncode, 4)
        self.assertEqual(self.stocks()["sunsilk"], 0)   # aborted runs wrote nothing

        done = self.run_script("--apply", "--confirm-db", self.path, "--expect-fixes", "4")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.stocks(), {"sunsilk": 15, "tuna": 10, "gone": 4, "ok": 7, "legacy": 9, "over": 7})

        again = self.run_script()
        self.assertIn("FIX: 0", again.stdout)            # idempotent: nothing left to fix


if __name__ == "__main__":
    unittest.main()
