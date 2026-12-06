"""Run from backend/:  python -m unittest tests.test_journal_order"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from routers.financial import sort_journal_entries  # noqa: E402
from schemas import JournalEntryOut  # noqa: E402


def entry(id_, date, at, lines=None):
    return JournalEntryOut(id=id_, date=date, description=id_, occurredAt=at, lines=lines or [])


class JournalOrderTest(unittest.TestCase):
    def test_sale_before_its_cogs_and_chronological_within_day(self):
        t1, t2 = "2026-12-05T01:00:00+00:00", "2026-12-05T03:00:00+00:00"
        shuffled = [
            entry("expense-9", "2026-12-05", t2),
            entry("cogs-1", "2026-12-05", t1),
            entry("sale-1", "2026-12-05", t1),
            entry("cogs-0", "2026-12-04", "2026-12-04T05:00:00+00:00"),
            entry("sale-0", "2026-12-04", "2026-12-04T05:00:00+00:00"),
        ]
        ids = [e.id for e in sort_journal_entries(shuffled)]
        self.assertEqual(ids, ["sale-0", "cogs-0", "sale-1", "cogs-1", "expense-9"])

    def test_ties_break_by_id_and_missing_timestamp_last(self):
        t = "2026-12-05T01:00:00+00:00"
        out = sort_journal_entries([
            entry("expense-b", "2026-12-05", t),
            entry("expense-a", "2026-12-05", t),
            entry("asset-entry-1", "2026-12-05", None),
        ])
        self.assertEqual([e.id for e in out], ["expense-a", "expense-b", "asset-entry-1"])


class StoreDebtJournalTest(unittest.TestCase):
    """A store debt is cash borrowed: Dr Cash / Cr Utang Ko (payables)."""

    def setUp(self):
        from datetime import datetime, timezone

        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base

        self.models = models
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        now = datetime(2026, 12, 5, 2, 0, tzinfo=timezone.utc)
        self.db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        self.db.add(models.StoreCreditor(id="c1", owner_id=1, name="Supplier"))
        self.db.add(models.StoreDebt(
            id="storedebt-1", owner_id=1, creditor_id="c1", name="Supplier",
            original_amount_centavos=35000, occurred_at=now,
        ))
        self.db.add(models.StoreDebtPayment(
            id="p1", owner_id=1, debt_id="storedebt-1", amount_centavos=10000,
            occurred_at=datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc),
        ))
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_debt_then_payment_nets_cash_and_payables(self):
        from routers.financial import build_journal_entries, cash_balance_from_entries

        entries = build_journal_entries(self.db, 1)
        debt = next(e for e in entries if e.id == "storedebt-storedebt-1")
        self.assertEqual(
            [(l.accountId, l.debit, l.credit) for l in debt.lines],
            [("cash", 35000, 0), ("payables", 0, 35000)],
        )
        self.assertFalse(any(l.accountId == "inventory" for e in entries for l in e.lines))

        # Cash: +₱350 borrowed, -₱100 paid = +₱250
        self.assertEqual(cash_balance_from_entries(entries), 25000)
        # Utang Ko: ₱350 credit - ₱100 debit = ₱250 owed
        payables = sum(l.credit - l.debit for e in entries for l in e.lines if l.accountId == "payables")
        self.assertEqual(payables, 25000)


class RestockJournalTest(unittest.TestCase):
    """Restock posts Dr Paninda / Cr Pera sa Kaha (cash) for the TOTAL cost."""

    def setUp(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base

        self.models = models
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        self.db.add(models.Product(
            id="prod-1", owner_id=1, name="Candy", category=models.ProductCategory.snacks,
            unit_price_centavos=1500, cost_centavos=1200, stock=0,
        ))
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _restock(self, id_, cost):
        self.db.add(self.models.Restock(
            id=id_, owner_id=1, product_id="prod-1", item_name="Candy", quantity=10,
            cost_centavos=cost, stock_date="2026-12-05", expiration_date="noExpiry",
        ))
        self.db.commit()

    def test_10_pcs_at_12_pesos_posts_120_pesos(self):
        from routers.financial import build_journal_entries, cash_balance_from_entries

        self._restock("restock-a", 12000)  # app sends unit ₱12.00 × 10 pcs
        entries = build_journal_entries(self.db, 1)
        entry = next(e for e in entries if e.id == "restock-restock-a")
        self.assertEqual(
            [(l.accountId, l.debit, l.credit) for l in entry.lines],
            [("inventory", 12000, 0), ("cash", 0, 12000)],
        )
        self.assertEqual(cash_balance_from_entries(entries), -12000)

    def test_missing_cost_falls_back_to_product_cost_times_quantity(self):
        from routers.financial import build_journal_entries

        self._restock("restock-b", None)
        entry = next(e for e in build_journal_entries(self.db, 1) if e.id == "restock-restock-b")
        self.assertEqual(
            [(l.accountId, l.debit, l.credit) for l in entry.lines],
            [("inventory", 12000, 0), ("cash", 0, 12000)],
        )


class BatchExpiryUpdateTest(unittest.TestCase):
    """PATCH /inventory/products/{id}/batches/{id} must persist a lot's expiry date."""

    def setUp(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base

        self.models = models
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        db = self.Session()
        db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        db.add(models.Product(
            id="prod-1", owner_id=1, name="tj cheesedog", category=models.ProductCategory.snacks,
            unit_price_centavos=1500, cost_centavos=1200, stock=5, expiration_date="2027-10-07",
        ))
        db.add(models.StockBatch(id="b1", product_id="prod-1", quantity=5, no_expiry=False, expiration_date="2027-10-07"))
        db.commit()
        db.close()

    def tearDown(self):
        self.engine.dispose()

    def test_new_expiry_persists_and_product_expiry_follows(self):
        from routers.inventory import update_batch
        from schemas import BatchUpdate

        db = self.Session()
        out = update_batch("prod-1", "b1", BatchUpdate(quantity=5, noExpiry=False, expirationDate="2027-04-01"),
                           db=db, current_user={"db_id": 1, "role": "owner"})
        self.assertEqual(out.batches[0].expirationDate, "2027-04-01")
        db.close()

        # A brand-new session = what a later fetch / re-login sees.
        db = self.Session()
        batch = db.query(self.models.StockBatch).filter_by(id="b1").one()
        self.assertEqual((batch.expiration_date, batch.no_expiry, batch.quantity), ("2027-04-01", False, 5))
        self.assertEqual(db.query(self.models.Product).filter_by(id="prod-1").one().expiration_date, "2027-04-01")
        db.close()

    def test_bad_date_rejected_and_no_expiry_clears(self):
        from fastapi import HTTPException

        from routers.inventory import update_batch
        from schemas import BatchUpdate

        db = self.Session()
        user = {"db_id": 1, "role": "owner"}
        with self.assertRaises(HTTPException):
            update_batch("prod-1", "b1", BatchUpdate(expirationDate="04/01/2027"), db=db, current_user=user)
        out = update_batch("prod-1", "b1", BatchUpdate(noExpiry=True), db=db, current_user=user)
        self.assertEqual((out.batches[0].noExpiry, out.batches[0].expirationDate), (True, None))
        db.close()


class RestockAfterSellOutTest(unittest.TestCase):
    """Sold out (0) -> restock 5 -> server stock is 5 and one unit can be sold."""

    def test_restock_after_sell_out_is_sellable(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base
        from routers.inventory import restock_product
        from routers.pos import _deduct_stock
        from schemas import RestockIn

        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        Session = sessionmaker(bind=engine)
        db = Session()
        db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        db.add(models.Product(id="prod-1", owner_id=1, name="Candy", category=models.ProductCategory.snacks,
                              unit_price_centavos=1500, cost_centavos=1200, stock=3))
        db.add(models.StockBatch(id="b1", product_id="prod-1", quantity=3, no_expiry=True))
        db.commit()
        _deduct_stock(db.get(models.Product, "prod-1"), 3, db)
        db.commit()
        self.assertEqual(db.get(models.Product, "prod-1").stock, 0)
        db.close()

        db = Session()
        restock_product("prod-1", RestockIn(quantity=5, stockDate="2026-12-06", expirationDate="noExpiry"),
                        db=db, current_user={"db_id": 1, "role": "owner"})
        db.close()

        db = Session()
        p = db.get(models.Product, "prod-1")
        self.assertEqual(p.stock, 5)  # what checkout validates against (p.stock >= quantity)
        _deduct_stock(p, 1, db)
        db.commit()
        self.assertEqual(db.get(models.Product, "prod-1").stock, 4)
        db.close()
        engine.dispose()


class DebtDueDateUpdateTest(unittest.TestCase):
    """PATCH /receivables/{id} sets/clears dueDate, scoped to the owner's store."""

    def setUp(self):
        from datetime import datetime, timezone

        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base

        self.models = models
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        db = self.Session()
        db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        db.add(models.MayAri(id=2, full_name="Other", email="p@example.com", password_hash="x"))
        db.add(models.CustomerDebt(  # POS partial-payment debt: sale_id set, no due date
            id="debt-pos", owner_id=1, sale_id="pos-1", name="Ana", original_amount_centavos=5000,
            amount_centavos=5000, borrowing=models.BorrowingKind.product, due_date=None,
            payment_status="unpaid", occurred_at=datetime(2026, 12, 5, tzinfo=timezone.utc),
        ))
        db.commit()
        db.close()

    def tearDown(self):
        self.engine.dispose()

    def _patch(self, due, owner_db_id=1, role="owner"):
        from routers.receivables import update_debt
        from schemas import CustomerDebtUpdate

        db = self.Session()
        user = {"db_id": owner_db_id, "role": role, "owner_db_id": None}
        try:
            return update_debt("debt-pos", CustomerDebtUpdate(dueDate=due), db=db, current_user=user)
        finally:
            db.close()

    def test_set_persists_then_clear(self):
        out = self._patch("2026-12-20")
        self.assertEqual(out.dueDate, "2026-12-20")
        db = self.Session()  # fresh session = what a later fetch / re-login sees
        self.assertEqual(db.get(self.models.CustomerDebt, "debt-pos").due_date, "2026-12-20")
        db.close()
        self.assertIsNone(self._patch(None).dueDate)

    def test_invalid_date_and_other_store_rejected(self):
        from fastapi import HTTPException

        with self.assertRaises(HTTPException) as bad:
            self._patch("12/20/2026")
        self.assertEqual(bad.exception.status_code, 422)
        with self.assertRaises(HTTPException) as other:
            self._patch("2026-12-20", owner_db_id=2)
        self.assertEqual(other.exception.status_code, 404)

    def test_kahera_token_resolves_to_its_owner(self):
        from routers.receivables import update_debt
        from schemas import CustomerDebtUpdate

        db = self.Session()
        out = update_debt("debt-pos", CustomerDebtUpdate(dueDate="2026-12-21"), db=db,
                          current_user={"db_id": 99, "role": "cashier", "owner_db_id": 1})
        self.assertEqual(out.dueDate, "2026-12-21")
        db.close()


class OpeningStockJournalTest(unittest.TestCase):
    """Starting stock posts Dr Paninda / Cr Puhunan; later sales reduce Paninda."""

    def setUp(self):
        from datetime import datetime, timezone

        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base

        self.models = models
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        made = datetime(2026, 12, 1, 2, 0, tzinfo=timezone.utc)
        self.db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        self.db.add(models.Product(  # added with 20 pcs at P10 cost
            id="prod-1", owner_id=1, name="Candy", category=models.ProductCategory.snacks,
            unit_price_centavos=1500, cost_centavos=1000, stock=15,
            opening_quantity=20, opening_cost_centavos=1000, created_at=made,
        ))
        self.db.add(models.Product(  # created before opening stock was tracked: unknown
            id="prod-old", owner_id=1, name="Old", category=models.ProductCategory.snacks,
            unit_price_centavos=1500, cost_centavos=1000, stock=7, created_at=made,
        ))
        self.db.add(models.Sale(
            id="sale-1", owner_id=1, total_centavos=7500, remaining_centavos=0,
            occurred_at=datetime(2026, 12, 2, 2, 0, tzinfo=timezone.utc),
        ))
        self.db.add(models.SaleLine(sale_id="sale-1", product_id="prod-1", item_name="Candy",
                                    unit_price_centavos=1500, quantity=5))
        self.db.add(models.SaleTender(sale_id="sale-1", method="cash", received_centavos=7500))
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_20_pcs_at_10_pesos_sell_5_leaves_paninda_150_and_puhunan_200(self):
        from routers.financial import build_journal_entries

        entries = build_journal_entries(self.db, 1)
        opening = [e for e in entries if e.id.startswith("openstock-")]
        self.assertEqual([e.id for e in opening], ["openstock-prod-1"])  # unknown product posts nothing
        self.assertEqual(opening[0].date, "2026-12-01")
        self.assertEqual([(l.accountId, l.debit, l.credit) for l in opening[0].lines],
                         [("inventory", 20000, 0), ("capital", 0, 20000)])

        def net(account):
            return sum(l.debit - l.credit for e in entries for l in e.lines if l.accountId == account)

        self.assertEqual(net("inventory"), 15000)      # P200 in, P50 cost of the 5 sold -> P150
        self.assertEqual(-net("capital"), 20000)       # Puhunan +P200
        self.assertEqual(net("cash"), 7500)            # opening stock is not a cash movement


class OpeningStockCapturedAtCreationTest(unittest.TestCase):
    """create_product stores the starting quantity/cost once; later edits don't change them."""

    def test_recorded_at_creation_and_unchanged_by_edit_or_restock(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker

        import models
        from database import Base
        from routers.financial import build_journal_entries
        from routers.inventory import create_product, restock_product, update_product
        from schemas import ProductCreate, ProductUpdate, RestockIn, StockBatchIn

        engine = create_engine("sqlite://")
        Base.metadata.create_all(engine)
        db = sessionmaker(bind=engine)()
        db.add(models.MayAri(id=1, full_name="Owner", email="o@example.com", password_hash="x"))
        db.commit()
        user = {"db_id": 1, "role": "owner"}
        created = create_product(ProductCreate(
            name="Candy", category="snacks", unitPriceCentavos=1500, costCentavos=1000,
            batches=[StockBatchIn(quantity=12, noExpiry=True), StockBatchIn(quantity=8, noExpiry=True)],
        ), db=db, current_user=user)
        update_product(created.id, ProductUpdate(costCentavos=2000), db=db, current_user=user)
        restock_product(created.id, RestockIn(quantity=5, stockDate="2026-12-06", expirationDate="noExpiry"),
                        db=db, current_user=user)
        product = db.get(models.Product, created.id)
        self.assertEqual((product.opening_quantity, product.opening_cost_centavos), (20, 1000))
        opening = [e for e in build_journal_entries(db, 1) if e.id == f"openstock-{created.id}"]
        self.assertEqual([(l.accountId, l.debit, l.credit) for l in opening[0].lines],
                         [("inventory", 20000, 0), ("capital", 0, 20000)])
        db.close()
        engine.dispose()


if __name__ == "__main__":
    unittest.main()
