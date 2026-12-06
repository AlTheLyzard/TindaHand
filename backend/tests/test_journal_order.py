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


if __name__ == "__main__":
    unittest.main()
