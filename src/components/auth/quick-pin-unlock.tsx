/**
 * QuickPinUnlock — GCash-style unlock for the person already signed in on this
 * device. It remembers who they are (role + IDs stored at login) and asks only
 * for their OWN PIN: the May-Ari's PIN for an owner session, that Kahera's own
 * PIN for a Kahera session.
 *
 * Used by the session overlay (token expired / reconnect) and by the app-lock
 * screen. Fallbacks:
 *  - owners who forgot their PIN can use email + password (/auth/reauth);
 *  - "Not you? Switch account" signs out fully.
 * When the server is unreachable, a LOCK (not an expiry) can still be opened by
 * checking the PIN against the hash cached at the last online login.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Text, TouchableOpacity, View, type TextInputInstance } from 'react-native';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import tokens from '@/constants/design-tokens.json';
import { ApiError } from '@/services/api';
import { postReauth, postReauthPin } from '@/services/reauth-api';
import {
  clearSessionLocked,
  getKaheraId,
  getOfflineKaheraPinHash,
  getOfflineOwnerPinHash,
  getOwnerId,
  getOwnerName,
  getRole,
  getToken,
  saveToken,
} from '@/services/token-storage';
import { useAuthFlow } from '@/state/auth-flow';
import { kaheraPinScope, ownerPinScope, verifyPin } from '@/utils/pin-hash';

export type QuickUnlockVariant = 'expired' | 'locked' | 'reconnect';

type Identity = { role: 'owner' | 'cashier'; ownerId: string; kaheraId: string | null; name: string };

const COPY: Record<QuickUnlockVariant, { title: string; body: string }> = {
  expired: { title: 'Session Expired', body: 'Enter your PIN to continue where you left off.' },
  locked: { title: 'App Locked', body: 'Enter your PIN to unlock.' },
  reconnect: { title: 'Back Online', body: 'Enter your PIN to sync the work you did offline.' },
};

const font = (name: string) => ({ fontFamily: name });

export function QuickPinUnlock({ variant, onUnlocked, onSwitchAccount, onLater }: {
  variant: QuickUnlockVariant;
  onUnlocked: () => void;
  /** Called after the stored login was cleared; host navigates to account choice. */
  onSwitchAccount: () => void;
  /** Reconnect variant only: dismiss for now. */
  onLater?: () => void;
}) {
  const { refreshSession, setOfflineGrace } = useAuthFlow();
  const [identity, setIdentity] = useState<Identity | null | undefined>(undefined); // undefined = loading
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [role, ownerId, kaheraId, name] = await Promise.all([getRole(), getOwnerId(), getKaheraId(), getOwnerName()]);
      if (!active) return;
      setIdentity(ownerId && (role === 'owner' || kaheraId) ? { role, ownerId, kaheraId, name: name ?? '' } : null);
    })().catch(() => { if (active) setIdentity(null); });
    return () => { active = false; };
  }, []);

  const finishOnline = useCallback(async (result: { access_token: string; full_name: string }, who: Identity) => {
    await saveToken(result.access_token, result.full_name || who.name, who.ownerId, who.role, who.kaheraId ?? undefined);
    await refreshSession(false);
    onUnlocked();
  }, [onUnlocked, refreshSession]);

  const unlockWithPin = useCallback(async () => {
    if (!identity || busy) return;
    if (!/^\d{4}$/.test(pin)) { setError('Enter your 4-digit PIN.'); return; }
    Keyboard.dismiss();
    setBusy(true); setError(null);
    try {
      const result = await postReauthPin({ role: identity.role, ownerId: identity.ownerId, kaheraId: identity.kaheraId ?? undefined, pin });
      setPin('');
      await finishOnline(result, identity);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.status === 429 ? err.message : err.status === 401 ? err.message : 'Could not unlock. Please try again.');
        return;
      }
      // Network failure. Only an app LOCK may be opened offline, against the PIN hash cached at the last online login.
      if (variant !== 'locked') {
        setError(variant === 'reconnect' ? 'Still offline. Try again when you have a connection.' : 'No connection. Connect to the internet to renew your session.');
        return;
      }
      try {
        const cached = identity.role === 'owner'
          ? await getOfflineOwnerPinHash(identity.ownerId)
          : await getOfflineKaheraPinHash(identity.ownerId, identity.kaheraId!);
        const scope = identity.role === 'owner' ? ownerPinScope(identity.ownerId) : kaheraPinScope(identity.ownerId, identity.kaheraId!);
        if (!cached || !(await verifyPin(scope, pin, cached))) { setError('Incorrect PIN.'); return; }
        setPin('');
        await clearSessionLocked();
        if (await getToken()) await refreshSession(false);
        else setOfflineGrace({ id: identity.ownerId, name: identity.name }, identity.role, identity.kaheraId ?? undefined);
        onUnlocked();
      } catch {
        setError('Could not unlock. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }, [busy, finishOnline, identity, onUnlocked, pin, refreshSession, setOfflineGrace, variant]);

  const unlockWithPassword = useCallback(async () => {
    // Email + password belongs to the May-Ari account, so it is offered to owner sessions only.
    if (!identity || identity.role !== 'owner' || busy) return;
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    Keyboard.dismiss();
    setBusy(true); setError(null);
    try {
      const result = await postReauth({ email: email.trim(), password });
      await finishOnline(result, identity);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'Incorrect email or password.' : 'Could not connect. Check your internet and try again.');
    } finally {
      setBusy(false);
    }
  }, [busy, email, finishOnline, identity, password]);

  const copy = COPY[variant];
  const label = (text: string, extra?: object) => (
    <Text style={{ ...font('Poppins_400Regular'), fontSize: 13, color: tokens.color.textSecondary, lineHeight: 20, ...extra }}>{text}</Text>
  );
  const link = (text: string, onPress: () => void, accessibilityLabel = text) => (
    <TouchableOpacity onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={{ alignItems: 'center', paddingVertical: 6, minHeight: 36, justifyContent: 'center' }}>
      <Text style={{ ...font('Poppins_500Medium'), fontSize: 13, color: busy ? tokens.color.textDisabled : tokens.color.textSecondary, textDecorationLine: 'underline' }}>{text}</Text>
    </TouchableOpacity>
  );

  if (identity === undefined) return <View style={{ gap: 6 }}>{label('Loading…')}</View>;

  const isOwner = identity?.role === 'owner';
  const who = identity
    ? `${identity.name ? identity.name + ' · ' : ''}${isOwner ? identity.ownerId : identity.kaheraId}`
    : '';

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ ...font('Poppins_600SemiBold'), fontSize: 18, color: tokens.color.darkNavy, lineHeight: 24 }}>{copy.title}</Text>
        {label(copy.body)}
        {!!who && label(`Signed in as ${who}`, { fontSize: 12 })}
      </View>

      {identity === null ? <>
        {/* No remembered identity on this device — nothing to unlock; send to the account screen. */}
        {label('We could not find who was signed in on this device.')}
        <Button onPress={onSwitchAccount}>Sign In</Button>
      </> : mode === 'pin' ? <>
        <FormField
          label="PIN"
          value={pin}
          onChangeText={v => { setPin(v.replace(/[^0-9]/g, '').slice(0, 4)); setError(null); }}
          pin
          pinIndicators
          pinVisibilityToggle={pin.length > 0}
          pinLengthIndicator={pin.length === 0}
          keyboardType="number-pad"
          maxLength={4}
          editable={!busy}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => { void unlockWithPin(); }}
          error={error ?? undefined}
        />
        <Button onPress={() => { void unlockWithPin(); }} loading={busy} disabled={busy || pin.length !== 4}>Unlock</Button>
        {variant === 'reconnect' && !!onLater && link('Later', onLater)}
        {isOwner
          ? link('Forgot PIN? Use email and password', () => { setMode('password'); setError(null); })
          : label('Forgot your PIN? Ask your May-Ari to reset it.', { textAlign: 'center', fontSize: 12 })}
        {link('Not you? Switch account', onSwitchAccount)}
      </> : <>
        <FormField
          label="Email"
          value={email}
          onChangeText={v => { setEmail(v); setError(null); }}
          placeholder="your@email.com"
          placeholderTextColor={tokens.color.textDisabled}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          autoCorrect={false}
          editable={!busy}
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <FormField
          ref={passwordRef}
          label="Password"
          value={password}
          onChangeText={v => { setPassword(v); setError(null); }}
          placeholder="Your account password"
          placeholderTextColor={tokens.color.textDisabled}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          autoCorrect={false}
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={() => { void unlockWithPassword(); }}
          error={error ?? undefined}
        />
        <Button onPress={() => { void unlockWithPassword(); }} loading={busy} disabled={busy}>Continue</Button>
        {link('Back to PIN', () => { setMode('pin'); setError(null); })}
      </>}
    </View>
  );
}
