import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';

import { AuthBackground } from '@/components/auth/auth-background';
import { QuickPinUnlock } from '@/components/auth/quick-pin-unlock';
import { RoleLoginScreen } from '@/components/auth/role-login-screen';
import { MOCK_AUTH_ENABLED } from '@/config/mock-auth';
import tokens from '@/constants/design-tokens.json';
import { authenticationService } from '@/services/authentication';
import { clearToken } from '@/services/token-storage';
import { useAuthFlow } from '@/state/auth-flow';
import { parseAccountRole } from '@/utils/account-access';
import { useSyncExternalStore } from 'react';

export default function LoginRoute() {
  const params = useLocalSearchParams<{ role?: string | string[]; pinReset?: string }>();
  const { deviceSession, clear } = useAuthFlow();
  const [justUnlocked, setJustUnlocked] = useState(false);
  const back = useCallback(() => router.dismissTo('/choose-account'), []);
  const role = parseAccountRole(params.role);
  const directory = useSyncExternalStore(authenticationService.subscribeAccountDirectory,
    authenticationService.getAccountDirectorySnapshot, authenticationService.getAccountDirectorySnapshot);

  // App lock (background timeout / cold restart while locked): ask only for the
  // signed-in person's own PIN instead of the full May-Ari ID + PIN form.
  if (!MOCK_AUTH_ENABLED && (deviceSession?.locked || justUnlocked)) {
    const target = deviceSession?.role === 'operator' ? '/operator-pos' : '/owner-dashboard';
    return <AuthBackground headerWave>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}>
          <View style={{ width: '100%', maxWidth: 412, alignSelf: 'center', backgroundColor: tokens.color.surfaceCard, borderRadius: tokens.radius.card, padding: 24 }}>
            <QuickPinUnlock
              variant="locked"
              onUnlocked={() => { setJustUnlocked(true); if (router.canDismiss()) router.dismissAll(); router.replace(target); }}
              onSwitchAccount={() => { void (async () => { await clearToken(); clear(); router.replace('/choose-account'); })(); }}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </AuthBackground>;
  }

  if (!role) return <Redirect href="/choose-account" />;
  // When real auth is on, the mock directory is always empty — skip the guard entirely.
  // The Choose Account screen controls whether these cards appear; trust it.
  if (MOCK_AUTH_ENABLED) {

    if (role === 'owner' ? directory.owners.length === 0 : !directory.hasOperators) return <Redirect href="/choose-account" />;
  }

  return <RoleLoginScreen key={role} role={role} pinReset={params.pinReset === '1'}
    onBack={back}
    onSuccess={() => { if (router.canDismiss()) router.dismissAll(); router.replace(role === 'owner' ? '/owner-dashboard' : '/operator-pos'); }} />;
}
