// A ScrollView inside the iOS system sheet moved the content by the padding of the card (round 3,
// seen on a simulator). At the default text size iOS keeps the layout of before round 3: no scroll
// wrapper, padding on the card. Larger text: the scrolling body. What the sheet looks like can only
// be seen on a device.
/* eslint-disable global-require */
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('react-native-screens', () => {
  const React = require('react');
  const {View} = require('react-native');
  return {
    ScreenStack: ({children}) => React.createElement(View, null, children),
    ScreenStackItem: ({children, screenId, ...props}) => React.createElement(View, {...props, testID: `screen-${screenId}`}, children),
  };
});
jest.mock('react-native-reanimated', () => ({__esModule: true, default: {View: require('react-native').View}}));
jest.mock('react-native-gesture-handler', () => ({}));

function render(os, fontScale) {
  jest.resetModules();
  const RN = require('react-native');
  RN.Platform.OS = os;
  jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({width: 390, height: 800, scale: 3, fontScale});
  const React = require('react');
  const renderer = require('react-test-renderer');
  const Sheet = require('../Sheet').default;
  let tree;
  renderer.act(() => {
    tree = renderer.create(<Sheet visible title="Remove Alice?" onClose={() => {}} />);
  });
  renderer.act(() => jest.runOnlyPendingTimers());
  renderer.act(() => jest.runOnlyPendingTimers());
  return {tree, RN};
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('iOS at the default text size: the question content has no ScrollView and the card keeps its padding', () => {
  const {tree, RN} = render('ios', 1);
  expect(tree.root.findAllByType(RN.ScrollView)).toHaveLength(0);
  const card = tree.root.findAll(n => typeof n.type === 'string' && [].concat(n.props.style || []).flat().some(s => s && s.padding === 24));
  expect(card.length).toBeGreaterThan(0);
});

it('iOS with larger text: the question content scrolls', () => {
  const {tree, RN} = render('ios', 2);
  expect(tree.root.findAllByType(RN.ScrollView)).toHaveLength(1);
});
