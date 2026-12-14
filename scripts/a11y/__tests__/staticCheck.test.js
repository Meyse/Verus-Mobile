/**
 * @jest-environment node
 */
// The parts of the accessibility gate that guard rule 6 (system text size) and the contrast table
// (rules 1, 2). Expected results come from .claude/skills/accessibility/SKILL.md.
const fs = require('fs');
const path = require('path');
const {checkFile, iconSizes, tableColours} = require('../staticCheck');

const SRC = path.resolve(__dirname, '../../../src/redesign');
const SCREEN = path.join(SRC, 'money/Example.js');
const icons = iconSizes();
const table = tableColours();
const check = (code, file = SCREEN) => checkFile(file, icons, table, code);
const fails = (code, file) => check(code, file).filter((f) => f.level === 'fail');

const head = `import React from 'react';\nimport {View} from 'react-native';\nimport {Text} from '../components/Text';\nimport {colors} from '../theme/tokens';\n`;

describe('rule 6: redesign text follows the system text size', () => {
  it('fails on Text or TextInput imported from react-native', () => {
    const found = fails(`import {Text, TextInput, View} from 'react-native';\n`);
    expect(found.map((f) => [f.rule, f.value])).toEqual([
      [6, 'Text'],
      [6, 'TextInput'],
    ]);
  });

  it('fails on allowFontScaling={false}', () => {
    expect(fails(`${head}const A = () => <Text allowFontScaling={false}>a</Text>;\n`).map((f) => f.rule)).toEqual([6]);
  });

  it('lists a cap below 200 % with its reason, and fails a cap without one', () => {
    const withReason = check(`${head}const A = () => (\n  // a11y-reason: a chip of fixed height\n  <Text maxFontSizeMultiplier={1.5}>a</Text>\n);\n`);
    expect(withReason.filter((f) => f.rule === 6)).toEqual([expect.objectContaining({level: 'warn', value: '1.5', message: expect.stringContaining('a chip of fixed height')})]);
    expect(fails(`${head}const A = () => <Text maxFontSizeMultiplier={1.5}>a</Text>;\n`).map((f) => f.rule)).toEqual([6]);
  });

  it('fails when components/Text.js no longer turns font scaling on', () => {
    const file = path.join(SRC, 'components/Text.js');
    const real = fs.readFileSync(file, 'utf8');
    expect(fails(real, file)).toEqual([]);
    const broken = real.replace('allowFontScaling />;\n}\n\nexport function TextInput', '/>;\n}\n\nexport function TextInput');
    expect(broken).not.toBe(real);
    expect(fails(broken, file).map((f) => f.rule)).toEqual([6]);
  });
});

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
