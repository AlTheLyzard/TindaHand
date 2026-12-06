import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { MOCK_AUTH_ENABLED } from "@/config/mock-auth";
import { ApiError } from "@/services/api";
import { enqueuePendingSale, flushPendingSales } from "@/services/pending-sales";
import { checkout } from "@/services/pos";
import { useAuthFlow } from "@/state/auth-flow";
import { useInventory } from "@/state/inventory";
import type { DeviceSession } from "@/types/auth";
import type {
  ChangeBreakdown,
  PaymentDraft,
  ProductSelection,
} from "@/types/pos";
import { hasCapability } from "@/utils/operator-access";
import {
  removeSelectedProduct,
  selectProduct,
  setSelectedQuantity,
  stockConflicts,
} from "@/utils/pos";
import { emptyPaymentDraft } from "@/utils/pos-payment";

let orderSequence = 0;
const newOrderId = () => `pos-${Date.now()}-${++orderSequence}`;

/**
 * How this session can reach the backend:
 * - 'mock'          — dev-only mock auth; local state only.
 * - 'offline-grace' — PIN verified offline, no JWT; sales are queued on disk.
 * - 'confirmed'     — real JWT session; sales are committed to the backend.
 */
function backendMode(session: DeviceSession): "mock" | "offline-grace" | "confirmed" {
  if (MOCK_AUTH_ENABLED) return "mock";
  return session.id.startsWith("offline-grace-") ? "offline-grace" : "confirmed";
}

function storeOwnerId(session: DeviceSession) {
  return session.role === "operator" ? session.ownerId : session.owner.id;
}

