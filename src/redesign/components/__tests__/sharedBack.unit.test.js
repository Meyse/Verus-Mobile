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
  const RN = require('react-native');
  const {act, create} = require('react-test-renderer');
  const Layout = require('../Layout');
  return {React, RN, act, create, ...Layout};
}

const glassOn = tree => tree.root.findAll(n => typeof n.type === 'string' && n.props.testID === 'glass-on');

describe('SharedBack', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // The fixed button: the one enabled Pressable. A finger is driven through the responder
  // handlers of its view, as React Native delivers them, so Pressability calls the callbacks.
  function setup() {
    const lib = load();
    const {act} = lib;
    const fixed = tree =>
      tree.root.findAll(
        n => typeof n.type !== 'string' && n.props.onPressIn && n.props.onPress && n.props.accessibilityRole === 'button' && !n.props.disabled,
        {deep: false},
      );
    const view = tree => fixed(tree)[0].findAll(n => typeof n.type === 'string' && n.props.onResponderGrant)[0];
    // The button is 44 wide at x 100 to 144, y 100 to 144.
    const at = (x, fingers = 1) => ({
      persist() {},
      currentTarget: {measure: done => done(0, 0, 44, 44, 100, 100)},
      nativeEvent: {touches: fingers ? [{pageX: x, pageY: 120}] : [], changedTouches: [{pageX: x, pageY: 120}]},
    });
    // The touch starts on the button and the button becomes the responder.
    const start = v => {
      v.props.onTouchStart?.(at(120));
      v.props.onResponderGrant(at(120));
    };
    const release = v => v.props.onResponderRelease(at(120, 0));
    const down = tree => act(() => start(view(tree)));
    const move = (tree, x) => act(() => view(tree).props.onResponderMove(at(x)));
    const up = tree => act(() => release(view(tree)));
    const tap = tree => {
      down(tree);
      up(tree);
    };
    // One navigation per screen; `nav.current` is the screen in focus in the navigation state.
    const navs = {};
    const nav = {current: null, of: key => (navs[key] ??= {isFocused: () => nav.current === key, addListener: () => () => {}})};
    return {...lib, fixed, view, start, release, down, move, up, tap, nav};
  }

  it('a nested SharedBack gives its screen to the outer button once it is visible', () => {
    const {act, create, SharedBack, BackButton, fixed, tap} = setup();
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
    expect(fixed(tree)).toHaveLength(1);
    tap(tree);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('a release after the next screen took the button runs no action', () => {
    // Onboarding Scan QR: Close is held, the scan opens Name Profile, then the finger goes up.
    const {act, create, SharedBack, BackButton, down, up, tap} = setup();
    const closeScan = jest.fn();
    const backFromName = jest.fn();
    let tree;
    act(() => {
      tree = create(
        <SharedBack>
          <BackButton key="scan" onPress={closeScan} icon="close" label="Close" />
        </SharedBack>,
      );
    });
    down(tree);
    act(() =>
      tree.update(
        <SharedBack>
          <BackButton key="name" onPress={backFromName} label="Back" />
        </SharedBack>,
      ),
    );
    act(() => jest.runAllTimers());
    up(tree);
    expect(closeScan).not.toHaveBeenCalled();
    expect(backFromName).not.toHaveBeenCalled();
    // A new tap on Name Profile goes back.
    tap(tree);
    expect(backFromName).toHaveBeenCalledTimes(1);
  });

  it('a second press during the transition does nothing', () => {
    const {act, create, SharedBack, BackButton, tap, nav, PRESS_LOCK_MS} = setup();
    const {NavigationContext} = require('@react-navigation/native');
    const onBackB = jest.fn();
    let tree;
    const screen = (key, onPress) => (
      <SharedBack>
        <NavigationContext.Provider key={key} value={nav.of(key)}>
          <BackButton onPress={onPress} label="Back" />
        </NavigationContext.Provider>
      </SharedBack>
    );
    // Back on screen A goes to screen B: B takes the button while the cards move.
    const goBack = () => {
      nav.current = 'b';
      tree.update(screen('b', onBackB));
    };
    nav.current = 'a';
    act(() => {
      tree = create(screen('a', goBack));
    });
    tap(tree);
    tap(tree);
    expect(onBackB).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(PRESS_LOCK_MS));
    tap(tree);
    expect(onBackB).toHaveBeenCalledTimes(1);
  });

  it('a finger that leaves the button and comes back runs no action of a screen that came meanwhile', () => {
    // Onboarding Scan QR: Close is held, the finger slides off, the scan opens Name Profile, the
    // finger slides back onto the button and goes up. React Native calls onPressIn again at the
    // return; the touch still belongs to the scanner, which no longer has the button.
    const {act, create, SharedBack, BackButton, down, move, up, tap} = setup();
    const closeScan = jest.fn();
    const backFromName = jest.fn();
    let tree;
    act(() => {
      tree = create(
        <SharedBack>
          <BackButton key="scan" onPress={closeScan} icon="close" label="Close" />
        </SharedBack>,
      );
    });
    down(tree);
    move(tree, 300);
    act(() =>
      tree.update(
        <SharedBack>
          <BackButton key="name" onPress={backFromName} label="Back" />
        </SharedBack>,
      ),
    );
    move(tree, 120);
    up(tree);
    expect(closeScan).not.toHaveBeenCalled();
    expect(backFromName).not.toHaveBeenCalled();
    // A new touch on Name Profile goes back.
    tap(tree);
    expect(backFromName).toHaveBeenCalledTimes(1);
  });

  it('a press that stays on its screen locks nothing (Backup words: previous page, then Verify)', () => {
    // Last words page: Back shows the page before, Next words, Continue opens Verify, then Back on
    // Verify, all within PRESS_LOCK_MS of the first tap.
    const {act, create, SharedBack, BackButton, tap, nav} = setup();
    const {NavigationContext} = require('@react-navigation/native');
    const previousPage = jest.fn();
    const backFromVerify = jest.fn();
    const screen = (key, onPress) => (
      <SharedBack>
        <NavigationContext.Provider key={key} value={nav.of(key)}>
          <BackButton onPress={onPress} label="Back" />
        </NavigationContext.Provider>
      </SharedBack>
    );
    let tree;
    nav.current = 'words';
    act(() => {
      tree = create(screen('words', previousPage));
    });
    tap(tree);
    expect(previousPage).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(100));
    nav.current = 'verify';
    act(() => tree.update(screen('verify', backFromVerify)));
    act(() => jest.advanceTimersByTime(300));
    tap(tree);
    expect(backFromVerify).toHaveBeenCalledTimes(1);
  });

  it('the lock of a press does not hold a screen that another control opened after it', () => {
    // Back on A shows B; during the move a button on B opens C; Back on C runs.
    const {act, create, SharedBack, BackButton, tap, nav} = setup();
    const {NavigationContext} = require('@react-navigation/native');
    const backFromB = jest.fn();
    const backFromC = jest.fn();
    const screen = (key, onPress) => (
      <SharedBack>
        <NavigationContext.Provider key={key} value={nav.of(key)}>
          <BackButton onPress={onPress} label="Back" />
        </NavigationContext.Provider>
      </SharedBack>
    );
    let tree;
    nav.current = 'a';
    act(() => {
      tree = create(
        screen('a', () => {
          nav.current = 'b';
        }),
      );
    });
    tap(tree);
    act(() => tree.update(screen('b', backFromB)));
    tap(tree);
    expect(backFromB).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(100));
    nav.current = 'c';
    act(() => tree.update(screen('c', backFromC)));
    tap(tree);
    expect(backFromC).toHaveBeenCalledTimes(1);
  });

  it('a second press before the screen has handled the first one does nothing', () => {
    // The JS thread is busy with the transition: both taps arrive before the screen loses focus in
    // React. The navigation state already says that the screen is gone.
    const {act, create, SharedBack, BackButton, view, start, release} = setup();
    const {NavigationContext} = require('@react-navigation/native');
    let focused = true;
    const navigation = {isFocused: () => focused, addListener: () => () => {}};
    const goBack = jest.fn(() => {
      focused = false;
    });
    let tree;
    act(() => {
      tree = create(
        <NavigationContext.Provider value={navigation}>
          <SharedBack>
            <BackButton onPress={goBack} label="Back" />
          </SharedBack>
        </NavigationContext.Provider>,
      );
    });
    // No act() between the taps: React does not run in between.
    const v = view(tree);
    start(v);
    release(v);
    start(v);
    release(v);
    expect(goBack).toHaveBeenCalledTimes(1);
  });

  it('two fast presses that stay on the screen both run (Backup words: previous page)', () => {
    const {act, create, SharedBack, BackButton, tap} = setup();
    const previousPage = jest.fn();
    let tree;
    act(() => {
      tree = create(
        <SharedBack>
          <BackButton onPress={previousPage} label="Back" />
        </SharedBack>,
      );
    });
    tap(tree);
    act(() => jest.advanceTimersByTime(100));
    tap(tree);
    expect(previousPage).toHaveBeenCalledTimes(2);
  });

  it('VoiceOver and UI tests find Back in the screen, not the fixed button', () => {
    const {RN, act, create, SharedBack, BackButton} = setup();
    const onBack = jest.fn();
    let tree;
    act(() => {
      tree = create(
        <SharedBack>
          <RN.Text>Before</RN.Text>
          <BackButton onPress={onBack} label="Back" testID="screen-back" />
          <RN.Text>Content</RN.Text>
        </SharedBack>,
      );
    });
    // Hidden: the view or a parent has accessibilityElementsHidden.
    const hidden = n => !!n && (n.props.accessibilityElementsHidden === true || hidden(n.parent));
    const place = tree.root.findAll(
      n => typeof n.type === 'string' && n.props.accessibilityLabel === 'Back' && n.props.accessible && !hidden(n),
    );
    expect(place).toHaveLength(1);
    expect(place[0].props.testID).toBe('screen-back');
    // In the screen's order: after "Before", before "Content".
    const order = tree.root
      .findAll(n => typeof n.type === 'string' && !hidden(n) && (n.props.accessible || typeof n.props.children === 'string'))
      .map(n => n.props.accessibilityLabel ?? n.props.children);
    expect(order.filter(x => ['Before', 'Back', 'Content'].includes(x))).toEqual(['Before', 'Back', 'Content']);
    const glass = tree.root.findAll(n => typeof n.type === 'string' && n.props.testID === 'glass-on');
    expect(glass).toHaveLength(1);
    expect(hidden(glass[0])).toBe(true);
    act(() => place[0].props.onAccessibilityTap());
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('with Liquid Glass, the button starts no opacity animation for the plain circle', () => {
    const {RN, act, create, SharedBack, BackButton} = setup();
    const timing = jest.spyOn(RN.Animated, 'timing');
    let tree;
    const render = withBack => <SharedBack>{withBack ? <BackButton onPress={() => {}} label="Back" /> : null}</SharedBack>;
    act(() => {
      tree = create(render(false));
    });
    act(() => tree.update(render(true)));
    act(() => jest.runAllTimers());
    act(() => tree.update(render(false)));
    act(() => jest.runAllTimers());
    // The disc of the plain circle fades in 250 ms and out in 280 ms (Layout.js DISC_IN_MS, DISC_OUT_MS).
    const disc = timing.mock.calls.filter(([, config]) => config.duration === 250 || config.duration === 280);
    expect(timing).toHaveBeenCalled();
    expect(disc).toEqual([]);
  });

  it('an unmount with the button on leaves no timer', () => {
    const {act, create, SharedBack, BackButton} = setup();
    let tree;
    act(() => {
      tree = create(
        <SharedBack>
          <BackButton onPress={() => {}} label="Back" />
        </SharedBack>,
      );
    });
    act(() => jest.runAllTimers());
    const setTimer = jest.spyOn(global, 'setTimeout');
    act(() => tree.unmount());
    expect(setTimer).not.toHaveBeenCalled();
  });
});
