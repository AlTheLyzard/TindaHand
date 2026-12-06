"""Run from backend/:  python -m unittest tests.test_stock_sync

Every test uses the SAME session settings as production (database.SessionLocal:
autoflush=False). With the default autoflush=True a missed flush is invisible,
which is how the restock stock bug slipped through earlier tests.
"""
import os
import sys
import unittest
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import models  # noqa: E402
from database import Base  # noqa: E402


class StockSyncTest(unittest.TestCase):
    def setUp(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)  # = SessionLocal
        db = self.Session()
        db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        db.commit()
        db.close()
        self.owner = {"db_id": 1, "role": "owner"}

    def tearDown(self):
        self.engine.dispose()

    def add_product(self, pid, batches):
        """batches: list of (id, qty). product.stock starts as their sum."""
        db = self.Session()
        db.add(models.Product(id=pid, owner_id=1, name=pid, category=models.ProductCategory.snacks,
                              unit_price_centavos=1500, cost_centavos=1000, stock=sum(q for _, q in batches)))
        for bid, qty in batches:
            db.add(models.StockBatch(id=bid, product_id=pid, quantity=qty, no_expiry=True))
        db.commit()
        db.close()

    def stock_and_batches(self, pid):
        db = self.Session()
        try:
            p = db.get(models.Product, pid)
            return p.stock, sum(b.quantity for b in p.batches)
        finally:
            db.close()

    def test_restock_new_batch_into_empty_product_updates_stock_and_response(self):
        from routers.inventory import restock_product
        from schemas import RestockIn

        self.add_product("prod-1", [("b-old", 0)])           # sold out: lot kept at 0
        db = self.Session()
        out = restock_product("prod-1", RestockIn(quantity=10, stockDate="2026-12-06", expirationDate="noExpiry"),
                              db=db, current_user=self.owner)
        db.close()
        self.assertEqual(out.quantity, 10)
        self.assertEqual(self.stock_and_batches("prod-1"), (10, 10))   # product.stock == sum of batches == 10

        # What the app fetches next (GET /inventory/products) shows 10 for POS and Inventory alike.
        from routers.inventory import list_products

        db = self.Session()
        listed = [p for p in list_products(db=db, current_user=self.owner) if p.id == "prod-1"][0]
        db.close()
        self.assertEqual((listed.stock, sum(b.quantity for b in listed.batches)), (10, 10))

    def test_restock_adds_to_existing_stock(self):
        from routers.inventory import restock_product
        from schemas import RestockIn

        self.add_product("prod-2", [("b1", 5)])
        db = self.Session()
        restock_product("prod-2", RestockIn(quantity=10, stockDate="2026-12-06", expirationDate="2027-06-01"),
                        db=db, current_user=self.owner)
        db.close()
        self.assertEqual(self.stock_and_batches("prod-2"), (15, 15))

    def test_restock_into_an_existing_batch_id(self):
        from routers.inventory import restock_product
        from schemas import RestockIn

        self.add_product("prod-3", [("b1", 5)])
        db = self.Session()
        restock_product("prod-3", RestockIn(quantity=4, stockDate="2026-12-06", expirationDate="noExpiry", batchId="b1"),
                        db=db, current_user=self.owner)
        db.close()
        self.assertEqual(self.stock_and_batches("prod-3"), (9, 9))

    def test_create_product_with_batches_or_plain_stock(self):
        from routers.inventory import create_product
        from schemas import ProductCreate, StockBatchIn

        db = self.Session()
        a = create_product(ProductCreate(name="A", category="snacks", unitPriceCentavos=1500, costCentavos=1000,
                                         batches=[StockBatchIn(quantity=12, noExpiry=True), StockBatchIn(quantity=8, noExpiry=True)]),
                           db=db, current_user=self.owner)
        b = create_product(ProductCreate(name="B", category="snacks", unitPriceCentavos=1500, costCentavos=1000, stock=7),
                           db=db, current_user=self.owner)
        db.close()
        self.assertEqual(self.stock_and_batches(a.id), (20, 20))
        self.assertEqual(self.stock_and_batches(b.id), (7, 7))

    def test_update_and_delete_batch_keep_stock_in_sync(self):
        from routers.inventory import delete_batch, update_batch
        from schemas import BatchUpdate

        self.add_product("prod-4", [("b1", 5), ("b2", 6)])
        db = self.Session()
        update_batch("prod-4", "b1", BatchUpdate(quantity=2), db=db, current_user=self.owner)
        db.close()
        self.assertEqual(self.stock_and_batches("prod-4"), (8, 8))
        db = self.Session()
        delete_batch("prod-4", "b2", db=db, current_user=self.owner)
        db.close()
        self.assertEqual(self.stock_and_batches("prod-4"), (2, 2))

    def test_pos_checkout_stock_deduction_and_credit_deduction_keep_stock_in_sync(self):
        from routers.pos import _deduct_stock as pos_deduct
        from routers.receivables import _deduct_stock as debt_deduct

        self.add_product("prod-5", [("b1", 5), ("b2", 6)])
        db = self.Session()
        pos_deduct(db.get(models.Product, "prod-5"), 7, db)
        db.commit()
        db.close()
        self.assertEqual(self.stock_and_batches("prod-5"), (4, 4))
        db = self.Session()
        debt_deduct(db.get(models.Product, "prod-5"), 3)
        db.commit()
        db.close()
        self.assertEqual(self.stock_and_batches("prod-5"), (1, 1))


if __name__ == "__main__":
    unittest.main()
