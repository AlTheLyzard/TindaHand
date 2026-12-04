import tokens from '@/constants/design-tokens.json';
import { motion } from '@/constants/motion';
import { useMotionReduced } from '@/state/motion';
import { MotionLayout } from '@/components/ui/motion-content';
import { useEffect, useRef } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { cancelAnimation, ReduceMotion, useAnimatedStyle, useSharedValue, withSequence, withSpring } from 'react-native-reanimated';

/** Shared count-change pop for compact badges; returns transform only, without a layout transition. */
export function useCountBadgePop(count: number) {
  const reduced = useMotionReduced();
  const scale = useSharedValue(1);
  const previous = useRef(count);
  useEffect(() => {
    cancelAnimation(scale);
    if (previous.current !== count) {
      previous.current = count;
      scale.set(reduced ? 1 : withSequence(
        withSpring(motion.badgeScale, { ...motion.badgeSpring, reduceMotion: ReduceMotion.System }),
        withSpring(1, { ...motion.badgeSpring, reduceMotion: ReduceMotion.System }),
      ));
    } else if (reduced) scale.set(1);
    return () => cancelAnimation(scale);
  }, [count, reduced, scale]);
  return useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
}

export function CountBadge({ count, backgroundColor, textColor }: { count: number; backgroundColor: string; textColor: string }) {
  const animatedStyle = useCountBadgePop(count);
  return <MotionLayout style={animatedStyle as unknown as StyleProp<ViewStyle>}>
    <View style={{ minWidth: tokens.size.statusIndicator - tokens.spacing.half, minHeight: tokens.size.statusIndicator - tokens.spacing.half, paddingHorizontal: tokens.spacing.half,
      alignItems: 'center', justifyContent: 'center', borderRadius: tokens.radius.pill, backgroundColor }}>
      <Text className="type-status-badge" style={{ color: textColor }}>{count}</Text>
    </View>
  </MotionLayout>;
}