function usePosState() {
  const {
    store: { products, pos },
    dispatch,
    refetchProducts,
  } = useInventory();
  const { deviceSession } = useAuthFlow();
  const [selection, setSelection] = useState<ProductSelection>({});
  const [paymentDraft, setPaymentDraft] = useState(emptyPaymentDraft);
  const [toastExpiresAt, setToastExpiresAt] = useState<number | null>(null);
  const [checkoutDebtId, setCheckoutDebtId] = useState<string | null>(null);
  const [changeBreakdown, setChangeBreakdown] =
    useState<ChangeBreakdown | null>(null);
  const feedbackConsumed = useRef(false);
  const [orderId, setOrderId] = useState(newOrderId);
  const completed = useRef(new Set<string>());
  return {
    selection,
    paymentDraft,
    toastExpiresAt,
    changeBreakdown,
    customers: pos?.customers ?? [],
    hasStockConflict: stockConflicts(selection, products).length > 0,
    updatePayment(patch: Partial<PaymentDraft>) {
      setPaymentDraft((previous) => ({ ...previous, ...patch }));
    },
    dismissPreviewToast() {
      if (feedbackConsumed.current) return null;
      feedbackConsumed.current = true;
      setToastExpiresAt(null);
      setCheckoutDebtId(null);
      setChangeBreakdown(null);
      return checkoutDebtId;
    },
    async completeOrder(): Promise<{
      success: boolean;
      change: ChangeBreakdown | null;
      /** Which step failed and the server's message, when available. */
      error?: string;
    }> {
      const fail = (step: string, detail: string) => {
        console.warn(`[POS] completeOrder failed at ${step}: ${detail}`);
        completed.current.delete(orderId);
        return { success: false, change: null, error: `${step}: ${detail}` };
      };
      if (!deviceSession) return fail("capability check", "no active session");
      if (!hasCapability(deviceSession, "pos"))
        return fail("capability check", "this account cannot use the POS");
      if (
        paymentDraft.method === "partial" &&
        !hasCapability(deviceSession, "receivables")
      )
        return fail(
          "capability check",
          "this account is not allowed to record receivables (partial payment)",
        );
      if (completed.current.has(orderId))
        return { success: false, change: null };

      completed.current.add(orderId);
      const ownerId = storeOwnerId(deviceSession);
      const kaheraId =
        deviceSession.role === "operator" ? deviceSession.operatorId : null;
      const occurredAt = new Date().toISOString();
      const command = {
        id: orderId,
        occurredAt,
        selection,
        draft: paymentDraft,
        kaheraId,
      };
      const mode = backendMode(deviceSession);

      // 1. Commit to backend (stock deduction, sale record, greedy coin change).
      //    The backend is the source of truth for the Dashboard and Transaction
      //    History after logout/login, so a sale must never be kept only in
      //    session memory: it is either committed, queued on disk, or rejected.
      let change: ChangeBreakdown | null = null;
      let serverCommitted = false;
      if (mode === "confirmed") {
        try {
          const result = await checkout(command);
          change = result.change;
          serverCommitted = true;
          // The connection works — push anything queued earlier as well, and
          // re-sync stock from the server so POS and Inventory show the same numbers.
          void flushPendingSales(ownerId).catch(() => undefined);
          void Promise.resolve(refetchProducts()).catch(() => undefined);
        } catch (error) {
          if (error instanceof ApiError && error.status < 500) {
            // The server answered and refused the sale (stock conflict, invalid
            // payment, expired session…). Do not pretend it was saved.
            return fail(
              `POST /pos/checkout (HTTP ${error.status})`,
              error.message,
            );
          }
          // Network failure, timeout, or 5xx — the server may or may not have
          // committed. Queue for replay; checkout is idempotent on the sale id.
          try {
            await enqueuePendingSale(ownerId, command);
          } catch (queueError) {
            return fail("queueing offline sale", String(queueError));
          }
        }
      } else if (mode === "offline-grace") {
        // No JWT yet — persist the sale so it is committed on the next
        // confirmed login for this store instead of being lost on logout.
        try {
          await enqueuePendingSale(ownerId, command);
        } catch (queueError) {
          return fail("queueing offline sale", String(queueError));
        }
      }

      // 2. Mirror into local inventory state so the UI stays consistent offline.
      let saved = false;
      let dispatchError = "the local sale record was rejected";
      try {
        saved = dispatch({
          type: "completeSale",
          command: {
            id: orderId,
            ownerId,
            occurredAt,
            selection,
            draft: paymentDraft,
          },
        });
      } catch (dispatchFailure) {
        dispatchError = String(dispatchFailure);
      }
      if (!saved) {
        if (!serverCommitted) return fail('local "completeSale" dispatch', dispatchError);
        // The server already saved this sale. Keep the order id marked as
        // completed (a retry would hit 409 "Sale id already in use"), pull
        // fresh stock from the server, and report success.
        console.warn(`[POS] local completeSale failed after server commit: ${dispatchError}`);
        void Promise.resolve(refetchProducts()).catch(() => undefined);
      }

      feedbackConsumed.current = false;
      setChangeBreakdown(change);
      setCheckoutDebtId(
        paymentDraft.method === "partial" ? `debt-${orderId}` : null,
      );
      setSelection({});
      setPaymentDraft(emptyPaymentDraft());
      setOrderId(newOrderId());
      setToastExpiresAt(Date.now() + 15000);
      return { success: true, change };
    },
    add(productId: string) {
      const product = products.find((item) => item.id === productId);
      if (product) setSelection((previous) => selectProduct(previous, product));
    },
    changeQuantity(productId: string, delta: -1 | 1) {
      const product = products.find((item) => item.id === productId);
      if (product)
        setSelection((previous) =>
          setSelectedQuantity(
            previous,
            product,
            delta === -1
              ? Math.min(
                  product.stock,
                  (previous[productId]?.quantity ?? 0) - 1,
                )
              : (previous[productId]?.quantity ?? 0) + 1,
          ),
        );
    },
    remove(productId: string) {
      setSelection((previous) => removeSelectedProduct(previous, productId));
    },
    clear() {
      completed.current.add(orderId);
      setSelection({});
      setPaymentDraft(emptyPaymentDraft());
      setToastExpiresAt(null);
      setCheckoutDebtId(null);
      feedbackConsumed.current = true;
      setOrderId(newOrderId());
    },
  };
}

const PosContext = createContext<ReturnType<typeof usePosState> | null>(null);

/** Cart drafts and completed records survive navigation for the current mock session. */
function SessionPos({ children }: { children: ReactNode }) {
  const value = usePosState();
  const { deviceSession } = useAuthFlow();
  const syncOwnerId =
    deviceSession && !deviceSession.locked && backendMode(deviceSession) === "confirmed"
      ? storeOwnerId(deviceSession)
      : null;
  // Replay sales queued while offline (or during an offline-grace session)
  // as soon as a confirmed session for this store is active.
  useEffect(() => {
    if (syncOwnerId) void flushPendingSales(syncOwnerId).catch(() => undefined);
  }, [syncOwnerId]);
  return <PosContext.Provider value={value}>{children}</PosContext.Provider>;
}

export function PosProvider({ children }: { children: ReactNode }) {
  const { deviceSession } = useAuthFlow();
  return (
    <SessionPos key={deviceSession?.id ?? "signed-out"}>{children}</SessionPos>
  );
}

export function usePos() {
  const value = useContext(PosContext);
  if (!value) throw new Error("POS screens must render inside PosProvider.");
  return value;
}
