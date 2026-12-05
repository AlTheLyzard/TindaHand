import { MOCK_AUTH_ENABLED } from "@/config/mock-auth";
import { subscribePendingSalesSynced } from "@/services/pending-sales";
import { getTransactions, readTransactions } from "@/services/transactions";
import { useAuthFlow } from "@/state/auth-flow";
import { useInventory } from "@/state/inventory";
import { useQuickAdd } from "@/state/quick-add";
import type { TransactionRecord } from "@/types/transactions";
import type { TransactionSources } from "@/utils/transactions";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useFocusEffect } from "expo-router";

/** Optional kaheraIdFilter: May-Ari can filter the confirmed API fetch to one Kahera's transactions. */
export function useTransactions(kaheraIdFilter?: string) {
  const { owner, deviceSession } = useAuthFlow();
  const { store } = useInventory();
  const { transactionLedgerForOwner } = useQuickAdd();
  const operator = deviceSession?.role === "operator" ? deviceSession : null;
  // Both POS sales and ledger records are stamped with the owner's ID as ownerId,
  // regardless of whether Kahera or May-Ari recorded them.  Always filter by the
  // owner's ID so projectTransactions can match sales correctly.
  const ledgerOwnerId = owner?.id ?? operator?.ownerId;
  const scope = operator ? "operator" : "owner";
  // confirmedMode: use the real API whenever the backend is active.
  // - May-Ari: owner.mode === 'confirmed' when the real backend issued a token.
  // - Kahera: owner is null (only set for role==='owner'), so we fall back to
  //   !MOCK_AUTH_ENABLED — if the app is talking to a real backend, Kahera also
  //   fetches transactions from the API (filtered to her kaheraId), just like May-Ari.
  //   This fixes the logout-wipe bug: local pos.sales are session-scoped (lost on
  //   remount) while the backend persists them permanently.
  const confirmedMode = owner?.mode === "confirmed" || (!MOCK_AUTH_ENABLED && operator !== null);

  // ── Mock/preview path: source-keyed result ──────────────────────────────
  const [result, setResult] = useState<{
    rows: TransactionRecord[];
    source: TransactionSources | null;
    error: string;
  }>({ rows: [], source: null, error: "" });

  // ── Real API path: separate loading/rows state to avoid source-equality issues ──
  // The `source` object is rebuilt every render (new reference), so comparing
  // result.source === source for the confirmed API path would cause perpetual
  // loading/blank state even after a successful fetch.
  const [apiState, setApiState] = useState<{
    rows: TransactionRecord[];
    loading: boolean;
    error: string;
  }>({ rows: [], loading: true, error: "" });

  const [revision, setRevision] = useState(0);
  const ledger = useMemo(
    () => (ledgerOwnerId ? transactionLedgerForOwner(ledgerOwnerId, scope) : null),
    [ledgerOwnerId, scope, transactionLedgerForOwner],
  );
  const pos = store.pos;
  const source = useMemo(
    () => ({
      scope,
      revision,
      sales: pos?.sales ?? [],
      customers: pos?.customers ?? [],
      records: ledger?.records ?? [],
      payments: ledger?.receivablePayments ?? [],
      payables: ledger?.payables,
    }),
    [scope, revision, pos, ledger],
  );

  // ── Mock/preview path: re-project whenever the local data source changes ──
  // This runs any time pos.sales, the ledger, or scope changes — including when
  // pos.sales is hydrated from disk after a restart.  The confirmed path has its
  // own effect below so the two never interfere.
  useEffect(() => {
    if (confirmedMode) return;
    let active = true;
    const request: Promise<TransactionRecord[]> = ledgerOwnerId
      ? readTransactions(ledgerOwnerId, source)
      : Promise.resolve([]);
    void request
      .then((rows) => {
        if (active) setResult({ rows, source, error: "" });
      })
      .catch(() => {
        if (active)
          setResult({ rows: [], source, error: "Could not load transactions. Please try again." });
      });
    return () => {
      active = false;
    };
  // source is a stable useMemo ref — it only changes when pos, ledger, scope, or
  // revision changes, so this effect is safe to track it directly.
  }, [ledgerOwnerId, confirmedMode, source]);

  // ── Confirmed (real API) path: fetch from backend on revision bump ──────
  useEffect(() => {
    if (!confirmedMode) return;
    let active = true;
    // Kahera always sees only her own transactions (operatorId takes precedence).
    // May-Ari can optionally filter by a specific Kahera via kaheraIdFilter.
    const kaheraId = operator?.operatorId ?? kaheraIdFilter ?? undefined;
    setApiState(prev => ({ ...prev, loading: true, error: "" }));
    void getTransactions({ kaheraId })
      .then((rows) => {
        if (active) setApiState({ rows, loading: false, error: "" });
      })
      .catch(() => {
        if (active)
          setApiState({ rows: [], loading: false, error: "Could not load transactions. Please try again." });
      });
    return () => {
      active = false;
    };
  }, [confirmedMode, operator?.operatorId, kaheraIdFilter, revision]);

  // Re-fetch when the screen comes back into focus (e.g. after recording a sale).
  // For the confirmed path, bump revision so the API effect re-fires.
  // For the mock path, source already reflects the latest pos.sales so a revision
  // bump isn't strictly necessary — but it re-projects the seed in case new
  // quick-add records landed while the screen was off-focus.
  useFocusEffect(
    useCallback(() => {
      setRevision((value) => value + 1);
    }, []),
  );

  // Re-fetch once sales queued offline have been committed to the backend.
  useEffect(() => subscribePendingSalesSynced(() => setRevision((value) => value + 1)), []);

  if (confirmedMode) {
    return {
      rows: apiState.rows,
      error: apiState.error,
      loading: apiState.loading,
      retry: () => setRevision((value) => value + 1),
    };
  }
  return {
    rows: result.source === source ? result.rows : [],
    error: result.source === source ? result.error : "",
    loading: result.source !== source,
    retry: () => setRevision((value) => value + 1),
  };
}
