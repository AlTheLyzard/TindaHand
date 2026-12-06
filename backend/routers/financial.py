"""
Financial router — journal entries derived from real database records.

GET /financial/journal
  Returns double-entry journal entries built from all stored transactions
  (sales, AR collections, expenses, restocks, store debts, store debt payments)
  filtered to the owner's store and optionally to a date range.

The journal entry format matches the frontend's JournalEntry type:
  { id, date, description, lines: [{ accountId, debit, credit }] }

Account IDs match the chart of accounts in src/data/financial.ts:
  cash, receivables, inventory, equipment, payables, capital,
  sales, cogs, utilities, transport, expense
"""

from datetime import timezone as tz
from typing import List, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from database import get_db
from auth import require_role
from models import (
    Sale, SaleLine, CustomerDebt, DebtPayment,
    Expense, StoreDebt, StoreDebtPayment, Restock,
    Asset, CashMovement, Product,
)
from schemas import JournalEntryOut

router = APIRouter(prefix="/financial", tags=["financial"])

MANILA_TZ_OFFSET = 8  # UTC+8


def _manila_date(dt) -> str:
    """Convert a timezone-aware datetime to Asia/Manila YYYY-MM-DD."""
    if dt is None:
        return ""
    # shift to UTC+8
    import datetime
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz.utc)
    manila = dt.astimezone(datetime.timezone(datetime.timedelta(hours=MANILA_TZ_OFFSET)))
    return manila.strftime("%Y-%m-%d")


def _iso(dt) -> Optional[str]:
    """UTC ISO-8601 timestamp used to order entries within a day."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz.utc)
    return dt.astimezone(tz.utc).isoformat()


def _lines(*pairs):
    """Build journal lines from (accountId, debit, credit) tuples."""
    return [{"accountId": a, "debit": d, "credit": c} for a, d, c in pairs]


def _type_rank(entry_id: str) -> int:
    """Tie-break rank so a revenue entry precedes its cost-of-sale entry."""
    if entry_id.startswith(("sale-", "debt-cogs-")):
        return 1 if entry_id.startswith("debt-cogs-") else 0
    if entry_id.startswith("cogs-"):
        return 1
    if entry_id.startswith("debt-") and not entry_id.startswith("debt-cogs-"):
        return 0
    return 2


def sort_journal_entries(entries: List[JournalEntryOut]) -> List[JournalEntryOut]:
    """
    Chronological journal order: displayed Manila date, then the full
    transaction timestamp, then a fixed per-type rank (sale before its COGS),
    then id. Entries without a timestamp go last within their day.
    """
    return sorted(
        entries,
        key=lambda e: (
            e.date,
            e.occurredAt is None,
            e.occurredAt or "",
            _type_rank(e.id),
            e.id,
        ),
    )


def cash_balance_from_entries(entries: List[JournalEntryOut]) -> int:
    """Pera sa Kaha = Cash debits minus Cash credits across the given entries."""
    return sum(
        line.debit - line.credit
        for entry in entries
        for line in entry.lines
        if line.accountId == "cash"
    )


def restock_total_cost_centavos(restock) -> int:
    """Total cash paid for a restock. Restock.cost_centavos is the TOTAL (the app
    sends total cost, not unit cost). If it is missing/0, fall back to the
    product's unit cost × quantity restocked."""
    cost = restock.cost_centavos
    if cost and cost > 0:
        return int(cost)
    product = restock.product
    if product is not None and product.cost_centavos and restock.quantity:
        return int(product.cost_centavos) * int(restock.quantity)
    return 0


