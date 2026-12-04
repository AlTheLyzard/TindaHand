import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, ReduceMotion, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { ButtonSurface } from '@/components/ui/button';
import { PosIcon } from '@/components/pos/pos-icon';
import { motion } from '@/constants/motion';
import { useMotionReduced } from '@/state/motion';

/** Shared, compact quantity controls for cart and product-selection rows. */
export function QuantityStepper({ value, valueLabel, decreaseLabel, increaseLabel, onDecrease, onIncrease,
  decreaseDisabled = false, increaseDisabled = false, compact = false, valueTextClassName = 'type-list-financial text-text-primary' }: {
  value: number; valueLabel: string; decreaseLabel: string; increaseLabel: string;
  onDecrease: () => void; onIncrease: () => void;
  decreaseDisabled?: boolean; increaseDisabled?: boolean; compact?: boolean; valueTextClassName?: string;
}) {
  const buttonSize = compact ? 32 : 40;
  const iconSize = compact ? 14 : 18;
  const reduced = useMotionReduced();
  const previousValue = useRef(value);
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);
  useEffect(() => {
    cancelAnimation(scale);
    cancelAnimation(opacity);
    if (previousValue.current !== value) {
      previousValue.current = value;
      if (reduced) {
        scale.set(1);
        opacity.set(1);
      } else {
        scale.set(withSequence(
          withTiming(motion.quantityTickScale, { duration: motion.press, easing: motion.ease, reduceMotion: ReduceMotion.System }),
          withTiming(1, { duration: motion.press, easing: motion.ease, reduceMotion: ReduceMotion.System }),
        ));
        opacity.set(withSequence(
          withTiming(motion.quantityTickOpacity, { duration: motion.press, easing: motion.ease, reduceMotion: ReduceMotion.System }),
          withTiming(1, { duration: motion.press, easing: motion.ease, reduceMotion: ReduceMotion.System }),
        ));
      }
    } else if (reduced) {
      scale.set(1);
      opacity.set(1);
    }
    return () => { cancelAnimation(scale); cancelAnimation(opacity); };
  }, [opacity, reduced, scale, value]);
  const valueStyle = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ scale: scale.value }] }));
  return <View className="flex-row items-center" style={{ gap: 4 }}>
    <ButtonSurface variant="primary" accessibilityLabel={decreaseLabel} disabled={decreaseDisabled} onPress={onDecrease}
      hitSlop={compact ? 8 : 4} style={{ width: buttonSize, height: buttonSize, minWidth: buttonSize, minHeight: buttonSize, padding: 0, aspectRatio: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center' }}>
      {({ color }) => <PosIcon name="minus" size={iconSize} color={color} active />}
    </ButtonSurface>
    <Animated.Text accessibilityLabel={valueLabel} numberOfLines={1} className={`min-w-7 text-center ${valueTextClassName}`}
      style={[{ minWidth: 28, flexShrink: 0 }, valueStyle]}>{value}</Animated.Text>
    <ButtonSurface variant="primary" accessibilityLabel={increaseLabel} disabled={increaseDisabled} onPress={onIncrease}
      hitSlop={compact ? 8 : 4} style={{ width: buttonSize, height: buttonSize, minWidth: buttonSize, minHeight: buttonSize, padding: 0, aspectRatio: 1, borderRadius: 999, alignItems: 'center', justifyContent: 'center' }}>
      {({ color }) => <PosIcon name="plus" size={iconSize} color={color} active />}
    </ButtonSurface>
  </View>;
}
