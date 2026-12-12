// The fixed iOS back button passes a drag to the swipe of the screen's card (cardSwipe in
// Layout.js). It uses parts of @react-navigation/stack that are not its public API: the card's
// PanGestureHandler (GestureHandlerRefContext) with its `enabled`, `activeOffsetX`,
// `onHandlerStateChange` and its native-driver Animated.event on `translationX`. This test fails when
// an update of the stack changes them; then check the drag from the button on the simulator.
const fs = require('fs');
const path = require('path');

const src = file => fs.readFileSync(path.join(__dirname, '../../../../node_modules/@react-navigation/stack/src', file), 'utf8');

describe('the card swipe of @react-navigation/stack, as the fixed back button uses it', () => {
  it('is a PanGestureHandler whose ref the screen gets', () => {
    expect(src('views/GestureHandlerNative.tsx')).toMatch(/<GestureHandlerRefContext\.Provider value=\{gestureRef\}>\s*<PanGestureHandlerNative \{\.\.\.props\} ref=\{gestureRef\} \/>/);
  });

  it('takes its on state, its callback and its gesture value as props', () => {
    const card = src('views/Stack/Card.tsx');
    expect(card).toMatch(/enabled=\{layout\.width !== 0 && gestureEnabled\}\s*onGestureEvent=\{onGestureEvent\}\s*onHandlerStateChange=\{onGestureStateChange\}/);
    expect(card).toMatch(/: \{ translationX: gesture \}/);
    expect(card).toMatch(/\{ useNativeDriver \}/);
    expect(card).toMatch(/case GestureState\.END: \{[\s\S]*translation = nativeEvent\.translationX;\s*velocity = nativeEvent\.velocityX;/);
  });

  it('starts a left-to-right swipe at 5 points (activeOffsetX)', () => {
    expect(src('utils/gestureActivationCriteria.tsx')).toMatch(/activeOffsetX: 5,\s*failOffsetY,/);
  });
});
