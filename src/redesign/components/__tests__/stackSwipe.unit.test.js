// The fixed iOS back button passes a drag to the swipe of the screen's card (cardSwipe in
// Layout.js). It uses parts of @react-navigation/stack that are not its public API: the card's
// PanGestureHandler (GestureHandlerRefContext) with its `enabled`, `activeOffsetX`,
// `onHandlerStateChange` and its native-driver Animated.event on `translationX` (with the JS driver,
// Animated.event is a plain function and cardSwipe finds no value: the drag does nothing).
// The first test drives the real stack: cardSwipe must find the swipe of the pushed card and a drag
// through it must pop the screen. The jest environment forces the native driver (React Native
// feature flags), so that test cannot see the stack's own driver setting: the second test reads it
// in the source. When a test fails after an update of the stack, check the drag from the button on
// the simulator. What only a device shows: the native animations (the jest mock ends none, so the
// test puts the card at rest by hand, as the end of its opening does on a device), that the end of
// a native animation gives the JS value its final value (cardSwipe reads it to tell a card at
// rest), and that the button's pan cancels the press when it starts.
/* eslint-disable global-require */
const fs = require('fs');
const path = require('path');

const src = file => fs.readFileSync(path.join(__dirname, '../../../../node_modules/@react-navigation/stack/src', file), 'utf8');

describe('the card swipe of @react-navigation/stack, as the fixed back button uses it', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('cardSwipe finds the swipe of a pushed card, and a drag through it pops the screen', () => {
    jest.resetModules();
    require('react-native').Platform.OS = 'ios';
    jest.doMock('react-native-reanimated', () => ({__esModule: true, default: {View: require('react-native').View}, useAnimatedKeyboard: () => ({height: {value: 0}}), useAnimatedStyle: () => ({})}));
    jest.doMock('../GlassSurface', () => ({__esModule: true, GLASS_SUPPORTED: true, default: () => null}));
    jest.doMock('../Icon', () => ({__esModule: true, default: () => null}));
    const React = require('react');
    const {View} = require('react-native');
    const {act, create} = require('react-test-renderer');
    const {NavigationContainer} = require('@react-navigation/native');
    const {createStackNavigator} = require('@react-navigation/stack');
    const {State} = require('react-native-gesture-handler');
    const {cardSwipe} = require('../Layout');
    const Stack = createStackNavigator();
    const nav = React.createRef();
    const Blank = () => <View />;
    let tree;
    act(() => {
      tree = create(
        <NavigationContainer ref={nav}>
          <Stack.Navigator>
            <Stack.Screen name="security" component={Blank} />
            <Stack.Screen name="password" component={Blank} />
          </Stack.Navigator>
        </NavigationContainer>,
      );
    });
    act(() => nav.current.navigate('password'));
    act(() => jest.runAllTimers());
    // The cards' PanGestureHandlers, as their refs (GestureHandlerRefContext) hold their props.
    const cards = () =>
      tree.root
        .findAll(n => typeof n.type !== 'string' && n.props.onHandlerStateChange && 'onGestureEvent' in n.props, {deep: false})
        .map(n => ({current: {props: n.props}}));
    expect(cards()).toHaveLength(2);
    // Still sliding in (the jest mock ends no native animation): no drag.
    expect(cards().map(cardSwipe)).toEqual([null, null]);
    const value = cards()[1].current.props.onGestureEvent._argMapping[0].nativeEvent.translationX;
    act(() => value.setValue(0));
    // The first screen has no swipe; the pushed one has, at rest.
    const [first, pushed] = cards().map(cardSwipe);
    expect(first).toBeNull();
    expect(pushed).not.toBeNull();
    // A short drag springs back, a long one pops, as an edge swipe.
    act(() => pushed.onState({nativeEvent: {state: State.ACTIVE, translationX: 6, translationY: 0}}));
    act(() => pushed.value.setValue(40));
    act(() => pushed.onState({nativeEvent: {state: State.END, translationX: 40, translationY: 0, velocityX: 0, velocityY: 0}}));
    act(() => jest.runAllTimers());
    expect(nav.current.getCurrentRoute().name).toBe('password');
    act(() => pushed.onState({nativeEvent: {state: State.ACTIVE, translationX: 6, translationY: 0}}));
    act(() => pushed.value.setValue(250));
    act(() => pushed.onState({nativeEvent: {state: State.END, translationX: 300, translationY: 0, velocityX: 1000, velocityY: 0}}));
    act(() => jest.runAllTimers());
    expect(nav.current.getCurrentRoute().name).toBe('security');
  });

  it('gives the card swipe the native driver on iOS', () => {
    const card = src('views/Stack/Card.tsx');
    expect(card).toMatch(/const useNativeDriver = Platform\.OS !== 'web';/);
    expect(card).toMatch(/: \{ translationX: gesture \},\s*\},\s*\],\s*\{ useNativeDriver \}/);
  });

  it('is a PanGestureHandler whose ref the screen gets', () => {
    expect(src('views/GestureHandlerNative.tsx')).toMatch(/<GestureHandlerRefContext\.Provider value=\{gestureRef\}>\s*<PanGestureHandlerNative \{\.\.\.props\} ref=\{gestureRef\} \/>/);
  });

  it('starts a left-to-right swipe at 5 points to the right and fails at 20 points up or down', () => {
    // The fixed button's pan uses the same activation (useButtonSwipe in Layout.js).
    const criteria = src('utils/gestureActivationCriteria.tsx');
    expect(criteria).toMatch(/const failOffsetY: \[number, number\] = \[-20, 20\];/);
    expect(criteria).toMatch(/activeOffsetX: 5,\s*failOffsetY,/);
  });
});
