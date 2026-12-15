// Bottom spacing of a question sheet (device rounds 2026-12-15, DESIGN.md "Sheet and alert" item
// 5): the sheets with no button (identity S2, S3, S6) ended near the home bar / gesture bar, and the
// S5 text button "Hide" sat far below the body text. The last text of every question ends the same
// distance above the end of the content: the card padding (24) plus the inset of a filled button's
// label in its box (16). A sheet whose only button is a text button puts its label's top where a
// filled button's top would be.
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

const flat = style => Object.assign({}, ...[].concat(style || []).flat(Infinity).filter(Boolean));

function render(os, buttons) {
  jest.resetModules();
  const RN = require('react-native');
  RN.Platform.OS = os;
  jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({width: 390, height: 800, scale: 3, fontScale: 1});
  const React = require('react');
  const renderer = require('react-test-renderer');
  const {default: Sheet} = require('../Sheet');
  let tree;
  renderer.act(() => {
    tree = renderer.create(<Sheet visible title="Identity check in review" body="We tell you here when it is done." buttons={buttons} onClose={() => {}} />);
  });
  renderer.act(() => jest.runOnlyPendingTimers());
  renderer.act(() => jest.runOnlyPendingTimers());
  const scroll = tree.root.findByType(RN.ScrollView);
  return {tree, RN, content: flat(scroll.props.contentContainerStyle)};
}

// The view that holds the buttons: the parent of the first button.
const buttonGroup = (tree, testID) => {
  let node = tree.root.find(n => n.props.testID === testID && typeof n.type !== 'string');
  while (node && !(typeof node.type === 'string' && flat(node.props.style).gap === 8)) node = node.parent;
  return flat(node.props.style);
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe.each(['ios', 'android'])('%s', os => {
  it('no button: the content ends 16 lower (the inset of a filled button label)', () => {
    const {content} = render(os, []);
    expect(content.paddingBottom).toBe(16);
  });

  it('a filled button: no extra space under the text, the button group as before', () => {
    const {tree, content} = render(os, [{label: 'Try again', onPress: () => {}, testID: 'b1'}]);
    expect(content.paddingBottom).toBeUndefined();
    const group = buttonGroup(tree, 'b1');
    expect(group.marginTop).toBeUndefined();
    expect(group.paddingBottom).toBeUndefined();
  });

  it('only a text button: its label starts where a filled button would start, and ends as a filled label', () => {
    const {tree, content} = render(os, [{label: 'Hide', variant: 'text', onPress: () => {}, testID: 'b1'}]);
    expect(content.paddingBottom).toBeUndefined();
    const group = buttonGroup(tree, 'b1');
    // The text button's touch area is 44 with a label line of 18: the label is 13 inside it.
    expect(group.marginTop).toBe(-13);
    expect(group.paddingBottom).toBe(16 - 13);
  });
});
