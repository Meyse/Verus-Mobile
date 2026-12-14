// Android back gesture preview (predictiveBack.js): when it applies, the frame by progress, and the
// gesture state machine (start, progress, cancel, release; page changes, sheets, background).
const {Animated} = require('react-native');
const {
  PreviewController,
  previewApplies,
  previewFrame,
  interpolationIndex,
  KEPT_MS,
  CLOSE_FALLBACK_MS,
  SETTLE_MS,
} = require('../predictiveBack');

const READY = {
  supported: true,
  reduceMotion: false,
  appActive: true,
  focused: true,
  routeName: 'RedesignSettings',
  index: 1,
  sheetOpen: false,
  keyboard: false,
  transitioning: false,
};

describe('previewApplies', () => {
  it('applies on a pushed page of the Home stack with nothing in front', () => {
    expect(previewApplies(READY)).toBe(true);
  });

  it.each([
    ['Android 15 or older', {supported: false}],
    ['Remove animations', {reduceMotion: true}],
    ['the app in the background', {appActive: false}],
    ['a native sheet over the stack', {focused: false}],
    ['Home (the tabs)', {routeName: 'RedesignTabs', index: 0}],
    ['a flow with its own steps', {routeName: 'RedesignAddAccount'}],
    ['Scan QR (camera)', {routeName: 'RedesignScanRequest'}],
    ['an in-app sheet', {sheetOpen: true}],
    ['an app alert', {alertOpen: true}],
    ['the keyboard', {keyboard: true}],
    ['a page change running', {transitioning: true}],
    ['an unknown input', {keyboard: undefined}],
  ])('does not apply with %s', (_, change) => {
    expect(previewApplies({...READY, ...change})).toBe(false);
  });
});

describe('previewFrame', () => {
  const width = 400; // shift at most 400 / 20 - 8 = 12

  it('is the page as it is at 0', () => {
    expect(previewFrame(0, width, 'left')).toEqual({scale: 1, translateX: 0, borderRadius: 0, underOpacity: 0});
  });

  it('is half way at 0.5', () => {
    const f = previewFrame(0.5, width, 'left');
    expect(f.scale).toBeCloseTo(0.95);
    expect(f.translateX).toBeCloseTo(6);
    expect(f.borderRadius).toBeCloseTo(14);
  });

  it('is 90 % with 28 dp corners at 1, moving away from the edge the swipe started at', () => {
    const f = previewFrame(1, width, 'left');
    expect(f.scale).toBeCloseTo(0.9);
    expect(f.borderRadius).toBe(28);
    expect(f.translateX).toBeCloseTo(12);
    expect(previewFrame(1, width, 'right').translateX).toBeCloseTo(-12);
    expect(previewFrame(1, width, 'none').translateX).toBe(0);
    expect(previewFrame(3, width, 'left').scale).toBeCloseTo(0.9);
  });
});

describe('the Home stack interpolator with the preview', () => {
  let stackMotion;
  let predictiveBack;
  jest.isolateModules(() => {
    require('react-native').Platform.OS = 'android';
    stackMotion = require('../stackMotion');
    predictiveBack = require('../predictiveBack');
  });
  const preview = predictiveBack.createPreviewValues();
  const interpolate = stackMotion.forFadeScaleAndroidPreview(preview);
  const layouts = {screen: {width: 400, height: 800}};
  const card = (index, current, next) => ({
    index,
    current: {progress: new Animated.Value(current)},
    next: next == null ? undefined : {progress: new Animated.Value(next)},
    layouts,
  });
  const v = node => node.__getValue();

  afterEach(() => preview.reset(1));

  it('draws the open page and the page under it as before at progress 0', () => {
    const top = interpolate(card(1, 1)).cardStyle;
    expect(v(top.opacity)).toBe(1);
    expect(v(top.transform[1].scale)).toBe(1);
    expect(v(top.borderRadius)).toBe(0);
    const under = interpolate(card(0, 1, 1)).cardStyle;
    expect(v(under.opacity)).toBe(0);
    expect(v(under.transform[0].translateX)).toBeCloseTo(-32);
  });

  it('shrinks the top page and shows the page under it in place at full progress', () => {
    preview.set(1, 1, 'left');
    const top = interpolate(card(1, 1)).cardStyle;
    expect(v(top.transform[1].scale)).toBeCloseTo(0.9);
    expect(v(top.transform[0].translateX)).toBeCloseTo(12);
    expect(v(top.borderRadius)).toBe(28);
    const under = interpolate(card(0, 1, 1)).cardStyle;
    expect(v(under.opacity)).toBeCloseTo(0.6);
    expect(v(under.transform[0].translateX)).toBeCloseTo(0);
  });

  it('keeps the page under the preview in place from the first moment', () => {
    preview.set(1, 0.5, 'left');
    expect(v(interpolate(card(0, 1, 1)).cardStyle.transform[0].translateX)).toBeCloseTo(0);
  });

  it('closes from where the preview is: the close multiplies with it, no jump', () => {
    preview.set(1, 0.5, 'left');
    // The page close starts at progress 1 (no change) and ends at 0 (90 % of the preview).
    expect(v(interpolate(card(1, 1)).cardStyle.transform[1].scale)).toBeCloseTo(0.95);
    expect(v(interpolate(card(1, 0)).cardStyle.transform[1].scale)).toBeCloseTo(0.855);
    expect(v(interpolate(card(0, 1, 0)).cardStyle.opacity)).toBe(1);
  });

  it('is used only with the preview values', () => {
    expect(stackMotion.androidPageOptions(false).cardStyleInterpolator).toBe(stackMotion.forFadeScaleAndroid);
    expect(stackMotion.androidPageOptions(false).detachPreviousScreen).toBeUndefined();
    const options = stackMotion.androidPageOptions(false, preview);
    expect(options.cardStyleInterpolator).toBe(interpolate);
    expect(options.detachPreviousScreen).toBe(false);
  });
});

