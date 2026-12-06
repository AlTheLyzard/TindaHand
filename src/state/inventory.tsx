import {
  applyInventoryAction,
  applyOperatorPosAction,
  getAssets,
  getProducts,
  loadMockInventory,
} from '@/services/inventory';
import { getCustomers } from '@/services/receivables';
import { MOCK_AUTH_ENABLED } from '@/config/mock-auth';
import { useAuthFlow } from '@/state/auth-flow';
import type { AssetClassification, BusinessAsset, InventoryProduct } from '@/types/inventory';
import type { Customer } from '@/types/pos';
import { inventoryReducer, type InventoryAction, type InventoryStore } from '@/utils/inventory';
import { customerNameKey } from '@/utils/pos-checkout';
import { withServerCustomers } from '@/utils/pos-customers';
import { hasCapability } from '@/utils/operator-access';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

const InventoryContext = createContext<{ store: InventoryStore; getStore: () => InventoryStore; dispatch: (action: InventoryAction) => boolean; ensureCustomer: (name: string, id: string) => Customer | null; feedback: string; setFeedback: (message: string) => void; refetchProducts: () => Promise<void> } | null>(null);

type ApiProductBatch = { id: string; quantity: number; noExpiry: boolean; expirationDate: string | null };

/** Map API product shape to the local InventoryProduct type. */
function mapApiProduct(p: ReturnType<typeof Object.assign> & { id: string; name: string; category: string; unitPriceCentavos: number; costCentavos: number; stock: number; expirationDate: string | null; photoUri: string | null; note?: string | null; batches?: ApiProductBatch[] | null }, localNote?: string): InventoryProduct {
  return {
    id: p.id,
    name: p.name,
    category: p.category as InventoryProduct['category'],
    unitPriceCentavos: p.unitPriceCentavos,
    costCentavos: p.costCentavos,
    // One number for POS and Inventory: the sum of the batches (what Inventory shows).
    // product.stock is only used for legacy products that have no batch rows.
    stock: p.batches?.length ? p.batches.reduce((sum: number, b: ApiProductBatch) => sum + b.quantity, 0) : p.stock,
    expirationDate: p.expirationDate ?? '',
    note: p.note ?? localNote,
    photoUri: p.photoUri ?? undefined,
    batches: p.batches?.map((b: ApiProductBatch) => b.noExpiry
      ? { id: b.id, quantity: b.quantity, noExpiry: true as const, expirationDate: null }
      : { id: b.id, quantity: b.quantity, noExpiry: false as const, expirationDate: b.expirationDate ?? '' }),
  };
}

