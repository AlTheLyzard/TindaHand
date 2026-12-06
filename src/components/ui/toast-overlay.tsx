import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { cancelAnimation, LinearTransition, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { motion } from '@/constants/motion';
import { useMotionReduced } from '@/state/motion';
import { finishToastExit, startToastExit, type ToastOverlayEntry } from './toast-overlay-state';

type ToastOverlayContextValue = {
  registerToast: (id: string, content: ReactNode) => void;
  unregisterToast: (id: string) => void;
};

const ToastOverlayContext = createContext<ToastOverlayContextValue | null>(null);

export function ToastOverlayProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const reduced = useMotionReduced();
  const [toasts, setToasts] = useState<ReadonlyMap<string, ToastOverlayEntry<ReactNode>>>(() => new Map());
  const exitTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const clearExitTimer = useCallback((id: string) => {
    const timer = exitTimers.current.get(id);
    if (timer) clearTimeout(timer);
    exitTimers.current.delete(id);
  }, []);
  const finishExit = useCallback((id: string) => {
    clearExitTimer(id);
    setToasts(current => finishToastExit(current, id));
  }, [clearExitTimer]);
  const registerToast = useCallback((id: string, content: ReactNode) => {
    clearExitTimer(id);
    setToasts(current => new Map(current).set(id, { content, exiting: false }));
  }, [clearExitTimer]);
  const unregisterToast = useCallback((id: string) => {
    clearExitTimer(id);
    if (reduced) {
      setToasts(current => finishToastExit(startToastExit(current, id), id));
      return;
    }
    setToasts(current => startToastExit(current, id));
    exitTimers.current.set(id, setTimeout(() => finishExit(id), motion.state));
  }, [clearExitTimer, finishExit, reduced]);
  useEffect(() => {
    if (!reduced) return;
    for (const [id, toast] of toasts) {
      if (!toast.exiting) continue;
      clearExitTimer(id);
      exitTimers.current.set(id, setTimeout(() => finishExit(id), 0));
    }
  }, [clearExitTimer, finishExit, reduced, toasts]);
  useEffect(() => () => {
    for (const timer of exitTimers.current.values()) clearTimeout(timer);
    exitTimers.current.clear();
  }, []);
  const context = useMemo(() => ({ registerToast, unregisterToast }), [registerToast, unregisterToast]);

  return <ToastOverlayContext.Provider value={context}>
    <View style={{ flex: 1 }}>
      {children}
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1000 }}>
        {toasts.size > 0 && <View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + 56, left: 20, right: 20, alignItems: 'center' }}>
          <View pointerEvents="box-none" style={{ width: '100%', maxWidth: 460, gap: 8 }}>
            {Array.from(toasts, ([id, toast]) => <ToastOverlayItem key={id} exiting={toast.exiting}>{toast.content}</ToastOverlayItem>)}
          </View>
        </View>}
      </View>
    </View>
  </ToastOverlayContext.Provider>;
}

export function ToastOverlayItem({ exiting, children }: { exiting: boolean; children: ReactNode }) {
  const reduced = useMotionReduced();
  const progress = useSharedValue(reduced ? (exiting ? 0 : 1) : 0);
  useLayoutEffect(() => {
    cancelAnimation(progress);
    if (reduced) {
      progress.set(exiting ? 0 : 1);
      return;
    }
    progress.set(withTiming(exiting ? 0 : 1, {
      duration: motion.state,
      easing: motion.ease,
      reduceMotion: ReduceMotion.Never,
    }));
  }, [exiting, progress, reduced]);
  const animated = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: -(1 - progress.value) * motion.toastSlideOffset }],
  }));
  const layout = reduced ? undefined : LinearTransition.duration(motion.state).easing(motion.ease).reduceMotion(ReduceMotion.Never);
  return <Animated.View pointerEvents={exiting ? 'none' : 'box-none'} accessibilityElementsHidden={exiting}
    importantForAccessibility={exiting ? 'no-hide-descendants' : 'auto'} aria-hidden={exiting}
    layout={layout} style={[{ zIndex: 1001 }, animated]}>
    {children}
  </Animated.View>;
}

export function useToastOverlay() {
  const context = useContext(ToastOverlayContext);
  if (!context) throw new Error('ToastOverlayProvider is missing from the app root.');
  return context;
}