describe('interpolationIndex', () => {
  it('counts the cards before with the same interpolator, as the stack does', () => {
    const a = () => {};
    const b = () => {};
    expect(interpolationIndex([a, a, a], 2)).toBe(2);
    expect(interpolationIndex([a, b, a], 2)).toBe(0);
    expect(interpolationIndex([a], 0)).toBe(0);
  });
});

describe('PreviewController', () => {
  let calls;
  let active;
  let timers;
  let c;
  const animator = {
    set: (slot, progress) => calls.push(['set', slot, progress]),
    springBack: slot => calls.push(['spring', slot]),
    reset: slot => calls.push(['reset', slot]),
  };
  const schedule = (fn, ms) => {
    const t = {fn, ms, live: true};
    timers.push(t);
    return () => {
      t.live = false;
    };
  };
  const run = ms => timers.filter(t => t.live && t.ms === ms).forEach(t => ((t.live = false), t.fn()));
  const SETTINGS = {key: 's', name: 'RedesignSettings', index: 1, slot: 1};
  const HOME = {key: 'h', name: 'RedesignTabs', index: 0, slot: 0};
  const open = () => {
    c.setRoutes(['h', 's'], SETTINGS);
    calls = [];
  };
  const native = (type, progress = 0) => c.onNative({type, progress, edge: 'left'});

  beforeEach(() => {
    calls = [];
    active = [];
    timers = [];
    c = new PreviewController({animator, schedule, supported: true, setActive: a => active.push(a)});
    c.update({reduceMotion: false, focused: true});
    run(SETTLE_MS);
  });

  it('tells native only when the preview applies', () => {
    c.setRoutes(['h'], HOME);
    open();
    c.update({keyboard: true});
    c.update({keyboard: false});
    expect(active).toEqual([false, true, false, true]);
  });

  it('follows the finger and springs back on cancel', () => {
    open();
    native('start', 0);
    native('progress', 0.4);
    native('cancel');
    expect(calls).toEqual([['set', 1, 0], ['set', 1, 0.4], ['spring', 1]]);
    expect(c.active).toBe(true);
  });

  it('keeps the page where it is on release until its close has ended', () => {
    open();
    native('start');
    native('progress', 0.8);
    native('commit');
    expect(c.active).toBe(false);
    // Back pops the page: it closes from the preview, nothing springs.
    c.onTransition('s', true, true);
    c.setRoutes(['h'], HOME);
    run(KEPT_MS);
    expect(calls).toEqual([['set', 1, 0], ['set', 1, 0.8]]);
    c.onTransition('s', false, true);
    expect(calls.at(-1)).toEqual(['reset', 1]);
  });

  it('resets after the fallback time when the close reports no end', () => {
    open();
    native('start');
    native('commit');
    c.setRoutes(['h'], HOME);
    run(CLOSE_FALLBACK_MS);
    expect(calls.at(-1)).toEqual(['reset', 1]);
    expect(c.pending).toBe(null);
  });

  it('springs back when Back did not remove the page (a sheet step, a page that stays)', () => {
    open();
    native('start');
    native('progress', 0.5);
    native('commit');
    run(KEPT_MS);
    expect(calls.at(-1)).toEqual(['spring', 1]);
    expect(c.active).toBe(true);
  });

  it('shows nothing for a gesture during a page change, and Back still acts (native path)', () => {
    open();
    c.onTransition('s', true, false);
    expect(c.active).toBe(false);
    native('start');
    native('progress', 0.5);
    native('commit');
    expect(calls).toEqual([]);
    expect(c.pending).toBe(null);
  });

  it('springs back and shows nothing more when a sheet opens or the page changes during the gesture', () => {
    open();
    native('start');
    native('progress', 0.3);
    c.update({sheetOpen: true});
    native('progress', 0.6);
    native('commit');
    expect(calls).toEqual([['set', 1, 0], ['set', 1, 0.3], ['spring', 1]]);
    c.update({sheetOpen: false});
    native('start');
    c.setRoutes(['h', 's', 'm'], {key: 'm', name: 'RedesignMoneyDetails', index: 2, slot: 2});
    expect(calls.at(-1)).toEqual(['spring', 1]);
  });

  it('puts the page back at once when the app goes to the background during the gesture', () => {
    open();
    native('start');
    native('progress', 0.5);
    c.update({appActive: false});
    expect(calls.at(-1)).toEqual(['reset', 1]);
    native('cancel');
    expect(calls.at(-1)).toEqual(['reset', 1]);
  });

  it('previews only the first of two quick back gestures', () => {
    c.setRoutes(['h', 's', 'm'], {key: 'm', name: 'RedesignMoneyDetails', index: 2, slot: 2});
    calls = [];
    native('start');
    native('progress', 0.7);
    native('commit');
    c.onTransition('m', true, true);
    c.setRoutes(['h', 's'], SETTINGS);
    native('start');
    native('progress', 0.7);
    native('commit');
    expect(calls).toEqual([['set', 2, 0], ['set', 2, 0.7]]);
    c.onTransition('m', false, true);
    expect(calls.at(-1)).toEqual(['reset', 2]);
  });

  it('counts the close of a popped page as running until its card is gone (toolbar Back)', () => {
    open();
    c.setRoutes(['h'], HOME);
    c.onTransition('s', true, true);
    c.setRoutes(['h', 's2'], {...SETTINGS, key: 's2'});
    expect(c.active).toBe(false);
    native('start');
    native('progress', 0.5);
    expect(calls).toEqual([]);
    c.onGone('s');
    expect(c.active).toBe(true);
  });

  it('resets the released page when its screen unmounts, and previews the next swipe at once', () => {
    c.setRoutes(['h', 's', 'm'], {key: 'm', name: 'RedesignMoneyDetails', index: 2, slot: 2});
    native('start');
    native('commit');
    c.onTransition('m', true, true);
    c.setRoutes(['h', 's'], SETTINGS);
    c.onGone('m');
    expect(calls.at(-1)).toEqual(['reset', 2]);
    expect(c.active).toBe(true);
    native('start');
    native('progress', 0.5);
    expect(calls.at(-1)).toEqual(['set', 1, 0.5]);
  });

  it('waits a moment after a sheet closes or the stack gets focus back (the sheet still slides out)', () => {
    open();
    c.update({sheetOpen: true});
    c.update({sheetOpen: false});
    expect(c.active).toBe(false);
    run(SETTLE_MS);
    expect(c.active).toBe(true);
    c.update({focused: false});
    c.update({focused: true});
    expect(c.active).toBe(false);
    run(SETTLE_MS);
    expect(c.active).toBe(true);
  });

  it('does nothing on a release without a gesture (three-button Back)', () => {
    open();
    native('commit');
    expect(calls).toEqual([]);
    expect(c.pending).toBe(null);
  });

  it('ignores a gesture that native reports while JS says no (stale enabled state)', () => {
    c.setRoutes(['h'], HOME);
    native('start');
    native('progress', 0.5);
    native('commit');
    expect(calls).toEqual([]);
  });

  it('ends a gesture that never ended when the next one starts', () => {
    open();
    native('start');
    native('progress', 0.4);
    native('start');
    expect(calls).toEqual([['set', 1, 0], ['set', 1, 0.4], ['spring', 1], ['set', 1, 0]]);
  });

  it('resets the released page when another page opens before its close ended', () => {
    open();
    native('start');
    native('commit');
    c.setRoutes(['h'], HOME);
    c.onTransition('x', true, false);
    expect(calls.at(-1)).toEqual(['reset', 1]);
  });

  it('turns native off and resets when the stack goes away', () => {
    open();
    native('start');
    native('progress', 0.5);
    c.dispose();
    expect(calls.at(-1)).toEqual(['reset', 1]);
    expect(active.at(-1)).toBe(false);
  });
});
