const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');
const vm = require('node:vm');

const toastStateSource = fs.readFileSync('src/components/ui/toast-overlay-state.ts', 'utf8');
const toastState = { exports: {} };
vm.runInNewContext(ts.transpileModule(toastStateSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, toastState);

function toastHarness(initialReduced = false) {
  const slots = [];
  const effects = [];
  const animations = [];
  let cursor = 0;
  let reduced = initialReduced;
  let node;
  const equal = (a, b) => a && b.every((value, index) => Object.is(value, a[index]));
  const slot = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial();
    return slots[index];
  };
  const builder = { duration() { return this; }, easing() { return this; }, reduceMotion() { return this; } };
  const context = {
    exports: {},
    require(name) {
      if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (name === 'react') return {
        createContext: () => ({ Provider: 'Provider' }),
        useCallback: callback => callback,
        useContext: () => null,
        useEffect() {},
        useLayoutEffect(callback, deps) {
          const state = slot(() => ({}));
          if (!equal(state.deps, deps)) {
            state.deps = deps;
            effects.push(() => { state.cleanup?.(); state.cleanup = callback(); });
          }
        },
        useMemo: callback => callback(),
        useRef: initial => slot(() => ({ current: initial })),
        useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
      };
      if (name === 'react-native') return { View: 'View' };
      if (name === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) };
      if (name === 'react-native-reanimated') return {
        default: { View: 'Animated.View' },
        cancelAnimation: value => { value.pending = null; },
        LinearTransition: { duration: () => builder },
        ReduceMotion: { Never: 'never' },
        useAnimatedStyle: callback => ({ read: callback }),
        useSharedValue: initial => slot(() => ({ value: initial, pending: null, set(next) {
          if (typeof next === 'number') { this.value = next; this.pending = null; }
          else { this.pending = next; animations.push(next); }
        } })),
        withTiming: (target, config) => ({ target, config }),
      };
      if (name === '@/constants/motion') return { motion: { state: 210, ease: 'ease', toastSlideOffset: 12 } };
      if (name === '@/state/motion') return { useMotionReduced: () => reduced };
      if (name === './toast-overlay-state') return toastState.exports;
      throw Error(name);
    },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/components/ui/toast-overlay.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, context);
  return {
    animations,
    progress: () => slots[0],
    render(exiting, children = 'toast') {
      cursor = 0;
      node = context.exports.ToastOverlayItem({ exiting, children });
      while (effects.length) effects.shift()();
      return node;
    },
    setReduced(value) { reduced = value; },
    style() { return node.props.style[1].read(); },
  };
}

test('unregister marks a toast as exiting and keeps it until exit completion', () => {
  const active = new Map([['notice', { content: 'Saved', exiting: false }]]);
  const exiting = toastState.exports.startToastExit(active, 'notice');
  assert.equal(exiting.has('notice'), true);
  assert.deepEqual({ ...exiting.get('notice') }, { content: 'Saved', exiting: true });
  assert.equal(toastState.exports.startToastExit(exiting, 'notice'), exiting, 'duplicate unregister is idempotent');
  assert.equal(toastState.exports.finishToastExit(exiting, 'notice').has('notice'), false);

  const source = fs.readFileSync('src/components/ui/toast-overlay.tsx', 'utf8');
  assert.match(source, /setToasts\(current => startToastExit\(current, id\)\)/);
  assert.match(source, /setTimeout\(\(\) => finishExit\(id\), motion\.state\)/);
});

test('toast exit animates the mounted wrapper from visible to faded and slid upward', () => {
  const h = toastHarness();
  const entering = h.render(false, 'notice');
  assert.equal(h.animations[0].target, 1);
  h.progress().value = 1;

  const exiting = h.render(true, 'notice');
  assert.equal(exiting.props.children, 'notice', 'the child remains mounted for the exit');
  assert.equal(exiting.props.pointerEvents, 'none');
  const animation = h.animations.at(-1);
  assert.equal(animation.target, 0);
  assert.equal(animation.config.duration, 210);
  assert.equal(animation.config.easing, 'ease');

  h.progress().value = 0.5;
  assert.deepEqual(JSON.parse(JSON.stringify(h.style())), {
    opacity: 0.5,
    transform: [{ translateY: -6 }],
  });
});

test('reduced motion makes toast entry and exit immediate', () => {
  const h = toastHarness(true);
  h.render(false);
  assert.equal(h.animations.length, 0);
  assert.equal(h.style().opacity, 1);
  h.render(true);
  assert.equal(h.animations.length, 0);
  assert.equal(h.progress().value, 0);
});
