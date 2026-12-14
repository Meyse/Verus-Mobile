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
