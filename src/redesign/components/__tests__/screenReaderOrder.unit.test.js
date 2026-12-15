// TalkBack round, 2026-12-14 (accessibility rule 8). Android sorts the children of each view by place
// (top, then left; on a tie the larger first), not by tree order. The screens draw the top bar after
// their full-screen content, so TopBar wraps the bar in a frame that starts left of the screen edge:
// it sorts before the content, and Back is the first stop. Only a device shows the order; this test
// keeps the shape that gives it.
/* eslint-disable global-require */
function load(os) {
  jest.resetModules();
  require('react-native').Platform.OS = os;
  jest.doMock('@react-navigation/stack', () => ({
    CardAnimationContext: require('react').createContext(undefined),
    GestureHandlerRefContext: require('react').createContext(null),
  }));
  jest.doMock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 24, bottom: 0, left: 0, right: 0})}));
  jest.doMock('react-native-reanimated', () => ({__esModule: true, default: {View: require('react-native').View}, useAnimatedKeyboard: () => ({height: {value: 0}}), useAnimatedStyle: () => ({})}));
  jest.doMock('../GlassSurface', () => {
    const {View} = require('react-native');
    return {__esModule: true, GLASS_SUPPORTED: false, default: ({children}) => <View>{children}</View>};
  });
  jest.doMock('../Icon', () => ({__esModule: true, default: () => null}));
  return {React: require('react'), RN: require('react-native'), create: require('react-test-renderer').create, act: require('react-test-renderer').act, ...require('../Layout')};
}

it.each(['android', 'ios'])('%s: the top bar frame starts left of the screen edge, at the top, and holds Back', os => {
  const {React, RN, create, act, TopBar, HeaderButton} = load(os);
  let tree;
  act(() => {
    tree = create(<TopBar onBack={() => {}} right={<HeaderButton label="Reorder" onPress={() => {}} testID="reorder" />} />);
  });
  const frame = tree.root.find(n => typeof n.type === 'string' && n.props.testID === 'top-bar-frame');
  const style = RN.StyleSheet.flatten(frame.props.style);
  expect(style.position).toBe('absolute');
  expect(style.top).toBe(0);
  expect(style.left).toBeLessThan(0);
  expect(frame.props.collapsable).toBe(false);
  expect(frame.props.pointerEvents).toBe('box-none');
  const labels = frame.findAll(n => typeof n.type === 'string' && n.props.accessibilityRole === 'button').map(n => n.props.accessibilityLabel);
  expect(labels).toEqual(['Back', 'Reorder']);
});

it('a step of the step list says its state first', () => {
  const {stepLabel} = load('android');
  expect(stepLabel('Verify it', false)).toBe('Next step: Verify it');
  expect(stepLabel('Keep it secret', true)).toBe('Step done: Keep it secret');
});
