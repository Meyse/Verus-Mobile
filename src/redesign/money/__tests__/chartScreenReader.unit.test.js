// Rule 12 (.claude/skills/accessibility/SKILL.md): the Money chart shows a value by touch only, so
// screen readers get the chart as one adjustable element: a summary of the range (first, last, low,
// high), and swipe up / down moves point by point.
import React from 'react';
import {act, create} from 'react-test-renderer';
import {BarChart} from '../parts';
import {BAR_COUNT} from '../moneyLogic';

// 24 points: 10, then 11 ... 32, with the low (3) at point 5 and the high (90) at point 20.
const values = Array.from({length: BAR_COUNT}, (_, i) => (i === 5 ? 3 : i === 20 ? 90 : 10 + i));
const series = {values, heights: values.map(v => v)};
const describe = (i, v) => `point ${i}, ${v}`;

const render = () => {
  let tree;
  act(() => {
    tree = create(<BarChart series={series} width={330} label="Balance over time" describe={describe} testID="chart" />);
  });
  return () => tree.root.find(n => n.props.testID === 'chart' && n.props.accessibilityRole);
};
const chart = () => render()();

it('is one adjustable element whose value sums up the range', () => {
  const c = chart();
  expect(c.props.accessibilityLabel).toBe('Balance over time');
  expect(c.props.accessibilityRole).toBe('adjustable');
  expect(c.props.accessibilityValue.text).toBe('From point 0, 10, to point 23, 33. Low point 5, 3. High point 20, 90');
});

it('moves point by point with the adjustable actions', () => {
  const c = render();
  const adjust = name => act(() => c().props.onAccessibilityAction({nativeEvent: {actionName: name}}));
  adjust('decrement'); // from the summary: the latest point
  expect(c().props.accessibilityValue.text).toBe('point 23, 33');
  adjust('decrement');
  expect(c().props.accessibilityValue.text).toBe('point 22, 32');
  adjust('increment');
  adjust('increment'); // stays on the last point
  expect(c().props.accessibilityValue.text).toBe('point 23, 33');
});

it('says when there is no history', () => {
  let tree;
  act(() => {
    tree = create(<BarChart series={{values: null, heights: values}} width={330} label="Value over time" describe={describe} testID="chart" />);
  });
  const c = tree.root.find(n => n.props.testID === 'chart' && n.props.accessibilityValue);
  expect(c.props.accessibilityRole).toBeUndefined();
  expect(c.props.accessibilityValue).toEqual({text: 'No balance history'});
});

it('keeps the point when the parent renders again with the same values', () => {
  let tree;
  const el = () => <BarChart series={{values: [...values], heights: values}} width={330} label="Balance over time" describe={describe} testID="chart" />;
  act(() => {
    tree = create(el());
  });
  const c = () => tree.root.find(n => n.props.testID === 'chart' && n.props.accessibilityRole);
  act(() => c().props.onAccessibilityAction({nativeEvent: {actionName: 'increment'}}));
  act(() => tree.update(el()));
  expect(c().props.accessibilityValue.text).toBe('point 0, 10');
});
