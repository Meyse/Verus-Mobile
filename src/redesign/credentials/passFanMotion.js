// The entry motion of the pass-card fan (credentials/PassFan.js) on the onboarding intro. All motion
// values are in PASS_FAN_MOTION, so a new motion for the line-art cards is one change here.
// Now: "Fan out" (intro-motion.html, variation 3): the three cards start as one stack on the
// HumanPass, the stack fades in, the HumanPass grows to size, and the left and right cards open into
// the fan. It plays once when the screen opens; nothing else moves. Reduce Motion (iOS) / Remove
// animations (Android): the end state, with no motion; also when the setting turns on while the
// motion plays or later (the live setting, useReduceMotion).
import {useEffect, useRef} from 'react';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {useReduceMotion} from '../components/stackMotion';
import {FAN_BOX, FAN_CARDS} from './PassFan';

export const PASS_FAN_MOTION = Object.freeze({
  name: 'Fan out',
  // Reanimated withSpring.
  spring: {damping: 15, stiffness: 190, mass: 1},
  // Start of each card (ms).
  delay: {humanPass: 0, left: 80, right: 120},
  // The stack fades in at the start (withTiming).
  fade: {duration: 160, easing: [0.2, 0, 0, 1]},
  // Start pose. The back cards start on the HumanPass, not turned (a stack). The HumanPass starts a
  // little smaller (design: 0.9 to 0.94 of its fan size).
  from: {humanPassScale: 0.96, backOnHumanPass: true, backRotate: 0},
});

// Card centre in design units.
const centre = kind => ({x: FAN_CARDS[kind].x + 59.2, y: FAN_CARDS[kind].y + 37});

// width: the graphic width (px), as passed to PassFan. Returns the PassFan props {CardView,
// cardStyle}.
export function usePassFanMotion({width}) {
  const reduce = useReduceMotion();
  const k = width / FAN_BOX.width;
  const m = PASS_FAN_MOTION;
  const start = reduce ? 1 : 0;
  const fade = useSharedValue(start);
  const pass = useSharedValue(start);
  const left = useSharedValue(start);
  const right = useSharedValue(start);
  // The motion plays at most once (not again when Reduce Motion turns off).
  const played = useRef(false);

  useEffect(() => {
    if (reduce) {
      // At once to the end state, also in the middle of the motion.
      [fade, pass, left, right].forEach(v => {
        cancelAnimation(v);
        v.value = 1;
      });
      played.current = true;
      return;
    }
    if (played.current) return;
    played.current = true;
    const easing = Easing.bezier(...m.fade.easing);
    fade.value = withTiming(1, {duration: m.fade.duration, easing});
    pass.value = withDelay(m.delay.humanPass, withSpring(1, m.spring));
    left.value = withDelay(m.delay.left, withSpring(1, m.spring));
    right.value = withDelay(m.delay.right, withSpring(1, m.spring));
    // When the screen opens, and when the setting changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduce]);

  // Plain numbers for the UI thread: the offset from each back card to the HumanPass (px), the
  // start and end turn.
  const hp = centre('humanPass');
  const pose = kind => {
    const c = centre(kind);
    const onPass = m.from.backOnHumanPass;
    return {dx: onPass ? (hp.x - c.x) * k : 0, dy: onPass ? (hp.y - c.y) * k : 0, r0: m.from.backRotate, r1: FAN_CARDS[kind].rotate};
  };
  const l = pose('left');
  const r = pose('right');
  const s0 = m.from.humanPassScale;
  const leftStyle = useAnimatedStyle(() => ({
    opacity: fade.value,
    transform: [{translateX: l.dx * (1 - left.value)}, {translateY: l.dy * (1 - left.value)}, {rotate: `${l.r0 + (l.r1 - l.r0) * left.value}deg`}],
  }));
  const rightStyle = useAnimatedStyle(() => ({
    opacity: fade.value,
    transform: [{translateX: r.dx * (1 - right.value)}, {translateY: r.dy * (1 - right.value)}, {rotate: `${r.r0 + (r.r1 - r.r0) * right.value}deg`}],
  }));
  const passStyle = useAnimatedStyle(() => ({
    opacity: fade.value,
    transform: [{scale: s0 + (1 - s0) * pass.value}],
  }));

  const styles = {left: leftStyle, right: rightStyle, humanPass: passStyle};
  return {CardView: Animated.View, cardStyle: kind => styles[kind]};
}
