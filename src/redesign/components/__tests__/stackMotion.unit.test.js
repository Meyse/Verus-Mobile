// Page motion of the redesigned stacks: Android fade and grow (Android 17), iOS unchanged.
const {Animated} = require('react-native');

const layouts = {screen: {width: 400, height: 800}};
const value = v => v.__getValue();
const card = (current, next) => ({
  current: {progress: new Animated.Value(current)},
  next: next == null ? undefined : {progress: new Animated.Value(next)},
  layouts,
});

function load(os) {
  let mod;
  jest.isolateModules(() => {
    require('react-native').Platform.OS = os;
    mod = require('../stackMotion');
  });
  return mod;
}

describe('forFadeScaleAndroid', () => {
  const {forFadeScaleAndroid, androidPageOptions, PAGE_OPEN, PAGE_CLOSE} = load('android');

  it('opens the new page from 90 % and transparent', () => {
    const {cardStyle} = forFadeScaleAndroid(card(0));
    expect(value(cardStyle.opacity)).toBe(0);
    expect(value(cardStyle.transform[0].scale)).toBeCloseTo(0.9);
  });

  it('shows the open page at full size', () => {
    const {cardStyle} = forFadeScaleAndroid(card(1));
    expect(value(cardStyle.opacity)).toBe(1);
    expect(value(cardStyle.transform[0].scale)).toBe(1);
  });

  it('fades the page under a new page and moves it a little to the left', () => {
    const {cardStyle} = forFadeScaleAndroid(card(1, 1));
    expect(value(cardStyle.opacity)).toBe(0);
    expect(value(cardStyle.transform[0].translateX)).toBeCloseTo(-32);
    const half = forFadeScaleAndroid(card(1, 0.5)).cardStyle;
    expect(value(half.opacity)).toBeCloseTo(0.5);
  });

  it('takes about 220 ms and nothing with reduced motion', () => {
    expect(androidPageOptions(false).transitionSpec).toEqual({open: PAGE_OPEN, close: PAGE_CLOSE});
    expect(PAGE_OPEN.config.duration).toBe(220);
    expect(PAGE_CLOSE.config.duration).toBe(200);
    expect(androidPageOptions(true).transitionSpec.open.config.duration).toBe(0);
    expect(androidPageOptions(true).transitionSpec.close.config.duration).toBe(0);
  });
});

describe('fadeSlide (onboarding, backup)', () => {
  it('iOS: the short slide from the right, unchanged', () => {
    const {fadeSlide} = load('ios');
    expect(value(fadeSlide(card(0)).cardStyle.transform[0].translateX)).toBeCloseTo(32);
    expect(value(fadeSlide(card(1, 1)).cardStyle.transform[0].translateX)).toBeCloseTo(-32);
  });

  it('Android: the new screen grows from 90 %', () => {
    const {fadeSlide} = load('android');
    expect(value(fadeSlide(card(0)).cardStyle.transform[0].scale)).toBeCloseTo(0.9);
    expect(value(fadeSlide(card(1, 1)).cardStyle.transform[0].translateX)).toBeCloseTo(-32);
  });
});

describe('fadeSlide with Reduce Motion (accessibility rule 11)', () => {
  function loadReduced(os) {
    let mod;
    let changed;
    jest.isolateModules(() => {
      const RN = require('react-native');
      RN.Platform.OS = os;
      jest.spyOn(RN.AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(Promise.resolve(false));
      jest.spyOn(RN.AccessibilityInfo, 'addEventListener').mockImplementation((name, cb) => {
        if (name === 'reduceMotionChanged') changed = cb;
        return {remove: () => {}};
      });
      mod = require('../stackMotion');
    });
    return {mod, setReduce: on => changed(on)};
  }

  afterEach(() => jest.restoreAllMocks());

  it.each(['ios', 'android'])('%s: no slide and no growth while Reduce Motion is on', os => {
    const {mod, setReduce} = loadReduced(os);
    expect(mod.fadeSlide(card(0)).cardStyle.transform).toHaveLength(1);
    setReduce(true);
    expect(mod.fadeSlide(card(0)).cardStyle).toEqual({});
    expect(mod.fadeSlide(card(1, 1)).cardStyle).toEqual({});
    setReduce(false);
    expect(mod.fadeSlide(card(0)).cardStyle.transform).toHaveLength(1);
  });
});

describe('useGlassStackOptions (onboarding, backup)', () => {
  it('gives a new interpolator when Reduce Motion changes while the app runs', async () => {
    const React = require('react');
    const TestRenderer = require('react-test-renderer');
    const RN = require('react-native');
    let changed;
    jest.spyOn(RN.AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(Promise.resolve(false));
    jest.spyOn(RN.AccessibilityInfo, 'addEventListener').mockImplementation((name, cb) => {
      if (name === 'reduceMotionChanged') changed = cb;
      return {remove: () => {}};
    });
    const {useGlassStackOptions, glassStackOptions, glassStackOptionsStill, fadeStill} = require('../stackMotion');
    let options;
    function Probe() {
      options = useGlassStackOptions();
      return null;
    }
    await TestRenderer.act(async () => {
      TestRenderer.create(React.createElement(Probe));
    });
    expect(options).toBe(glassStackOptions);
    await TestRenderer.act(async () => changed(true));
    expect(options).toBe(glassStackOptionsStill);
    expect(options.cardStyleInterpolator).toBe(fadeStill);
    expect(fadeStill(card(0)).cardStyle).toEqual({});
    await TestRenderer.act(async () => changed(false));
    expect(options).toBe(glassStackOptions);
    jest.restoreAllMocks();
  });
});