function SessionInventory({ children }: { children: ReactNode }) {
  const auth = useAuthFlow();
  // Confirmed (backend) owners start with NO Business Assets: the demo
  // Cash On Hand / Shelves / Refrigerator fixtures are for mock sessions only
  // (Issue #4). Their real assets are loaded from the API below.
  const ownerConfirmed = auth.owner?.mode === 'confirmed';
  // Any real account (owner OR Kahera, online or offline-grace) starts with no demo
  // customers, debts or payments. Real customers aren't cached on the device, so an
  // offline-grace session stays empty until it reconnects; a server-backed session
  // loads the store's customers from GET /pos/customers.
  const realAccount = !MOCK_AUTH_ENABLED && !!auth.deviceSession;
  const serverBacked = realAccount && !auth.deviceSession!.id.startsWith('offline-grace-');
  const [store, setStore] = useState<InventoryStore>(() => {
    const initial = loadMockInventory();
    if (realAccount) return { ...initial, assets: serverBacked ? [] : initial.assets, pos: { customers: [], sales: [], debts: [] }, receivablePayments: [] };
    return ownerConfirmed ? { ...initial, assets: [] } : initial;
  });
  const current = useRef(store);

  // Load the owner's real Business Assets. An empty array is a valid answer
  // (a new store has none); keep current state only if the call fails.
  useEffect(() => {
    if (!ownerConfirmed || !auth.deviceSession || auth.deviceSession.locked) return;
    let cancelled = false;
    getAssets().then(apiAssets => {
      if (cancelled) return;
      const assets: BusinessAsset[] = apiAssets.map(asset => ({
        id: asset.id,
        name: asset.name,
        valueCentavos: asset.valueCentavos,
        usefulLifeYears: asset.usefulLifeYears,
        classification: asset.classification as AssetClassification,
        recordedDate: asset.recordedDate,
      }));
      setStore(previous => {
        const next = { ...previous, assets };
        current.current = next;
        return next;
      });
    }).catch(() => {
      // Offline or server error — keep whatever is already in state.
    });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.deviceSession?.id, ownerConfirmed]);

  /** Load the store's real customers (GET /pos/customers) into the POS/receivable suggestions. */
  const syncCustomers = useCallback(async () => {
    if (!serverBacked || !auth.deviceSession || auth.deviceSession.locked) return;
    try {
      const serverCustomers = await getCustomers();
      setStore(previous => {
        const next = withServerCustomers(previous, serverCustomers);
        current.current = next;
        return next;
      });
    } catch {
      // Offline or server error — keep whatever customers are already in state.
    }
  }, [auth.deviceSession, serverBacked]);

  /** Fetch products from the API and replace the store's product list with the result. */
  const refetchProducts = useCallback(async () => {
    if (!auth.deviceSession || auth.deviceSession.locked) return;
    void syncCustomers();
    try {
      const apiProducts = await getProducts();
      // Trust the API's answer — even an empty array means "this store has no
      // products yet", so replace mock data with the real (empty) list.
      // We only keep existing data if the call throws (offline / server error).
      setStore(previous => {
        const localNotes = new Map(previous.products.filter(product => product.note !== undefined).map(product => [product.id, product.note!]));
        const realProducts: InventoryProduct[] = apiProducts.map(product => mapApiProduct(product, localNotes.get(product.id)));
        const next = { ...previous, products: realProducts };
        current.current = next;
        return next;
      });
    } catch {
      // Offline or server error — keep whatever is already in state.
    }
  }, [auth.deviceSession, syncCustomers]);

  // Try to load real products from the API on session start.
  // The store always starts with mock data (loadMockInventory), so if the API
  // is unreachable or returns an error, the mock products remain visible.
  // On success, real products replace the mock ones so checkout uses real IDs.
  useEffect(() => {
    // Only fetch when there's an active authenticated session (owner or kahera).
    if (!auth.deviceSession || auth.deviceSession.locked) return;
    let cancelled = false;
    void syncCustomers();
    getProducts().then(apiProducts => {
      if (cancelled) return;
      // Trust the API's answer — even an empty array means "this store has no
      // products yet". Replace mock data with the real list (which may be empty).
      // Only keep existing data if the call throws (offline / server error).
      setStore(previous => {
        const localNotes = new Map(previous.products.filter(product => product.note !== undefined).map(product => [product.id, product.note!]));
        const realProducts: InventoryProduct[] = apiProducts.map(product => mapApiProduct(product, localNotes.get(product.id)));
        const next = { ...previous, products: realProducts };
        current.current = next;
        return next;
      });
    }).catch(() => {
      // Offline or server error — keep whatever is already in state.
    });
    return () => { cancelled = true; };
  // Re-fetch whenever the user's session changes (e.g. owner logs in then kahera logs in).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.deviceSession?.id]);
  const [feedback, setFeedback] = useState('');
  function dispatch(action: InventoryAction) {
    let next = current.current;
    if (auth.owner) next = applyInventoryAction(current.current, auth.owner, action);
    else if (auth.deviceSession?.role === 'operator') {
      if (action.type === 'completeSale') next = applyOperatorPosAction(current.current, auth.deviceSession, action);
      else if (hasCapability(auth.deviceSession, 'receivables')
        && (action.type === 'saveCustomerDebt' || action.type === 'confirmReceivablePayment' || action.type === 'registerCustomer')) {
        next = inventoryReducer(current.current, action);
      }
      // Operators (Kahera) can restock and save products. applyInventoryAction requires
      // a non-null owner identity for its owner-id guard, which operators don't have.
      // Call inventoryReducer directly — the backend already enforces authorization.
      else if (action.type === 'saveProduct' || action.type === 'restock') next = inventoryReducer(current.current, action);
    }
    if (next === current.current) return false;
    current.current = next;
    setStore(next);
    return true;
  }
  function ensureCustomer(name: string, id: string) {
    // TODO(BACKEND): Name matching only simulates customer linking; agree identity,
    // duplicate-name and create/link rules before API use. See docs/api-contract.md#customers-and-debts.
    if (!auth.owner || !name.trim()) return null;
    const existing = current.current.pos?.customers.find(customer => customerNameKey(customer.name) === customerNameKey(name));
    if (existing) return existing;
    const customer = { id, name: name.trim().replace(/\s+/g, ' ') };
    return dispatch({ type: 'registerCustomer', customer }) ? customer : null;
  }
  return <InventoryContext.Provider value={{ store, getStore: () => current.current, dispatch, ensureCustomer, feedback, setFeedback, refetchProducts }}>{children}</InventoryContext.Provider>;
}
export function InventoryProvider({ children }: { children: ReactNode }) {
  const { deviceSession } = useAuthFlow();
  // Locking retains this session's demo state; full logout/removal clears it.
  return <SessionInventory key={deviceSession?.id ?? 'signed-out'} >{children}</SessionInventory>;
}
export function useInventory() {
  const value = useContext(InventoryContext);
  if (!value) throw new Error('Inventory requires InventoryProvider.');
  return value;
}
