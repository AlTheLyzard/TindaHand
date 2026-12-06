import tokens from '@/constants/design-tokens.json';
import { warningStockStatusColor } from '@/constants/stock-status-colors';
import { SearchBar } from '@/components/ui/search-bar';
import { MotionContent } from '@/components/ui/motion-content';
import { usePushOnce } from '@/hooks/use-push-once';
import { MotionPressable as Pressable } from '@/components/ui/motion-pressable';
import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Keyboard, View, type ScrollViewInstance } from 'react-native';
import { Image } from 'expo-image';
import { Button } from '@/components/ui/button';
import { PosIcon } from '@/components/pos/pos-icon';
import { InvCard, InvModal, InvText } from './inventory-ui';
import { getInventorySales } from '@/services/inventory';
import { useInventory } from '@/state/inventory';
import type { InventoryFilters } from '@/types/inventory';
import { categoryLabels, defaultFilters, filterInventory, inventorySummary, productExpiry, productStock, stockCategory, todayInManila } from '@/utils/inventory';
import { formatPesos } from '@/utils/dashboard';
import { EmptyState, LoadingSlot, Skeleton, listPreviewStates, useContentPreview } from '@/components/ui/content-state';
import { RecordSkeleton } from '@/components/ui/content-skeletons';
import { inventoryStatusAppearance } from './inventory-status';
import { InventoryFilterControl } from './inventory-filter-control';
import { InventoryFilterSheet } from './inventory-filter-sheet';
import { InventoryContentSkeleton } from './inventory-content-skeleton';
import { PaginationControls } from '@/components/ui/pagination-controls';
import { motion } from '@/constants/motion';
import { useMotionReduced } from '@/state/motion';

const statuses = { good: 'In Stock', low: 'Low Stock', out: 'Out of Stock' } as const;
const productPageSize = 5;
type InventoryRouteBase = '/owner-inventory' | '/operator-inventory';

