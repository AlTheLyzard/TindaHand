import tokens from '@/constants/design-tokens.json';
import { motion } from '@/constants/motion';
import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { SuccessCheck } from './success-check';
import { useMotionReduced } from '@/state/motion';
import { usePresentationVisible } from '@/state/presentation';

/** Filled translucent layers render on both platforms without shadow support.
 * Only the halo pulses; the complete check stays sharp and stationary. */
export function SuccessHalo({ visible, eventKey }: { visible: boolean; eventKey: string }) {
  const reduced = useMotionReduced();
  const presented = usePresentationVisible();
  const pulse = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(pulse); pulse.set(0);
    if (!reduced && visible && presented) pulse.set(withRepeat(withTiming(1, {
      duration: motion.successHaloPulse, easing: Easing.inOut(Easing.sin), reduceMotion: ReduceMotion.Never,
    }), -1, true, undefined, ReduceMotion.Never));
    return () => { cancelAnimation(pulse); pulse.set(0); };
  }, [eventKey, presented, pulse, reduced, visible]);
  const halo = useAnimatedStyle(() => ({ opacity: 0.65 + pulse.get() * 0.35, transform: [{ scale: 1 + pulse.get() * 0.08 }] }));
  return <View testID="success-halo" accessible={false} style={{ width: 104, height: 104, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }}>
    <Animated.View testID="success-halo-pulse" pointerEvents="none" style={[{ position: 'absolute', width: 96, height: 96, borderRadius: 48, backgroundColor: tokens.overlay.successHaloLight, alignItems: 'center', justifyContent: 'center' }, halo]}>
      <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: tokens.overlay.successHaloMedium, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: tokens.overlay.successHaloStrong }} />
      </View>
    </Animated.View>
    <SuccessCheck size={48} animate={false} visible={visible} eventKey={eventKey} surfaceColor={tokens.color.successTint} color={tokens.color.successBase} />
  </View>;
}
