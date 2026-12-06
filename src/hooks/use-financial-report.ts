import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { useAuthFlow } from '@/state/auth-flow';
import { financialRepositoryFromEntries } from '@/services/financial';
import { getJournalEntries } from '@/services/inventory';
import { useProfileSnapshot } from '@/hooks/use-owner-profile';
import type { FinancialReport, JournalEntry, ReportKind, ReportSelection } from '@/types/financial';
import { presetSelection, reportFilterReducer, samePeriod, storeToday } from '@/utils/financial';
import { buildLocalJournalEntries, type LocalLedgerInput } from '@/utils/journal-posting';
import { useInventory } from '@/state/inventory';
import { useQuickAdd } from '@/state/quick-add';
import { useCashRegister } from '@/state/cash-register';

export function useFinancialReport(kind: ReportKind) {
  const { owner } = useAuthFlow();
  const { store } = useInventory();
  const quickAdd = useQuickAdd();
  const { addedCentavos } = useCashRegister();
  const [sessionStart] = useState(() => new Date().toISOString());

  // Get the owner's real store name from the profile snapshot.
  const profiles = useProfileSnapshot();
  const storeName = owner ? (profiles.get(owner.id)?.storeName || undefined) : undefined;

  // Build local in-session journal entries (POS sales, quick-add, etc.) that are not yet persisted.
  const localEntries: readonly JournalEntry[] = useMemo(() => {
    if (!owner?.id) return [];
    const input: LocalLedgerInput = {
      sales: store.pos?.sales ?? [],
      quickAddRecords: quickAdd.records,
      receivablePayments: store.receivablePayments ?? [],
      payablePayments: quickAdd.payables.payments,
      products: store.products,
      cashAddedCentavos: addedCentavos,
      cashAddedAt: sessionStart,
    };
    return buildLocalJournalEntries(input);
  }, [owner?.id, store.pos?.sales, store.receivablePayments, store.products,
      quickAdd.records, quickAdd.payables.payments, addedCentavos, sessionStart]);

  const [filters, dispatch] = useReducer(reportFilterReducer, undefined, () => {
    const today = presetSelection('today'); return { draft: today, applied: { ...today } };
  });
  const [result, setResult] = useState<{ selection: ReportSelection; revision: number; ownerId: string | undefined; kind: ReportKind; report: FinancialReport | null; error: boolean; entryCount: number } | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const entryCount = localEntries.length;
  const loading = result?.selection !== filters.applied || result?.revision !== revision || result?.ownerId !== owner?.id || result?.kind !== kind || result?.entryCount !== entryCount;
  const report = result?.report ?? null;
  const error = !loading && !!result?.error;

  useEffect(() => {
    let current = true;

    async function fetchAndBuild() {
      // Confirmed (backend) owners: the backend journal is the single source of
      // truth. Sales, collections, expenses, cash movements and Business Assets
      // are all persisted server-side, so merging local in-session entries (or
      // demo seeds such as the sample receivable payments) would double-count
      // them — e.g. a negative Accounts Receivable or Cash that disagrees with
      // the Dashboard's Pera sa Kaha.
      // Fetch everything up to the selected "to" date (no lower bound) so
      // ledger opening balances and the cumulative Balance Sheet are correct.
      let allEntries: readonly JournalEntry[];
      if (owner?.mode === 'confirmed') {
        const apiEntries = await getJournalEntries(undefined, filters.applied.to || undefined);
        allEntries = apiEntries.map(e => ({ id: e.id, date: e.date, description: e.description, lines: e.lines, occurredAt: e.occurredAt ?? undefined }));
      } else {
        // Mock / preview / offline-grace sessions have no backend ledger; use local state.
        allEntries = localEntries;
      }
      const repo = financialRepositoryFromEntries(allEntries, storeName);
      const value = await repo.getReport(owner, kind, filters.applied);
      return value;
    }

    fetchAndBuild()
      .then(value => {
        if (current) setResult({ selection: filters.applied, revision, ownerId: owner?.id, kind, report: value, error: false, entryCount });
      })
      .catch(() => {
        if (current) setResult({ selection: filters.applied, revision, ownerId: owner?.id, kind, report: null, error: true, entryCount });
      });

    return () => { current = false; };
  }, [owner, kind, filters.applied, revision, localEntries, entryCount, storeName]);

  return { filters, report, loading, error, refresh, pending: !samePeriod(filters.draft, filters.applied),
    setDraft: (selection: ReportSelection) => dispatch({ type: 'draft', selection }),
    apply: () => dispatch({ type: 'apply' }), reset: () => dispatch({ type: 'reset', today: storeToday() }) };
}
