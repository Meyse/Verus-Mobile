// The identity check row on Home (design A3): one row built as the Activity row (ActivityList.js:
// 40 px leading tile, title, one status line, chevron) in its own card, with the pass-card graphic
// as the tile. One tap opens the identity sheet. Screen readers: one element, the title and the
// status line, hint "Opens details", role button.
import React from 'react';
import {Pressable, StyleSheet, View} from 'react-native';
import {SvgXml} from 'react-native-svg';
import {Text} from '../components/Text';
import {RIPPLE, pressedStyle, rippleClip} from '../components/press';
import {colors, radius, type} from '../theme/tokens';
import {HOME_SVG} from './homeArt';
import PassFan from '../credentials/PassFan';
import {identityRowLabel} from '../credentials/identityRow';

// row: identityRowFor(...). loadError: S9 (the badge).
export default function IdentityRow({row, loadError, onPress, testID = 'home-identity-row'}) {
  return (
    <View style={styles.card}>
      <Pressable
        testID={testID}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={identityRowLabel(row)}
        accessibilityHint="Opens details"
        android_ripple={RIPPLE}
        style={({pressed}) => [rippleClip, styles.row, pressedStyle(pressed, {opacity: 0.7})]}>
        <View style={styles.tileSlot}>
          <PassFan state={row.state} loadError={loadError} size="tile" testID={`${testID}-art`} />
        </View>
        <View style={styles.text}>
          <View style={styles.titleRow}>
            <Text style={[type.label, styles.title]} numberOfLines={1}>
              {row.title}
            </Text>
            <View style={styles.chevron}>
              <SvgXml xml={HOME_SVG.rowChevron} />
            </View>
          </View>
          <Text style={[type.bodySmall, styles.muted]}>{row.line}</Text>
        </View>
      </Pressable>
    </View>
  );
}

// The Activity row measures (ActivityList.js); the card has the row radius on all sides, so the
// ripple is cut to it.
const styles = StyleSheet.create({
  card: {marginTop: 33, marginHorizontal: 16, borderRadius: radius.lg, backgroundColor: colors.fillSubtle, overflow: 'hidden'},
  row: {flexDirection: 'row', gap: 16, paddingTop: 16, paddingHorizontal: 16},
  tileSlot: {paddingBottom: 16},
  text: {flex: 1, paddingBottom: 16, gap: 4},
  titleRow: {flexDirection: 'row', justifyContent: 'space-between', gap: 8, minHeight: 24},
  title: {flex: 1, color: colors.text},
  chevron: {width: 16, height: 24, paddingTop: 2, alignItems: 'flex-end'},
  muted: {color: colors.textSecondary, opacity: 0.8},
});
