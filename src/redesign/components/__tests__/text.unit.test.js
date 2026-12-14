// Rule 6 (.claude/skills/accessibility/SKILL.md): redesign text follows the system text size, while
// the app's default (patches/react-native+0.88.1.patch) keeps it off for the old wallet screens.
import React from 'react';
import {Text as NativeText, TextInput as NativeTextInput} from 'react-native';
import {act, create} from 'react-test-renderer';
import {Text, TextInput} from '../Text';

const render = (el) => {
  let tree;
  act(() => {
    tree = create(el);
  });
  return tree.root;
};

it('turns font scaling on for Text and TextInput, also when a caller passes false', () => {
  expect(render(<Text allowFontScaling={false}>Balance</Text>).findByType(NativeText).props.allowFontScaling).toBe(true);
  expect(render(<TextInput />).findByType(NativeTextInput).props.allowFontScaling).toBe(true);
});

it('keeps a cap and the focus helpers', () => {
  expect(render(<Text maxFontSizeMultiplier={1.5}>A</Text>).findByType(NativeText).props.maxFontSizeMultiplier).toBe(1.5);
  expect(TextInput.State.currentlyFocusedInput).toBe(NativeTextInput.State.currentlyFocusedInput);
});
