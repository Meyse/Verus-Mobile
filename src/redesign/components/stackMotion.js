// Screen-to-screen motion of the redesigned stacks over the shared gradient (onboarding, backup).
// Cards are transparent over the shared background, so screens cross-fade with a short slide
// instead of sliding over each other. The fade is on the screen content (FadeView in Layout.js),
// not on the card: a faded card stops Liquid Glass on it.
// The card moves on the glow box spring (critically damped, W_BOX rad/s), so the content and the
// glow travel over the same time with the same curve. The stack animates in screen points.
// Android: the new screen grows from 90 % instead of the short slide (the page motion of Android 17,
// see androidPageOptions below). iOS: unchanged.
import {useEffect, useState} from 'react';
import {AccessibilityInfo, Animated, Easing, Platform} from 'react-native';
import {W_BOX} from './gradientMorph';

const IS_ANDROID = Platform.OS === 'android';
// Android 17: a new page fades in and grows from about 90 % (DESIGN.md, Platform: Android).
export const PAGE_SCALE_FROM = 0.9;

// Reduce Motion (accessibility rule 11): the slide (iOS) and the growth (Android) stop and only the
// content fade stays. The interpolator runs outside React, so it reads the system setting kept here.
let reduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled?.()
  .then(on => {
    reduceMotion = on;
  })
  .catch(() => {});
AccessibilityInfo.addEventListener?.('reduceMotionChanged', on => {
  reduceMotion = on;
});

export const CARD_SPRING = {
  animation: 'spring',
  config: {
    stiffness: W_BOX * W_BOX,
    damping: 2 * W_BOX,
    mass: 1,
    overshootClamping: true,
    restDisplacementThreshold: 8,
    restSpeedThreshold: 40,
  },
};

export const fadeSlide = ({current, next, layouts}) => reduceMotion ? {cardStyle: {}} : ({
  cardStyle: {
    transform: [
      IS_ANDROID && !next
        ? {scale: current.progress.interpolate({inputRange: [0, 1], outputRange: [PAGE_SCALE_FROM, 1], extrapolate: 'clamp'})}
        : {
            translateX: next
              ? next.progress.interpolate({inputRange: [0, 1], outputRange: [0, -layouts.screen.width * 0.08]})
              : current.progress.interpolate({inputRange: [0, 1], outputRange: [layouts.screen.width * 0.08, 0]}),
          },
    ],
  },
});

export const glassStackOptions = {
  headerShown: false,
  cardStyle: {backgroundColor: 'transparent'},
  cardStyleInterpolator: fadeSlide,
  transitionSpec: {open: CARD_SPRING, close: CARD_SPRING},
  gestureEnabled: true,
};

// Reduce Motion: no slide and no growth, only the content fade. React Navigation keeps the style of a
// card that is already open until its interpolator changes, so a stack takes these options (a new
// interpolator) when the setting changes while the app runs (useGlassStackOptions).
export const fadeStill = () => ({cardStyle: {}});
export const glassStackOptionsStill = {...glassStackOptions, cardStyleInterpolator: fadeStill};

// The system Reduce Motion (iOS) / Remove animations (Android) setting, also when it changes while
// the app runs.
export function useReduceMotion() {
  const [on, setOn] = useState(reduceMotion);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then(v => alive && setOn(v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', setOn);
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);
  return on;
}

// Screen options of the onboarding and backup stacks.
export function useGlassStackOptions() {
  return useReduceMotion() ? glassStackOptionsStill : glassStackOptions;
}

// Android: the page motion of the new Home stack (DESIGN.md, Platform: Android, Full-screen page),
// as Android 17 Settings (measured 2026-12-14): the new page fades in while it grows from 90 % to
// 100 % in about 220 ms; the page under it fades out and moves a little to the left. Back is the
// reverse: the page fades out and shrinks to 90 %, the page under it comes back. The back circle
// belongs to its page and moves with it, as on Android 17. No slide from the right.
// Under a transparent card (Backup) the stack gives no `next`, so the page under it stays.
const PAGE_EASING = Easing.bezier(0.2, 0, 0, 1);
export const PAGE_OPEN = {animation: 'timing', config: {duration: 220, easing: PAGE_EASING}};
export const PAGE_CLOSE = {animation: 'timing', config: {duration: 200, easing: PAGE_EASING}};
// The system "Remove animations" setting: the page changes at once.
const PAGE_AT_ONCE = {animation: 'timing', config: {duration: 0}};

export const forFadeScaleAndroid = ({current, next, layouts}) => {
  const shown = current.progress.interpolate({inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp'});
  const scale = current.progress.interpolate({inputRange: [0, 1], outputRange: [PAGE_SCALE_FROM, 1], extrapolate: 'clamp'});
  if (!next) return {cardStyle: {opacity: shown, transform: [{scale}]}};
  const covered = next.progress.interpolate({inputRange: [0, 1], outputRange: [1, 0], extrapolate: 'clamp'});
  const shift = next.progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -layouts.screen.width * 0.08],
    extrapolate: 'clamp',
  });
  return {cardStyle: {opacity: Animated.multiply(shown, covered), transform: [{translateX: shift}, {scale}]}};
};

// Screen options for an Android stack of full-screen pages. reduceMotion: the system asks for no
// animations (Reanimated useReducedMotion, as the tab bar and the onboarding glow).
export const androidPageOptions = reduceMotion => ({
  cardStyleInterpolator: forFadeScaleAndroid,
  transitionSpec: reduceMotion ? {open: PAGE_AT_ONCE, close: PAGE_AT_ONCE} : {open: PAGE_OPEN, close: PAGE_CLOSE},
});
