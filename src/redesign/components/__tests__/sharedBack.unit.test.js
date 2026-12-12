// iOS: one fixed back button above a stack (SharedBack, DESIGN.md "Platform: iOS"). The screen in
// focus gives it its icon and action; a SharedBack inside another one draws no button of its own.
// The motion (glass materializes, icon fades) is checked on the simulator, frame by frame.
/* eslint-disable global-require */
function load() {
  jest.resetModules();
  require('react-native').Platform.OS = 'ios';
  jest.doMock('../GlassSurface', () => {
    const {View} = require('react-native');
    return {__esModule: true, GLASS_SUPPORTED: true, default: ({children, on}) => <View testID={on ? 'glass-on' : 'glass-off'}>{children}</View>};
  });
  jest.doMock('@react-navigation/stack', () => ({CardAnimationContext: require('react').createContext(undefined)}));
  jest.doMock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 62, bottom: 34, left: 0, right: 0})}));
  jest.doMock('react-native-reanimated', () => ({__esModule: true, default: {View: require('react-native').View}, useAnimatedKeyboard: () => ({height: {value: 0}}), useAnimatedStyle: () => ({})}));
  jest.doMock('../Icon', () => ({__esModule: true, default: () => null}));
  const React = require('react');
  const {act, create} = require('react-test-renderer');
  const Layout = require('../Layout');
  return {React, act, create, ...Layout};
}

const glassOn = tree => tree.root.findAll(n => typeof n.type === 'string' && n.props.testID === 'glass-on');

const backButtons = tree =>
  tree.root.findAll(n => typeof n.type !== 'string' && n.props.accessibilityRole === 'button' && n.props.accessibilityLabel);

describe('SharedBack', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('a nested SharedBack gives its screen to the outer button once it is visible', () => {
    const {act, create, SharedBack, BackButton} = load();
    const onBack = jest.fn();
    let tree;
    const render = visible => (
      <SharedBack>
        <SharedBack visible={visible}>
          <BackButton onPress={onBack} label="Back" />
        </SharedBack>
      </SharedBack>
    );
    act(() => {
      tree = create(render(false));
    });
    act(() => jest.runAllTimers());
    expect(glassOn(tree)).toHaveLength(0);
    act(() => tree.update(render(true)));
    act(() => jest.runAllTimers());
    expect(glassOn(tree)).toHaveLength(1);
    const pressables = backButtons(tree).filter(n => n.props.onPress && !n.props.disabled);
    expect(pressables).toHaveLength(1);
    act(() => pressables[0].props.onPress());
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('a second press during the transition does nothing', () => {
    const {act, create, SharedBack, BackButton, PRESS_LOCK_MS} = load();
    const onBack = jest.fn();
    let tree;
    act(() => {
      tree = create(
        <SharedBack>
          <BackButton onPress={onBack} label="Back" />
        </SharedBack>,
      );
    });
    const button = () => backButtons(tree).find(n => n.props.onPress && !n.props.disabled);
    act(() => button().props.onPress());
    act(() => button().props.onPress());
    expect(onBack).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(PRESS_LOCK_MS));
    act(() => button().props.onPress());
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});
