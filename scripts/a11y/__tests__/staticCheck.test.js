/**
 * @jest-environment node
 */
// The part of the accessibility gate that guards the contrast table (rules 1, 2). Expected results come from .claude/skills/accessibility/SKILL.md.
const path = require('path');
const {checkFile, iconSizes, tableColours} = require('../staticCheck');

const SRC = path.resolve(__dirname, '../../../src/redesign');
const SCREEN = path.join(SRC, 'money/Example.js');
const icons = iconSizes();
const table = tableColours();
const check = (code, file = SCREEN) => checkFile(file, icons, table, code);
const fails = (code, file) => check(code, file).filter((f) => f.level === 'fail');

const head = `import React from 'react';\nimport {Text, View} from 'react-native';\nimport {colors} from '../theme/tokens';\n`;

describe('rules 1, 2: every text colour is in the contrast table', () => {
  it('fails on a raw hex text colour that is not in the table', () => {
    expect(fails(`${head}const A = () => <Text style={{color: '#123456'}}>a</Text>;\n`).map((f) => [f.rule, f.value])).toEqual([[1, '#123456']]);
  });

  it('passes a token, and a token with an opacity that the table lists', () => {
    expect(fails(`${head}const A = () => <Text style={{color: colors.text}}>a</Text>;\n`)).toEqual([]);
    expect(fails(`${head}const A = () => <Text style={{color: colors.textSecondary, opacity: 0.8}}>a</Text>;\n`)).toEqual([]);
  });

  it('fails on an opacity that the table does not list', () => {
    expect(fails(`${head}const A = () => <Text style={{color: colors.textSecondary, opacity: 0.35}}>a</Text>;\n`).map((f) => [f.rule, f.value])).toEqual([[1, 'textSecondary at 35 %']]);
  });
});
