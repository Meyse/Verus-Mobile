// Android 16+: the back gesture preview of a JS stack (predictiveBack.js) wired to the native
// callback (ValuPredictiveBack.kt), the stack's navigation state and page changes, the sheets, the
// keyboard and the app state. Elsewhere (iOS, Android 15 and older) nothing here runs.
import {useEffect, useLayoutEffect, useMemo} from 'react';
import {AppState, DeviceEventEmitter, Keyboard, NativeModules, Platform} from 'react-native';
import {useIsFocused} from '@react-navigation/native';
import {BACK_EVENT, PreviewController, createPreviewValues, interpolationIndex} from './predictiveBack';
import {useSheetsOpen} from './systemSheet';

const Native = Platform.OS === 'android' ? NativeModules.ValuPredictiveBack : null;
// Android 16 (API 36) and later: the system reports back progress to the app's back callback
// (target SDK 36). Android 14 and 15 would need android:enableOnBackInvokedCallback, under which
// React Native 0.88 registers no back callback there (DESIGN.md, Back gesture): no preview.
export const PREVIEW_SUPPORTED = Platform.OS === 'android' && Platform.Version >= 36 && typeof Native?.setActive === 'function';

// The preview values of the new Home stack (HomeShell.js, MainStack); null where unsupported.
export const HOME_PREVIEW = PREVIEW_SUPPORTED ? createPreviewValues() : null;

// One controller per mounted stack. screenListeners go to the stack navigator.
export function usePreviewController(values, reduceMotion) {
  const controller = useMemo(
    () => (values ? new PreviewController({animator: values, supported: true, setActive: active => Native.setActive(active)}) : null),
    [values],
  );
  useEffect(() => {
    controller?.update({reduceMotion: reduceMotion === true});
  }, [controller, reduceMotion]);
  useEffect(() => {
    if (!controller) return undefined;
    controller.update({keyboard: Keyboard.isVisible?.() === true, appActive: AppState.currentState === 'active'});
    const subs = [
      DeviceEventEmitter.addListener(BACK_EVENT, event => controller.onNative(event)),
      Keyboard.addListener('keyboardDidShow', () => controller.update({keyboard: true})),
      Keyboard.addListener('keyboardDidHide', () => controller.update({keyboard: false})),
      AppState.addEventListener('change', state => controller.update({appActive: state === 'active'})),
    ];
    return () => {
      subs.forEach(sub => sub.remove());
      controller.dispose();
    };
  }, [controller]);
  const screenListeners = useMemo(
    () =>
      controller
        ? {
            transitionStart: e => controller.onTransition(e.target, true, e.data?.closing === true),
            transitionEnd: e => controller.onTransition(e.target, false, e.data?.closing === true),
          }
        : undefined,
    [controller],
  );
  return {controller, screenListeners};
}

// Rendered in the stack's `layout`: focus of the stack's screen, its sheets and navigation state.
export function PreviewStackState({controller, state, descriptors}) {
  const focused = useIsFocused();
  const sheetOpen = useSheetsOpen();
  useLayoutEffect(() => {
    controller.update({focused, sheetOpen});
  }, [controller, focused, sheetOpen]);
  useLayoutEffect(() => {
    const {routes, index} = state;
    const top = routes[index];
    if (!top) return;
    const interpolators = routes.map(r => descriptors[r.key]?.options?.cardStyleInterpolator);
    controller.setRoutes(
      routes.map(r => r.key),
      {key: top.key, name: top.name, index, slot: interpolationIndex(interpolators, index)},
    );
  }, [controller, state, descriptors]);
  return null;
}
