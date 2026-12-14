// Text and TextInput of the redesign. They follow the system text size (accessibility rule 6,
// .claude/skills/accessibility/SKILL.md): iOS Larger Text, Android font size.
// The app turns font scaling off for every Text and TextInput by default
// (patches/react-native+0.88.1.patch, see App.js) so that the old wallet screens keep their
// layout; the redesign turns it on here. Every file in src/redesign imports Text and TextInput from
// this file, not from react-native (`corepack pnpm a11y` fails otherwise).
//
// With a larger system text size a line limit (numberOfLines) would cut words off, so the text
// wraps instead and its row grows. Kept: a text that shrinks to fit (adjustsFontSizeToFit, it loses
// nothing), and a part that cannot grow, which says so with `fixedLines` and an "a11y-reason:"
// comment (the gate lists them). A part that cannot grow also caps its size with
// maxFontSizeMultiplier and an "a11y-reason:" comment.
import React from 'react';
import {Text as NativeText, TextInput as NativeTextInput, useWindowDimensions} from 'react-native';

export function Text({fixedLines = false, numberOfLines, ...props}) {
  const {fontScale} = useWindowDimensions();
  const wraps = fontScale > 1 && !fixedLines && !props.adjustsFontSizeToFit;
  return <NativeText {...props} numberOfLines={wraps ? undefined : numberOfLines} allowFontScaling />;
}

export function TextInput(props) {
  return <NativeTextInput {...props} allowFontScaling />;
}

// Focus helpers (TextInput.State.currentlyFocusedInput) stay where the code expects them.
TextInput.State = NativeTextInput.State;
