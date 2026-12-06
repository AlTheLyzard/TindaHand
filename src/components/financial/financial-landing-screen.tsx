import tokens from '@/constants/design-tokens.json';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import { FinancialFrame, financialRoot } from './financial-frame';
import { PosIcon } from '@/components/pos/pos-icon';
import { MenuIcon } from '@/components/menu/menu-icon';
import { MotionPressable } from '@/components/ui/motion-pressable';
import { MotionContent } from '@/components/ui/motion-content';
import { FocusRise } from '@/components/ui/focus-rise';
import { EmptyState, Skeleton, SkeletonBar } from '@/components/ui/content-state';
import { useTranslation } from '@/i18n/use-translation';
import { financialRepository } from '@/services/financial';
import { useAuthFlow } from '@/state/auth-flow';
import { reportTimestamp, reportTitles } from '@/utils/financial';

const cards = [
  { kind: 'general-journal', description: 'financial.journal.description', icon: require('@/assets/images/financial/journal.svg') },
  { kind: 'general-ledger', description: 'financial.ledger.description', icon: require('@/assets/images/financial/ledger.svg') },
  { kind: 'income-statement', description: 'financial.income.description', icon: require('@/assets/images/financial/income.svg') },
  { kind: 'balance-sheet', description: 'financial.balance.description', icon: require('@/assets/images/financial/balance.svg') },
] as const;
export function FinancialLandingScreen() {
  const { t } = useTranslation();
  const { owner } = useAuthFlow();
  const [status, setStatus] = useState<{ updatedAt: string; storeName: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pressedCard, setPressedCard] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void financialRepository.getStatus(owner).then(value => { if (active) { setStatus(value); setFailed(false); } }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [owner, revision]);
  return <FinancialFrame title={t('financial.title')} landing onRefresh={() => setRevision(value => value + 1)}>
    <FocusRise index={1}><Text className="-mt-4 mb-10 type-micro-caption leading-[18px] text-text-secondary">{t('financial.subtitle')}</Text></FocusRise>
    <FocusRise index={2}><View className="gap-4">{cards.map(card => <MotionPressable key={card.kind} accessibilityRole="button" accessibilityLabel={reportTitles[card.kind]}
      onPress={() => router.navigate(`${financialRoot}/${card.kind}`)} fadeOnPress={false}
      onPressIn={() => setPressedCard(card.kind)} onPressOut={() => setPressedCard(null)}
      className="min-h-[94px] flex-row items-center gap-4 rounded-card border border-outline bg-white px-4 py-4 active:bg-ice-container">
      <View className="h-12 w-12 items-center justify-center rounded-pill" style={{ backgroundColor: pressedCard === card.kind ? tokens.color.darkNavy : tokens.color.appBackground }}>
        <Image source={card.icon} style={{ width: 24, height: 24 }} contentFit="contain" tintColor={pressedCard === card.kind ? tokens.color.surfaceCard : tokens.color.royalBlue} accessible={false} />
      </View>
      <View className="min-w-0 flex-1 gap-1"><Text className=" type-button-cta leading-[21px] text-brand">{reportTitles[card.kind]}</Text><Text className=" type-helper leading-[15px] text-text-secondary">{t(card.description)}</Text></View>
      <MenuIcon name="chevronRight" size={18} />
    </MotionPressable>)}</View></FocusRise>
    <FocusRise index={3}><View className="mt-6">
      <MotionContent changeKey={failed ? 'error' : status ? 'ready' : 'loading'}>
      {failed ? <EmptyState title={t('financial.loadFailed')} description={t('financial.mock')} action={t('financial.refresh')} onAction={() => setRevision(value => value + 1)} /> : status ? <View className="gap-2 rounded-control border border-accent bg-accent-soft p-4">
        <View className="flex-row items-center gap-2"><PosIcon name="checkCircle" size={20} color={tokens.color.royalBlue} /><Text className=" type-label-nav text-action">{t('financial.updated')}</Text></View>
        <Text className=" type-helper text-brand">{t('financial.lastUpdated', { date: reportTimestamp(status.updatedAt) })}</Text>
      </View> : <Skeleton><SkeletonBar height={70} /></Skeleton>}
      </MotionContent>
    </View></FocusRise>
    <FocusRise index={4}><Text className="mb-14 mt-3 type-helper text-text-secondary">{t('financial.mock')}</Text></FocusRise>
  </FinancialFrame>;
}
