// Rule 12 (.claude/skills/accessibility/SKILL.md): Manage accounts changes the order without a drag,
// with a visible "Move up" / "Move down" button on each row. The drag stays.
import React from 'react';
import {act, create} from 'react-test-renderer';

jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const {View} = require('react-native');
  return {
    __esModule: true,
    default: {View},
    runOnJS: fn => fn,
    useSharedValue: value => React.useRef({value}).current,
    useAnimatedStyle: fn => fn(),
    withSpring: v => v,
  };
});
// The drag itself needs a device; here the handle is a plain view.
jest.mock('react-native-gesture-handler', () => {
  const {View} = require('react-native');
  const chain = new Proxy({}, {get: () => () => chain});
  return {Gesture: {Pan: () => chain}, GestureDetector: ({children}) => children, GestureHandlerRootView: View};
});
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('react-redux', () => ({useDispatch: () => jest.fn()}));
jest.mock('../../../utils/asyncStore/authDataStorage', () => ({setAccountOrder: jest.fn(async order => order)}));
jest.mock('../../components/Layout', () => ({BACK_SIZE: 44, TopBar: () => null, useTopBarTop: () => 0}));
const mockRows = ['Alice', 'Bob', 'Carol'].map(name => ({accountHash: `h-${name}`, name, initial: name[0], line: `${name}@`}));
jest.mock('../AccountsContext', () => ({useAccounts: () => ({openAdd: jest.fn()}), useAccountRows: () => mockRows}));

const {setAccountOrder} = require('../../../utils/asyncStore/authDataStorage');
const ManageAccounts = require('../ManageAccounts').default;

const render = () => {
  let tree;
  act(() => {
    tree = create(<ManageAccounts navigation={{goBack: jest.fn()}} />);
  });
  return tree.root;
};
const button = (root, label) => root.find(n => n.props.accessibilityLabel === label && n.props.accessibilityRole === 'button' && typeof n.type !== 'string' && n.props.onPress !== undefined);

it('names each move button for the screen reader and turns off the first up and the last down', () => {
  const root = render();
  const up = name => root.find(n => n.props.testID === `manage-up-${name}` && n.props.accessibilityState);
  const down = name => root.find(n => n.props.testID === `manage-down-${name}` && n.props.accessibilityState);
  expect(up('Alice').props.accessibilityLabel).toBe('Move Alice up');
  expect(up('Alice').props.accessibilityState).toEqual({disabled: true});
  expect(down('Carol').props.accessibilityState).toEqual({disabled: true});
  expect(down('Alice').props.accessibilityState).toEqual({disabled: false});
});

it('stores the new order after "Move down" and after "Move up"', async () => {
  const root = render();
  await act(async () => button(root, 'Move Alice down').props.onPress());
  expect(setAccountOrder).toHaveBeenLastCalledWith(['h-Bob', 'h-Alice', 'h-Carol']);
  await act(async () => button(root, 'Move Carol up').props.onPress());
  expect(setAccountOrder).toHaveBeenLastCalledWith(['h-Bob', 'h-Carol', 'h-Alice']);
});