/** Shared product-only inventory list used by Owner and Operator routes. */
export function ProductInventoryContent({
  visible = true,
  routeBase = '/owner-inventory',
  initialStatus,
  canAdd = true,
  canEdit = true,
  canRestock = true,
  animate = true,
}: {
  visible?: boolean;
  routeBase?: InventoryRouteBase;
  initialStatus?: string;
  canAdd?: boolean;
  canEdit?: boolean;
  canRestock?: boolean;
  animate?: boolean;
}) {
  const reduced = useMotionReduced();
  const push = usePushOnce();
  const { store: liveStore, refetchProducts } = useInventory();
  // Re-sync with the backend whenever this screen comes into focus.
  // This ensures Kahera sees May-Ari's edits, and vice versa.
  useFocusEffect(useCallback(() => { void refetchProducts(); }, [refetchProducts]));
  const scrollRef = useRef<ScrollViewInstance>(null);
  const preview = useContentPreview(listPreviewStates);
  const store = preview.empty ? { ...liveStore, products: [] } : liveStore;
  const [searchState, setSearchState] = useState({ visible, query: '', focused: false });
  if (searchState.visible !== visible) setSearchState({ visible, query: '', focused: false });
  const { query, focused } = searchState;
  const [filters, setFilters] = useState<InventoryFilters>({ ...defaultFilters, status: initialStatus === 'out' || initialStatus === 'low' ? initialStatus : 'all' });
  const [draft, setDraft] = useState<InventoryFilters>({ ...defaultFilters });
  const [filterOpen, setFilterOpen] = useState(false);
  const [restockOpen, setRestockOpen] = useState(false);
  const [restockQuery, setRestockQuery] = useState('');
  const today = todayInManila();
  const summary = inventorySummary(store.products, today);
  const resultPreview = preview.mode === 'search' || preview.mode === 'filtered';
  const visibleProducts = resultPreview ? [] : filterInventory(store.products, query, filters, today, getInventorySales(store.pos?.sales ?? []));
  const pageKey = JSON.stringify([query, filters, preview.mode, visibleProducts.map(product => product.id)]);
  const [pageState, setPageState] = useState<{ key: string; index: number }>({ key: '', index: 0 });
  const pageCount = Math.max(1, Math.ceil(visibleProducts.length / productPageSize));
  const pageIndex = pageState.key === pageKey ? Math.min(pageState.index, pageCount - 1) : 0;
  const pageProducts = visibleProducts.slice(pageIndex * productPageSize, (pageIndex + 1) * productPageSize);
  const productPath = routeBase === '/owner-inventory' ? '/owner-inventory/product' : '/operator-inventory/product';
  const productRoute = (id: string, mode: string) => push({ pathname: productPath, params: { id, mode } });
  const filtered = JSON.stringify(filters) !== JSON.stringify(defaultFilters) || !!query;
  const restockProducts = store.products.filter(product => product.name.toLowerCase().includes(restockQuery.trim().toLowerCase()));

  function goToPage(index: number) {
    setPageState({ key: pageKey, index });
    Keyboard.dismiss();
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }
  function resetResults() {
    preview.reset();
    setSearchState(state => ({ ...state, query: '' }));
    setFilters({ ...defaultFilters });
  }
  function openFilters() {
    Keyboard.dismiss();
    setDraft({ ...filters });
    setFilterOpen(true);
  }

  const searching = preview.mode === 'search' || (preview.mode !== 'filtered' && !!query.trim());
  const suggestions = !preview.loading && !resultPreview && focused && query.trim()
    ? store.products.filter(product => product.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 3)
    : [];
  const search = <SearchBar label="Search products" placeholder="Search Products" value={query}
    onChangeText={value => setSearchState(state => ({ ...state, query: value }))}
    onFocus={() => setSearchState(state => ({ ...state, focused: true }))}
    onBlur={() => setSearchState(state => ({ ...state, focused: false }))} onSubmitEditing={Keyboard.dismiss}
    onClear={() => setSearchState(state => ({ ...state, query: '' }))}
    results={suggestions.length > 0 ? suggestions.map(product => <Pressable key={product.id} accessibilityRole="button"
      onPress={() => { setSearchState(state => ({ ...state, query: product.name, focused: false })); Keyboard.dismiss(); }} className="min-h-12 justify-center px-3"><InvText>{product.name}</InvText></Pressable>) : undefined} />;
  const emptyList = () => <EmptyState icon={searching ? 'search' : 'inventory'}
    title={!store.products.length ? 'No products yet' : searching ? 'No products match your search' : 'No products in these filters'}
    description={!store.products.length ? canAdd ? 'Add your first product to start tracking stock.' : 'Ask the store owner to add products to inventory.' : 'Try another name or reset search and filters.'}
    action={store.products.length ? 'Reset search and filters' : canAdd ? 'Add Product' : undefined}
    actionVariant={store.products.length ? 'text' : undefined} actionTextColor={store.products.length ? tokens.color.royalBlue : undefined}
    onAction={store.products.length ? resetResults : canAdd ? () => push({ pathname: productPath, params: { mode: 'add' } }) : undefined} />;
  const showTopActions = canAdd || canRestock;
  const topActionRow = canAdd && canRestock ? <View className="flex-row gap-3"><View className="flex-1"><Button compact onPress={() => push({ pathname: productPath, params: { mode: 'add' } })}>Add Product</Button></View><View className="flex-1"><Button compact variant="secondary" disabled={preview.loading || !store.products.length} onPress={() => { Keyboard.dismiss(); setRestockQuery(''); setRestockOpen(true); }}>Restock</Button></View></View>
    : canAdd ? <Button compact onPress={() => push({ pathname: productPath, params: { mode: 'add' } })}>Add Product</Button>
      : canRestock ? <Button compact disabled={preview.loading || !store.products.length} onPress={() => { Keyboard.dismiss(); setRestockQuery(''); setRestockOpen(true); }}>Restock</Button>
        : null;

  if (!visible) return null;
  if (preview.loading) return <ProductContentWrapper animate={animate} changeKey={preview.mode}>
    {preview.control}
    <InventoryContentSkeleton actions={canAdd && canRestock ? 2 : showTopActions ? 1 : 0} />
  </ProductContentWrapper>;
  return <ProductContentWrapper animate={animate} changeKey={preview.mode}>
    <View className="flex-row gap-4 rounded-card border border-accent bg-ice-container p-4">
      <View className="min-w-0 flex-1 gap-2"><InvText bold size={11} color={tokens.color.royalBlue}>Total products</InvText><SkeletonMetric loading={preview.loading}><InvText bold size={26} color={tokens.color.royalBlue}>{summary.total}</InvText></SkeletonMetric></View>
      <View className="min-w-0 flex-[1.65] items-end gap-2"><InvText bold size={11} color={tokens.color.royalBlue}>Total inventory value</InvText><SkeletonMetric loading={preview.loading}><InvText bold size={26} color={tokens.color.royalBlue}>{formatPesos(summary.valueCentavos)}</InvText></SkeletonMetric></View>
    </View>
    <View className="flex-row flex-wrap gap-x-2">{(['good', 'low', 'out', 'nearExpiry'] as const).map(status => <View key={status} className="min-h-12 min-w-[44%] flex-1 justify-center">
      <View className="rounded-md border px-2 py-1" style={inventoryStatusAppearance(status)}><InvText size={11} color={inventoryStatusAppearance(status).color}>● {preview.loading ? '…' : status === 'low' ? summary.low + summary.critical : summary[status]} {status === 'good' ? 'Good' : status === 'nearExpiry' ? 'Nearing expiry' : statuses[status]}</InvText></View>
    </View>)}</View>
    {showTopActions && topActionRow}
    <View className="mt-1 flex-row items-center justify-between"><InvText bold size={16} color={tokens.color.textPrimary}>Products</InvText><InventoryFilterControl onPress={openFilters} /></View>
    {search}
    {filtered && <View className="flex-row items-center"><InvText>{visibleProducts.length} matching products</InvText></View>}
    {preview.loading ? <RecordSkeleton kind="product" /> : !visibleProducts.length ? emptyList() : pageProducts.map(product => {
      const status = stockCategory(productStock(product)), expiry = productExpiry(product, today);
      return <InvCard key={product.id}>
        <Pressable accessibilityRole="button" accessibilityLabel={'View ' + product.name} onPress={() => productRoute(product.id, 'details')} className="flex-row items-center gap-3">
          <View className="h-20 w-20 overflow-hidden rounded-control bg-ice-container">{product.photoUri && <Image source={{ uri: product.photoUri }} style={{ width: '100%', height: '100%' }} contentFit="cover" cachePolicy="disk" transition={reduced ? 0 : motion.state} />}</View>
          <View className="min-w-0 flex-1 gap-1"><InvText bold size={16} color={tokens.color.textPrimary}>{product.name}</InvText><InvText size={14}>{categoryLabels[product.category]}</InvText><View className="flex-row flex-wrap items-center gap-x-1"><InvText bold size={16} color={tokens.color.darkNavy}>{formatPesos(product.unitPriceCentavos)}</InvText><InvText size={14} color={tokens.color.textSecondary}>|</InvText><InvText size={14} color={inventoryStatusAppearance(status).color}>{statuses[status]}</InvText></View></View>
          <View className="min-w-[56px] items-center justify-center"><InvText size={14} color={tokens.color.textPrimary}>{productStock(product)} PCS</InvText></View>
        </Pressable>
        {(expiry.expired || expiry.nearExpiry) && <View className="flex-row flex-wrap gap-2">{expiry.expired && <InvText size={11} color={tokens.color.errorBase}>● Expired stock</InvText>}{expiry.nearExpiry && <InvText size={11} color={warningStockStatusColor}>● Nearing expiry</InvText>}</View>}
        {(canEdit || canRestock) && <View className="flex-row gap-3">{canEdit && <View className="min-w-0 flex-1"><Button compact variant="secondary" onPress={() => productRoute(product.id, 'edit')}>Edit</Button></View>}{canRestock && <View className="min-w-0 flex-1"><Button compact onPress={() => productRoute(product.id, 'restock')}>Restock</Button></View>}</View>}
      </InvCard>;
    })}
    {!preview.loading && visibleProducts.length > productPageSize && <PaginationControls pageIndex={pageIndex} pageCount={pageCount} itemName="product" onPageChange={goToPage} />}
    {preview.control}
    <InventoryFilterSheet visible={filterOpen} draft={draft} onChange={setDraft} onClose={() => setFilterOpen(false)}
      onApply={() => { setFilters({ ...draft }); setFilterOpen(false); }} />
    {canRestock && <InvModal visible={restockOpen} sheet title="Choose a product to restock" subtitle="Select a product to add stock lots." onClose={() => setRestockOpen(false)}>
      <InvFieldSearch value={restockQuery} onChange={setRestockQuery} />
      <View className="flex-row items-center justify-between gap-2"><InvText bold color={tokens.color.royalBlue}>Products</InvText><InvText size={10}>{restockProducts.length} {restockProducts.length === 1 ? 'product' : 'products'}</InvText></View>
      {!restockProducts.length && <InvText>No products match your search.</InvText>}
      {restockProducts.map(product => {
        const status = stockCategory(productStock(product));
        return <Pressable key={product.id} accessibilityRole="button" accessibilityLabel={'Restock ' + product.name} onPress={() => { Keyboard.dismiss(); setRestockOpen(false); productRoute(product.id, 'restock'); }} className="min-h-20 flex-row items-center gap-3 rounded-control border border-outline bg-white p-3">
          <View className="h-14 w-14 overflow-hidden rounded-control bg-ice-container">{product.photoUri && <Image source={{ uri: product.photoUri }} style={{ width: '100%', height: '100%' }} contentFit="cover" cachePolicy="disk" transition={reduced ? 0 : motion.state} />}</View>
          <View className="min-w-0 flex-1 gap-1"><View className="min-h-6 flex-row items-center gap-2"><View className="min-w-0 flex-1"><InvText bold color={tokens.color.textPrimary}>{product.name}</InvText></View><PosIcon name="chevronRight" size={18} color={tokens.color.royalBlue} /></View><InvText size={10}>{categoryLabels[product.category]}</InvText><View className="flex-row items-center gap-2"><View className="min-w-0 flex-1"><InvText size={10}>{productStock(product)} PCS available</InvText></View><View className="min-w-[88px] items-end"><InvText bold size={10} color={inventoryStatusAppearance(status).color}>{statuses[status]}</InvText></View></View></View>
        </Pressable>;
      })}
    </InvModal>}
  </ProductContentWrapper>;
}

function ProductContentWrapper({ animate, changeKey, children }: { animate: boolean; changeKey: string | boolean; children: React.ReactNode }) {
  return animate ? <MotionContent changeKey={changeKey} className="gap-3">{children}</MotionContent> : <View className="gap-3">{children}</View>;
}

function InvFieldSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <SearchBar label="Search products to restock" placeholder="Search Product..." value={value} onChangeText={onChange} onClear={() => onChange('')} />;
}
function SkeletonMetric({ loading, children }: { loading: boolean; children: React.ReactNode }) {
  return loading ? <Skeleton><LoadingSlot loading>{children}</LoadingSlot></Skeleton> : <>{children}</>;
}
