// Rule 12 (.claude/skills/accessibility/SKILL.md): a tap on the Money chart pins a bar, and two round
// buttons step one bar, so a person reads one value with no hold and no drag. The responder is
// driven through the handlers the chart gives PanResponder.
import React, {useState} from 'react';
import {PanResponder, Text} from 'react-native';
import {act, create} from 'react-test-renderer';
import {BalanceBlock, BarChart, useChartPoint} from '../parts';
import {BAR_COUNT} from '../moneyLogic';

jest.mock('react-native-svg', () => {
  const {View} = require('react-native');
  const Stub = ({children}) => <View>{children}</View>;
  return {__esModule: true, default: Stub, Svg: Stub, SvgXml: () => null, Defs: Stub, LinearGradient: Stub, Rect: Stub, Stop: Stub};
});
jest.mock('../../../utils/CoinData/Graphics', () => ({getSimpleLogo: () => ({Logo: null})}));
jest.mock('../../logic/assetPresentation', () => ({assetPresentation: () => ({})}));

const values = Array.from({length: BAR_COUNT}, (_, i) => 100 + i);
const series = {values, heights: values.map(() => 20)};
const LAST = BAR_COUNT - 1;
let responder;
let setRange;

function Harness() {
  const [range, set] = useState('1D');
  setRange = set;
  const point = useChartPoint(range);
  const shown = point.shown >= 0 ? {label: `label ${point.shown}`, value: values[point.shown]} : null;
  return (
    <>
      <BalanceBlock label="Total Balance" amount={shown ? `$${shown.value}` : '$live'} scrubLabel={shown?.label} step={shown ? point.step : undefined} testID="b" />
      <BarChart series={series} width={330} onScrub={point.onScrub} pin={point.pin} onPin={point.setPin} testID="chart" label="Balance" />
    </>
  );
}

let tree;
beforeEach(() => {
  jest.spyOn(PanResponder, 'create').mockImplementation(config => {
    responder = config;
    return {panHandlers: {}};
  });
  act(() => {
    tree = create(<Harness />);
  });
});
afterEach(() => jest.restoreAllMocks());

// Bar i is at x = 4 + 14 * i.
const touch = i => ({nativeEvent: {locationX: 4 + 14 * i}});
const tap = i => {
  act(() => responder.onPanResponderGrant(touch(i), {dx: 0, dy: 0}));
  act(() => responder.onPanResponderRelease(touch(i), {dx: 1, dy: 0}));
};
const text = id => {
  const n = tree.root.find(x => x.props.testID === id && x.type === Text);
  return [].concat(n.props.children).join('');
};
const button = name => tree.root.findAll(n => n.props.accessibilityLabel === name && n.props.accessibilityRole === 'button')[0];
const press = name => act(() => button(name).props.onPress());

it('has no buttons at rest', () => {
  expect(button('Previous point')).toBeUndefined();
  expect(text('b-amount')).toBe('$live');
});

it('a tap pins the bar and shows its label and value', () => {
  tap(7);
  expect(text('b-label')).toBe('label 7');
  expect(text('b-amount')).toBe('$107');
  expect(button('Previous point')).toBeDefined();
  expect(button('Next point')).toBeDefined();
});

it('Next and Previous move one bar', () => {
  tap(7);
  press('Next point');
  expect(text('b-label')).toBe('label 8');
  press('Previous point');
  press('Previous point');
  expect(text('b-label')).toBe('label 6');
  expect(text('b-amount')).toBe('$106');
});

it('Previous is disabled on the first bar', () => {
  tap(0);
  const prev = button('Previous point');
  expect(prev.props.disabled).toBe(true);
  expect(prev.props.accessibilityState).toEqual({disabled: true});
  expect(button('Next point').props.disabled).toBeFalsy();
});

it('Next on the newest bar clears the pin', () => {
  tap(LAST);
  press('Next point');
  expect(button('Next point')).toBeUndefined();
  expect(text('b-amount')).toBe('$live');
});

it('a new range clears the pin', () => {
  tap(7);
  act(() => setRange('1W'));
  expect(button('Next point')).toBeUndefined();
  expect(text('b-amount')).toBe('$live');
});

it('a drag replaces the pin and goes away on release', () => {
  tap(7);
  act(() => responder.onPanResponderGrant(touch(7), {dx: 0, dy: 0}));
  act(() => responder.onPanResponderMove(touch(9), {dx: 28, dy: 0}));
  expect(text('b-label')).toBe('label 9');
  expect(button('Next point')).toBeUndefined();
  act(() => responder.onPanResponderRelease(touch(9), {dx: 28, dy: 0}));
  expect(button('Next point')).toBeUndefined();
  expect(text('b-amount')).toBe('$live');
});

it('the chart value for a screen reader is the pinned bar', () => {
  tap(7);
  const c = tree.root.find(n => n.props.testID === 'chart' && n.props.accessibilityRole);
  expect(c.props.accessibilityValue.text).toBe('107');
});