def build_journal_entries(db: Session, owner_id: int) -> List[JournalEntryOut]:
    """
    Build every journal entry for a store (unfiltered, unsorted).

    This is the single source of truth for the Cash account: the dashboard's
    "Pera sa Kaha" is computed from these same entries via
    cash_balance_from_entries(), so the Balance Sheet Cash line and the
    dashboard can never drift apart.
    """
    entries: List[JournalEntryOut] = []

    # ── 0. Opening stock ─────────────────────────────────────────────────────
    #   Stock a product started with (owner's own goods, not bought with till
    #   cash): Dr Paninda (inventory) / Cr Puhunan (capital) at cost × quantity,
    #   dated the product's creation. Products with unknown starting stock
    #   (NULL, created before it was tracked) post nothing.
    for product in db.query(Product).filter(Product.owner_id == owner_id).all():
        qty = product.opening_quantity or 0
        unit_cost = product.opening_cost_centavos or 0
        value = qty * unit_cost
        if value <= 0:
            continue
        entries.append(JournalEntryOut(
            id=f"openstock-{product.id}",
            occurredAt=_iso(product.created_at),
            date=_manila_date(product.created_at),
            description=f"Opening stock — {product.name}",
            lines=_lines(("inventory", value, 0), ("capital", 0, value)),
        ))

    # ── 1. Sales ─────────────────────────────────────────────────────────────
    sales = db.query(Sale).filter(Sale.owner_id == owner_id).all()
    debts = db.query(CustomerDebt).filter(CustomerDebt.owner_id == owner_id).all()
    debt_by_sale = {d.sale_id: d for d in debts if d.sale_id}

    for sale in sales:
        date = _manila_date(sale.occurred_at)
        cash_received = min(
            sale.total_centavos,
            sum(t.received_centavos for t in sale.tenders),
        ) - getattr(sale, "cash_change_centavos", 0)
        # cash_change is not stored directly — compute from tenders vs total
        total_tendered = sum(t.received_centavos for t in sale.tenders)
        change = max(0, total_tendered - sale.total_centavos)
        cash_received = total_tendered - change
        on_credit = sale.remaining_centavos

        # Revenue entry
        rev_lines = []
        if cash_received > 0:
            rev_lines.append({"accountId": "cash", "debit": cash_received, "credit": 0})
        if on_credit > 0:
            rev_lines.append({"accountId": "receivables", "debit": on_credit, "credit": 0})
        rev_lines.append({"accountId": "sales", "debit": 0, "credit": cash_received + on_credit})

        entries.append(JournalEntryOut(
            id=f"sale-{sale.id}",
            occurredAt=_iso(sale.occurred_at),
            date=date,
            description=f"POS Sale #{sale.id}",
            lines=rev_lines,
        ))

        # COGS entry — sum cost from product records (via relationship)
        cogs = sum(
            (line.product.cost_centavos if line.product else 0) * line.quantity
            for line in sale.lines
        )
        if cogs > 0:
            entries.append(JournalEntryOut(
                id=f"cogs-{sale.id}",
                occurredAt=_iso(sale.occurred_at),
                date=date,
                description=f"Cost of sale #{sale.id}",
                lines=_lines(("cogs", cogs, 0), ("inventory", 0, cogs)),
            ))

    # ── 2. AR collections (skip initial POS receipt mirror) ──────────────────
    payments = db.query(DebtPayment).filter(DebtPayment.owner_id == owner_id).all()
    for payment in payments:
        debt = next((d for d in debts if d.id == payment.debt_id), None)
        # Skip the initial payment that mirrors the POS sale receipt
        if debt and debt.sale_id and payment.id == f"initial-payment-{debt.sale_id}":
            continue
        date = _manila_date(payment.occurred_at)
        name = debt.name if debt else "Customer"
        entries.append(JournalEntryOut(
            id=f"recv-{payment.id}",
            occurredAt=_iso(payment.occurred_at),
            date=date,
            description=f"Customer payment — {name}",
            lines=_lines(
                ("cash", payment.amount_centavos, 0),
                ("receivables", 0, payment.amount_centavos),
            ),
        ))

    # ── 2b. Utang recorded outside POS (Quick Add / Receivables screen) ───────
    #   POS credit sales already debit AR in their sale entry (sale_id set), so
    #   only debts without a sale are posted here. Every utang must debit
    #   Sisingilin when it is created; collections (section 2) then credit it.
    #   • Cash lent       → Debit AR, Credit Cash
    #   • Goods on credit → Debit AR, Credit Sales, plus COGS / Inventory at cost
    #                       for item lines with a known product
    product_cost = {
        p.id: (p.cost_centavos or 0)
        for p in db.query(Product).filter(Product.owner_id == owner_id).all()
    }
    for debt in debts:
        if debt.sale_id:
            continue
        amount = debt.original_amount_centavos or 0
        if amount <= 0:
            continue
        date = _manila_date(debt.occurred_at)
        borrowing = getattr(debt.borrowing, "value", debt.borrowing) or "cash"
        if borrowing == "product":
            entries.append(JournalEntryOut(
                id=f"debt-{debt.id}",
                occurredAt=_iso(debt.occurred_at),
                date=date,
                description=f"Utang (paninda) — {debt.name}",
                lines=_lines(("receivables", amount, 0), ("sales", 0, amount)),
            ))
            cogs = sum(
                product_cost.get(line.product_id, 0) * line.quantity
                for line in debt.lines
                if line.product_id
            )
            if cogs > 0:
                entries.append(JournalEntryOut(
                    id=f"debt-cogs-{debt.id}",
                    occurredAt=_iso(debt.occurred_at),
                    date=date,
                    description=f"Cost of utang items — {debt.name}",
                    lines=_lines(("cogs", cogs, 0), ("inventory", 0, cogs)),
                ))
        else:
            entries.append(JournalEntryOut(
                id=f"debt-{debt.id}",
                occurredAt=_iso(debt.occurred_at),
                date=date,
                description=f"Utang (pera) — {debt.name}",
                lines=_lines(("receivables", amount, 0), ("cash", 0, amount)),
            ))

    # ── 3. Expenses ───────────────────────────────────────────────────────────
    expenses = db.query(Expense).filter(Expense.owner_id == owner_id).all()
    for expense in expenses:
        date = _manila_date(expense.occurred_at)
        cat = (expense.category or "").lower()
        if "electric" in cat or "water" in cat or "util" in cat:
            account = "utilities"
        elif "transport" in cat or "delivery" in cat or "freight" in cat:
            account = "transport"
        else:
            account = "expense"
        entries.append(JournalEntryOut(
            id=f"expense-{expense.id}",
            occurredAt=_iso(expense.occurred_at),
            date=date,
            description=f"Expense — {expense.name or expense.details or 'Store expense'}",
            lines=_lines(
                (account, expense.amount_centavos, 0),
                ("cash", 0, expense.amount_centavos),
            ),
        ))

    # ── 4. Restocks (inventory purchases for cash) ───────────────────────────
    restocks = db.query(Restock).filter(Restock.owner_id == owner_id).all()
    for restock in restocks:
        cost = restock_total_cost_centavos(restock)
        if cost <= 0:
            continue
        # Restock uses stock_date (YYYY-MM-DD string), not a datetime
        date = restock.stock_date
        entries.append(JournalEntryOut(
            id=f"restock-{restock.id}",
            occurredAt=_iso(restock.recorded_at),
            date=date,
            description=f"Restock — {restock.item_name}",
            lines=_lines(
                ("inventory", cost, 0),
                ("cash", 0, cost),
            ),
        ))

    # ── 5. Store debts (store borrowed money — debit cash, credit payables) ──
    #   A store debt records only a creditor and an amount (no items), so it
    #   is cash borrowed, not inventory bought on credit.
    store_debts = db.query(StoreDebt).filter(StoreDebt.owner_id == owner_id).all()
    for sd in store_debts:
        date = _manila_date(sd.occurred_at)
        entries.append(JournalEntryOut(
            id=f"storedebt-{sd.id}",
            occurredAt=_iso(sd.occurred_at),
            date=date,
            description=f"Borrowed money — {sd.name}",
            lines=_lines(
                ("cash", sd.original_amount_centavos, 0),
                ("payables", 0, sd.original_amount_centavos),
            ),
        ))

    # ── 6. Store debt payments (paid supplier — debit payables, credit cash) ─
    sdps = db.query(StoreDebtPayment).filter(StoreDebtPayment.owner_id == owner_id).all()
    sd_map = {sd.id: sd for sd in store_debts}
    for sdp in sdps:
        sd = sd_map.get(sdp.debt_id)
        date = _manila_date(sdp.occurred_at)
        entries.append(JournalEntryOut(
            id=f"sdp-{sdp.id}",
            occurredAt=_iso(sdp.occurred_at),
            date=date,
            description=f"Supplier payment — {sd.name if sd else 'Supplier'}",
            lines=_lines(
                ("payables", sdp.amount_centavos, 0),
                ("cash", 0, sdp.amount_centavos),
            ),
        ))

    # ── 7. Manual cash movements (Add Cash on the dashboard) ─────────────────
    #   Positive = owner put cash in  → Debit Cash, Credit Capital
    #   Negative = owner took cash out → Debit Capital, Credit Cash
    movements = db.query(CashMovement).filter(CashMovement.owner_id == owner_id).all()
    for m in movements:
        amount = m.amount_centavos or 0
        if amount == 0:
            continue
        date = _manila_date(m.occurred_at)
        if amount > 0:
            lines = _lines(("cash", amount, 0), ("capital", 0, amount))
            description = "Cash added to register"
        else:
            lines = _lines(("capital", -amount, 0), ("cash", 0, -amount))
            description = "Cash withdrawn from register"
        entries.append(JournalEntryOut(
            id=f"cashmove-{m.id}", date=date, description=description, lines=lines,
            occurredAt=_iso(m.occurred_at),
        ))

    # ── 8. Business assets ───────────────────────────────────────────────────
    #   Cash On Hand (classification "current") is the owner's opening cash /
    #   capital contribution → Debit Cash, Credit Capital.
    #   Equipment / furniture is bought with store cash
    #   → Debit Store Equipment & Fixtures, Credit Cash.
    #   Deleted assets are excluded; an edited asset posts at its current value.
    assets = db.query(Asset).filter(
        Asset.owner_id == owner_id, Asset.is_deleted == False,
    ).all()
    for a in assets:
        value = a.value_centavos or 0
        if value <= 0:
            continue
        classification = getattr(a.classification, "value", a.classification)
        if classification == "current":
            lines = _lines(("cash", value, 0), ("capital", 0, value))
            description = f"Cash on hand — {a.name}"
        else:
            lines = _lines(("equipment", value, 0), ("cash", 0, value))
            description = f"Asset purchased — {a.name}"
        entries.append(JournalEntryOut(
            id=f"asset-entry-{a.id}", date=a.recorded_date, description=description, lines=lines,
            occurredAt=_iso(a.created_at),
        ))

    return entries


@router.get("/journal", response_model=List[JournalEntryOut])
def get_journal(
    from_date: Optional[str] = Query(None, description="YYYY-MM-DD (Asia/Manila)"),
    to_date: Optional[str] = Query(None, description="YYYY-MM-DD (Asia/Manila)"),
    db: Session = Depends(get_db),
    current_user=Depends(require_role("owner")),
):
    entries = build_journal_entries(db, current_user["db_id"])

    # ── Filter by date range ─────────────────────────────────────────────────
    if from_date:
        entries = [e for e in entries if e.date >= from_date]
    if to_date:
        entries = [e for e in entries if e.date <= to_date]

    return sort_journal_entries(entries)
