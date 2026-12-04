import { ButtonSurface, IconButton } from '@/components/ui/button';
import type { ViewInstance } from 'react-native';
import { MotionOverlay } from '@/components/ui/motion-overlay';
import { MotionPressable as Pressable } from '@/components/ui/motion-pressable';
import { router, useLocalSearchParams, usePathname } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';

import { MenuRow } from '@/components/menu/menu-row';
import { MenuIcon } from '@/components/menu/menu-icon';
import { ProfileAvatar } from '@/components/profile/profile-avatar';
import { ConfirmationContent } from '@/components/ui/confirmation-content';
import { FocusRise } from '@/components/ui/focus-rise';
import { operatorMenuTools } from '@/data/menu';
import { useMenuDescriptions } from '@/hooks/use-menu-descriptions';
import { useMenuDrawerTransition } from '@/hooks/use-menu-drawer-transition';
import { useAuthFlow } from '@/state/auth-flow';
import { useSettings } from '@/state/settings';
import { hasCapability } from '@/utils/operator-access';
import tokens from '@/constants/design-tokens.json';
import type { OwnerToolId } from '@/types/menu';

const descriptionLengths = operatorMenuTools.map(tool => tool.subtitle ? Array.from(tool.subtitle).length : 0);

/** Operator counterpart to the Owner More Tools overlay; keeps its host screen mounted. */
export function OperatorMenuDrawer({ visible, onClose, onPresentationChange, onNavigate }: {
  visible: boolean; onClose: () => void;
  onPresentationChange?: (presented: boolean) => void;
  onNavigate?: (action: () => void) => void;
}) {
  const { clear, deviceSession } = useAuthFlow();
  const settings = useSettings();
  const session = deviceSession?.role === 'operator' ? deviceSession : null;
  const pathname = usePathname();
  const params = useLocalSearchParams<{ section?: string }>();
  const section = typeof params.section === 'string' ? params.section : '';
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const closeButton = useRef<ViewInstance>(null);
  const panel = useRef<ViewInstance>(null);
  const pendingAction = useRef<(() => void) | null>(null);
  const selecting = useRef(false);
  const desired = useRef(visible);
  const finishDismissal = useCallback(() => {
    const action = pendingAction.current;
    pendingAction.current = null;
    selecting.current = false;
    action?.();
  }, []);
  const motion = useMenuDrawerTransition(visible, finishDismissal);
  useLayoutEffect(() => { onPresentationChange?.(motion.presented); }, [motion.presented, onPresentationChange]);
  const { progress } = motion;
  const descriptions = useMenuDescriptions(visible, motion.opened, motion.reduced, descriptionLengths);
  const drawerWidth = Math.min(width * 0.8, 360);
  const drawerStyle = useAnimatedStyle(() => ({ transform: [{ translateX: (progress.value - 1) * drawerWidth }] }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const operator = session?.operatorId ? settings.cashiers(session.ownerId).find(item => item.id === session.operatorId) : undefined;
  const name = operator?.name ?? session?.operator.name ?? session?.displayName ?? 'Operator';
  const canProfile = hasCapability(session, 'profile');
  const tools = operatorMenuTools.filter(tool => tool.id === 'transaction-history'
    ? hasCapability(session, 'transactions')
    : tool.id === 'receivables' ? hasCapability(session, 'receivables') : hasCapability(session, 'settings'));

  useEffect(() => {
    desired.current = visible;
    if (visible) { pendingAction.current = null; selecting.current = false; }
  }, [visible]);
  useEffect(() => () => { pendingAction.current = null; }, []);
  useEffect(() => {
    if (Platform.OS === 'web' && panel.current) (panel.current as unknown as { inert: boolean }).inert = confirmLogout;
  }, [confirmLogout]);
  function close() {
    desired.current = false;
    setConfirmLogout(false);
    onClose();
  }
  function navigate(action: () => void) {
    if (!desired.current || selecting.current) return;
    selecting.current = true;
    pendingAction.current = () => { if (onNavigate) onNavigate(action); else action(); };
    close();
  }
  function open(tool: OwnerToolId) {
    if (tool === 'transaction-history') navigate(() => router.navigate({ pathname: '/operator-more', params: { section: 'transactions' } }));
    else if (tool === 'receivables') navigate(() => router.navigate('/operator-receivables' as never));
    else if (tool === 'settings') navigate(() => router.navigate({ pathname: '/operator-more', params: { section: 'settings' } }));
  }
  return <Modal visible={motion.presented} transparent animationType="none" presentationStyle="overFullScreen"
    statusBarTranslucent navigationBarTranslucent onDismiss={motion.onDismiss}
    onRequestClose={() => confirmLogout ? setConfirmLogout(false) : close()}
    onShow={() => {
      motion.onShow();
      if (!closeButton.current) return;
      if (Platform.OS === 'web') closeButton.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(closeButton.current, 'focus');
    }}>
    <View className="flex-1" accessibilityViewIsModal onAccessibilityEscape={() => confirmLogout ? setConfirmLogout(false) : close()}>
      <Animated.View testID="more-tools-backdrop" style={[StyleSheet.absoluteFill, { backgroundColor: tokens.overlay.navy }, backdropStyle]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close More Tools backdrop" onPress={close} style={StyleSheet.absoluteFill} />
      </Animated.View>
      <Animated.View style={[{ flex: 1, width: drawerWidth }, drawerStyle]}>
        <SafeAreaView ref={panel} testID="more-tools-drawer" edges={['top', 'left']} className="flex-1 bg-white"
          pointerEvents={confirmLogout || !visible ? 'none' : 'auto'} accessibilityElementsHidden={confirmLogout}
          importantForAccessibility={confirmLogout ? 'no-hide-descendants' : 'auto'} aria-hidden={confirmLogout}>
          <ScrollView contentContainerStyle={{ paddingTop: 40, paddingHorizontal: 20,
            paddingBottom: insets.bottom + tokens.spacing.four }}>
            <FocusRise active={visible} index={0} className="mb-6 flex-row items-center gap-3">
              <Text accessibilityRole="header" className="min-w-0 flex-1 type-h2-section leading-9 text-brand">More Tools</Text>
              <IconButton ref={closeButton} accessibilityLabel="Close More Tools" onPress={close} className="min-h-12 min-w-12 items-center justify-center" icon={() => <MenuIcon name="close" />} />
            </FocusRise>
            <FocusRise active={visible} index={1}>
            <Pressable accessibilityRole={canProfile ? 'button' : undefined}
              accessibilityLabel={`Profile: ${name}, ${session?.operatorId ?? ''}, Kahera`}
              accessibilityHint={canProfile ? 'Opens Profile' : undefined} disabled={!canProfile}
              onPress={() => navigate(() => router.navigate('/operator-profile' as never))}
              className="mb-6 flex-row items-start gap-3 rounded-card bg-canvas p-4">
              <ProfileAvatar size={40} avatarId={operator?.avatarId} />
              <View className="min-w-0 flex-1 gap-2">
                <Text className=" type-h3-heading leading-[27px] text-brand">{name}</Text>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="min-w-0 flex-1 type-micro-caption leading-[18px] text-text-secondary">{session?.operatorId}</Text>
                  <View className="shrink-0 rounded-control bg-brand px-2 py-1"><Text className=" type-label-nav leading-[18px] text-white">Kahera</Text></View>
                </View>
              </View>
            </Pressable>
            </FocusRise>
            <FocusRise active={visible} index={2}>
            <View>
              {tools.map(tool => {
                const optionIndex = operatorMenuTools.findIndex(option => option.id === tool.id);
                return <View key={tool.id}>
                  {tool.id === 'settings' && <View className="mb-1 mt-1 border-t border-outline" />}
                  <MenuRow tool={tool} selected={tool.id === 'settings'
                    ? (pathname === '/operator-more' && section === 'settings') || pathname.startsWith('/operator-settings')
                    : tool.id === 'receivables' ? pathname.startsWith('/operator-receivables')
                      : pathname === '/operator-more' && section === 'transactions'}
                    onPress={() => open(tool.id)} optionIndex={optionIndex} frame={descriptions.frame}
                    characters={descriptions.characters[optionIndex] ?? 0}
                    preparing={visible && !motion.opened && !motion.reduced} />
                </View>;
              })}
              <ButtonSurface variant="destructiveText" accessibilityRole="button" accessibilityLabel="Log Out"
                accessibilityHint="Asks for confirmation before ending your session" onPress={() => setConfirmLogout(true)}
                className="min-h-[72px] flex-row items-center gap-3 rounded-surface px-3 py-3">
                {({ color }) => <><MenuIcon name="logout" /><Text className="min-w-0 flex-1 type-body-primary leading-6" style={{ color }}>Log Out</Text></>}
              </ButtonSurface>
            </View>
            </FocusRise>
          </ScrollView>
        </SafeAreaView>
      </Animated.View>
      <MotionOverlay visible={confirmLogout}>{confirmLogout && <ScrollView style={StyleSheet.absoluteFill} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20, paddingHorizontal: 20 }}>
        <ConfirmationContent title="Log Out" message="Are you sure you want to log out of TindaHand?" cancelLabel="Cancel" confirmLabel="Log out"
          onCancel={() => setConfirmLogout(false)} onConfirm={() => {
            navigate(() => {
              clear();
              if (router.canDismiss()) router.dismissAll();
              router.replace({ pathname: '/login', params: { role: 'cashier' } });
            });
          }} />
      </ScrollView>}</MotionOverlay>
    </View>
  </Modal>;
}
