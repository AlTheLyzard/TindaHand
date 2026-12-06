import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { Button } from '@/components/ui/button';
import tokens from '@/constants/design-tokens.json';
import { dismissFailedSale, getFailedSales, subscribeFailedSales, type FailedSale } from '@/services/pending-sales';

/**
 * Sales that were queued offline but that the server then refused for good
 * (e.g. not enough stock). Shown with the server's reason until dismissed, so
 * the owner knows the sale did not reach the books.
 */
export function FailedSalesNotice({ ownerId }: { ownerId: string }) {
  const [failed, setFailed] = useState<FailedSale[]>([]);
  const load = useCallback(() => { void getFailedSales(ownerId).then(setFailed).catch(() => undefined); }, [ownerId]);
  useEffect(() => { load(); return subscribeFailedSales(load); }, [load]);
  if (!failed.length) return null;
  return (
    <View accessibilityRole="alert" style={{ gap: 8, margin: 12, padding: 12, borderRadius: tokens.radius.card, borderWidth: 1, borderColor: tokens.color.errorBase, backgroundColor: tokens.color.errorTint }}>
      <Text style={{ fontFamily: 'Poppins_600SemiBold', fontSize: 13, color: tokens.color.errorBase }}>
        {failed.length === 1 ? '1 sale could not be synced' : `${failed.length} sales could not be synced`}
      </Text>
      {failed.map(item => (
        <View key={item.sale.id} style={{ gap: 4 }}>
          <Text style={{ fontFamily: 'Poppins_400Regular', fontSize: 12, color: tokens.color.textPrimary }}>
            {new Date(item.sale.occurredAt).toLocaleString('en-PH')} — {item.reason}
          </Text>
          <Button variant="secondary" compact onPress={() => { void dismissFailedSale(ownerId, item.sale.id); }}>Dismiss</Button>
        </View>
      ))}
    </View>
  );
}
