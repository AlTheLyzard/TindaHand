/**
 * ReauthModal — token overlay for the signed-in person (May-Ari or Kahera).
 *
 * Shown when apiFetch gets a 401 that is about the login token itself:
 *  - 'expired'  → "Session Expired": unlock with your own PIN.
 *  - 'no-token' → only for an offline-grace session (PIN accepted offline, no
 *    server token yet). Never says "Session Expired"; once the server is
 *    reachable it offers the same PIN unlock ("Back Online") to get a real token,
 *    and can be dismissed with "Later".
 * Wrong-PIN 401s from Settings are NOT routed here (see utils/auth-401.ts).
 *
 * Mount once inside the root layout. It is invisible until a signal arrives.
 */

import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { QuickPinUnlock, type QuickUnlockVariant } from '@/components/auth/quick-pin-unlock';
import { MotionModal } from '@/components/ui/motion-modal';
import tokens from '@/constants/design-tokens.json';
import { isServerReachable } from '@/services/reauth-api';
import { on401 } from '@/services/reauth-event';
import { clearToken } from '@/services/token-storage';
import { useAuthFlow } from '@/state/auth-flow';

/** After "Later", don't ask an offline-grace session again for this long. */
const RECONNECT_SNOOZE_MS = 5 * 60 * 1000;

export function ReauthModal() {
  const [variant, setVariant] = useState<QuickUnlockVariant | null>(null);
  const insets = useSafeAreaInsets();
  const { clear: fullLogout, deviceSession } = useAuthFlow();
  const sessionRef = useRef(deviceSession);
  useEffect(() => { sessionRef.current = deviceSession; }, [deviceSession]);
  const snoozedUntil = useRef(0);
  const probing = useRef(false);

  useEffect(() => on401(reason => {
    const session = sessionRef.current;
    if (!session) return; // nobody signed in — a stale request, nothing to unlock
    if (reason === 'expired') {
      // Avoid showing again if already visible (parallel requests all 401).
      setVariant(prev => prev ?? 'expired');
      return;
    }
    // 'no-token': only an offline-grace session legitimately has no token.
    if (!session.id.startsWith('offline-grace-')) return;
    if (probing.current || Date.now() < snoozedUntil.current) return;
    probing.current = true;
    void isServerReachable().then(online => {
      if (online) setVariant(prev => prev ?? 'reconnect');
      else snoozedUntil.current = Date.now() + 30_000; // still offline: check again shortly
    }).finally(() => { probing.current = false; });
  }), []);

  const close = useCallback(() => setVariant(null), []);
  const later = useCallback(() => { snoozedUntil.current = Date.now() + RECONNECT_SNOOZE_MS; setVariant(null); }, []);
  const switchAccount = useCallback(() => {
    setVariant(null);
    // Small delay so the modal closes before navigation resets
    setTimeout(() => {
      void (async () => {
        await clearToken();
        fullLogout();
        router.replace('/choose-account');
      })();
    }, 300);
  }, [fullLogout]);

  return (
    <MotionModal
      visible={variant !== null}
      onRequestClose={() => { /* back button must not dismiss — unlock or switch account */ }}
    >
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }}>
          <View
            accessibilityViewIsModal
            style={{
              width: '100%',
              maxWidth: 412,
              backgroundColor: tokens.color.surfaceCard,
              borderRadius: tokens.radius.card,
              padding: 24,
              shadowColor: '#000',
              shadowOffset: { width: 0, height: 4 },
              shadowOpacity: 0.18,
              shadowRadius: 16,
              elevation: 8,
            }}
          >
            {variant !== null && (
              <QuickPinUnlock
                key={variant}
                variant={variant}
                onUnlocked={close}
                onSwitchAccount={switchAccount}
                onLater={variant === 'reconnect' ? later : undefined}
              />
            )}
          </View>
        </View>
      </KeyboardAvoidingView>
    </MotionModal>
  );
}
