# Accessibility baseline (before corrections)

Result of `corepack pnpm a11y` on the unchanged redesign code (branch `accessibility` at step 1,
same `src/redesign/` as `main` at 27f7cc78), 2026-12-12. Rule numbers are those of
`.claude/skills/accessibility/SKILL.md` (handoff `accessibility-rules.md`). "Failures" are below the
WCAG 2.2 AA minimum and fail the gate. "Target warnings" are below an AAA or body-size target and
do not fail.

Contrast rows point to the pair in `src/redesign/theme/contrastPairs.js`; the screen is in the
"What" column. Lint rows (rule 8) come from `eslint-plugin-react-native-a11y`.

Not visible to a tool (checked by review in step 3, see `changes.md`): rule 3 (colour as the only
sign), rule 9 (visible labels), rule 10 (error wording), rule 11 (Reduce Motion), rule 12 (a button
for each gesture), and whether each screen reader name makes sense.

## Failures (24)

| Rule | File:line | Measured | What |
| --- | --- | --- | --- |
| 1 | `src/redesign/theme/contrastPairs.js:40` | 3.23:1 | needs 4.5:1. textSecondary at 40 % on surface (text): Home: zero crypto amount caption |
| 1 | `src/redesign/theme/contrastPairs.js:42` | 3.79:1 | needs 4.5:1. textPlaceholder on surface + fillField (text): Sign in, Name profile, Receive amount: field placeholder |
| 1 | `src/redesign/theme/contrastPairs.js:44` | 4.16:1 | needs 4.5:1. accent on surface (text): Manage accounts: "Add an account"; Money: selected range |
| 1 | `src/redesign/theme/contrastPairs.js:46` | 3.49:1 | needs 4.5:1. text on accent (text): Sheets: accent button label ("Send") |
| 2 | `src/redesign/theme/contrastPairs.js:65` | 1.35:1 | needs 3:1. border on surface + fillField (graphic): Import cloud, NFC password, phrase grid: field border |
| 4 | `src/redesign/accounts/AccountTab.js:101` | ios auto x 40 (needs 44); android auto x 40 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/accounts/ManageAccounts.js:158` | android auto x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/backup/screens/VerifyPhrase.js:24` | android auto x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/components/Layout.js:268` | android 110 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/components/PasswordFields.js:78` | android 44 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/components/PasswordPill.js:49` | android 44 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/components/PhraseGrid.js:86` | android auto x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/money/CoinDetailScreen.js:182` | ios auto x 32 (needs 44); android auto x 32 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/money/parts.js:351` | android 57 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/money/ReceiveSheet.js:416` | android auto x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/onboarding/screens/ImportCloud.js:146` | android 44 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/onboarding/screens/ImportNfcPassword.js:106` | android 44 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 4 | `src/redesign/unlock/ReturningUser.js:241` | android 44 x 44 (needs 48) | touch area too small (size + hitSlop) |
| 5 | `src/redesign/theme/tokens.js:72` | 10 | type.tab: font size below 11 |
| 6 | `src/redesign/accounts/AccountUi.js:70` | false | allowFontScaling={false} stops large system text |
| 8 | `src/redesign/credentials/CredentialCard.js:133` | react-native-a11y/has-valid-accessibility-ignores-invert-colors | Found an element which will be inverted. Add the accessibilityIgnoresInvertColors prop |
| 8 | `src/redesign/credentials/ShareRequest.js:147` | react-native-a11y/has-valid-accessibility-ignores-invert-colors | Found an element which will be inverted. Add the accessibilityIgnoresInvertColors prop |
| 8 | `src/redesign/home/HomeScreen.js:193` | react-native-a11y/has-valid-accessibility-ignores-invert-colors | Found an element which will be inverted. Add the accessibilityIgnoresInvertColors prop |
| 8 | `src/redesign/onboarding/OnboardingNavigator.js:69` | react-native-a11y/has-valid-accessibility-descriptors | Missing a11y props. Expected one of: accessibilityRole OR role OR BOTH accessibilityLabel + accessibilityHint OR BOTH accessibilityActions + onAccessibilityAction |

## Target warnings (27)

| Rule | File:line | Measured | What |
| --- | --- | --- | --- |
| 1 | `src/redesign/theme/contrastPairs.js:38` | 5.39:1 | target 7:1. textSecondary at 60 % on surface (text): Onboarding: done and next step labels; Create password footnote |
| 1 | `src/redesign/theme/contrastPairs.js:43` | 3.61:1 | target 4.5:1. textPlaceholder on surface (large): Home: zero balance "0.00" (48 px) |
| 1 | `src/redesign/theme/contrastPairs.js:45` | 4.89:1 | target 7:1. accent on surface + fillSubtle (text): Home: "See all" under the activity rows |
| 1 | `src/redesign/theme/contrastPairs.js:49` | 5.24:1 | target 7:1. surface on error (text): Account: danger button label |
| 1 | `src/redesign/theme/contrastPairs.js:50` | 5.24:1 | target 7:1. error on surface (text): All forms: error text under a field |
| 1 | `src/redesign/theme/contrastPairs.js:51` | 6.15:1 | target 7:1. error on surface + fillSubtle (text): Account: "Remove" row; refusal box |
| 1 | `src/redesign/theme/contrastPairs.js:57` | 5.78:1 | target 7:1. androidActive on androidBar (text): Android tab bar: selected label |
| 5 | `src/redesign/theme/tokens.js:67` | 14 | type.body: body text target is 16 or 17 |
| 5 | `src/redesign/theme/tokens.js:68` | 14 | type.bodyStrong: body text target is 16 or 17 |
| 5 | `src/redesign/theme/tokens.js:70` | 13 | type.bodySmall: body text target is 16 or 17 |
| 7 | `src/redesign/credentials/IdentityPill.js:30` | 13/16 | line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/money/CoinDetailScreen.js:237` | 13/16 | line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/money/CoinDetailScreen.js:238` | 13/16 | line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/money/CoinDetailScreen.js:243` | 12/15 | line height 1.25 x, target 1.5 x |
| 7 | `src/redesign/money/CoinDetailScreen.js:245` | 12/16 | line height 1.33 x, target 1.5 x |
| 7 | `src/redesign/money/MoneyDetailsScreen.js:122` | 13/16 | line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/money/MoneyScreen.js:82` | 12/16 | line height 1.33 x, target 1.5 x |
| 7 | `src/redesign/money/parts.js:386` | 13/16 | line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/money/parts.js:390` | 13/16 | line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:65` | 16/19 | type.label: line height 1.19 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:66` | 16/19 | type.bodyLarge: line height 1.19 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:67` | 14/18 | type.body: line height 1.29 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:68` | 14/18 | type.bodyStrong: line height 1.29 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:69` | 13/16 | type.labelSmall: line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:70` | 13/16 | type.bodySmall: line height 1.23 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:71` | 12/15 | type.caption: line height 1.25 x, target 1.5 x |
| 7 | `src/redesign/theme/tokens.js:72` | 10/12 | type.tab: line height 1.20 x, target 1.5 x |

## Round 2

Result of `corepack pnpm a11y` after the merge of `main` at 9b7cea61 into `accessibility`
(merge commit 96297775, 2026-12-14), before the round 2 corrections. `main` brought the credential
detail as a sheet, the shared iOS back button (`components/Layout.js` `SharedBack`), the transaction
sheet (`money/TxSheet.js`, Money > a coin > a transaction row), the copy button
(`components/CopyButton.js`) and the biometry cache.

### Failures with the round 1 gate (1)

| Rule | File:line | Measured | What |
| --- | --- | --- | --- |
| 4 | `src/redesign/components/CopyButton.js:23` | android 44 x 44 (needs 48) | touch area too small (size + hitSlop): transaction sheet copy buttons |

### Found by the checks added in round 2

The round 1 gate did not see these. Line numbers are those of the merge commit.

| Rule | File:line | Measured | What |
| --- | --- | --- | --- |
| 1 | `src/redesign/money/TxSheet.js:22,28,90,93,98` | colours not in the contrast table | transaction sheet: link `#6DB4FF`, `textSecondary` at 80 % on the sheet, `successSoft` amount, "Pending" and "Confirmed" badges. Added to the table: all pass AA (lowest: `#6DB4FF` on `surface`, 6.66:1, target warning) |
| 1 | `src/redesign/accounts/AccountTab.js:36` | `text` and `error` at 40 % | Account tab: disabled row. Not a failure (WCAG 1.4.3 exempts an inactive control); now written as `a11y-reason:` |
| 1 | `src/redesign/credentials/CredentialCard.js:205,209` | `#FFFFFFE6`, `#141414B3` | "Expired" / "Not verified" mark on the issuer's card colour: not computable; written as `a11y-reason:` (round 1 already lists card colours as a hand check) |
| 6 | 50 files in `src/redesign` | `Text` / `TextInput` from `react-native` | every redesign text had font scaling off through the app default (`patches/react-native+0.88.1.patch`) |

### Not visible to a tool (review)

| Rule | Where | Found |
| --- | --- | --- |
| 6 | `money/TxSheet.js` status badge | fixed `height: 30` around the "Pending" / "Confirmed" text |
| 3 | transaction sheet status | icon and word with the colour: right |
| 8 | transaction sheet rows, copy buttons | each fact is one element ("From, R..."); each copy button says what it copies, then "Copied ...": right |
| 11 | shared iOS back button | fades only (glass in place, icon cross-fade): right under Reduce Motion |
| 12 | credential detail (now a sheet), transaction sheet | the swipe down that closes has a single tap that does the same: the Close button (credential sheets), a tap outside the sheet and Android Back (transaction sheet): right |
