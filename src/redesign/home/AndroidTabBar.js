// Android tab bar: the Material 3 navigation bar in Valu colours (DESIGN.md, Platform: Android).
// Full width, attached to the bottom edge, its colour under the system navigation area, a small
// pill behind the selected icon, labels always shown. Material 3 values: bar 80 high, pill 64 x 32,
// icon 24, label 12 / 16. The bar is part of the layout: the content ends above it.
// A newly selected tab animates: the pill grows and the icon moves (AndroidTabIcon.js).
import React, {useState} from 'react';
import {Pressable, StyleSheet, View, useWindowDimensions} from 'react-native';
import {Text} from '../components/Text';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated from 'react-native-reanimated';
import {colors, fonts} from '../theme/tokens';
import AndroidTabIcon, {usePillStyle, usePopStyle, useTabMotion} from './AndroidTabIcon';
import {ANDROID_TAB_BAR_HEIGHT} from './tabBarMetrics';
import {AccountTile, useShownAccountName} from '../accounts/AccountUi';
import {accountInitial} from '../accounts/accountList';
import {useAccounts} from '../accounts/AccountsContext';

export default function AndroidTabBar({state, descriptors, navigation}) {
  const insets = useSafeAreaInsets();
  const accounts = useAccounts();
  const openName = useShownAccountName();
  // Five tabs: on a phone narrower than 400 dp "Credentials" needs 11 to show in full.
  const {width} = useWindowDimensions();
  const baseSize = width < 400 ? 11 : 12;
  const labels = state.routes.map(route => {
    const {options} = descriptors[route.key];
    return options.tabBarLabel ?? options.title ?? route.name;
  });
  // One label size for all five tabs at any text size (Android test, round 3b): the widest label,
  // measured at the system text size (up to 150 %), sets it. When that label is wider than its tab,
  // every label takes the size at which it fits, with LABEL_SIDE on each side. At the default size
  // every label fits, so nothing changes.
  const [widest, setWidest] = useState(0);
  // `widest` holds the label's sides (styles.label); only the text part scales.
  const room = width / Math.max(1, labels.length) - 2 * LABEL_SIDE;
  const text = widest - 2 * LABEL_SIDE;
  const fit = text > room ? room / text : 1;
  const labelSize = Math.floor(baseSize * fit * 4) / 4;
  return (
    <View style={[styles.bar, {paddingBottom: insets.bottom}]} accessibilityRole="tablist">
      {/* The labels at the full size, out of sight, to measure the widest. */}
      <View
        style={styles.measure}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onLayout={e => setWidest(Math.ceil(e.nativeEvent.layout.width))}>
        {labels.map(label => (
          // a11y-reason: measures the tab labels below (same size and cap); never shown.
          <Text key={label} style={[styles.label, {fontSize: baseSize}]} maxFontSizeMultiplier={1.5} numberOfLines={1} fixedLines>
            {label}
          </Text>
        ))}
      </View>
      {state.routes.map((route, index) => (
        <Tab
          key={route.key}
          route={route}
          focused={state.index === index}
          label={labels[index]}
          labelSize={labelSize}
          navigation={navigation}
          accounts={accounts}
          openName={openName}
        />
      ))}
    </View>
  );
}

// Room on each side of a tab label.
const LABEL_SIDE = 4;

// One tab. The motion of the pill and the icon is in AndroidTabIcon.js.
function Tab({route, focused, label, labelSize, navigation, accounts, openName}) {
  const motion = useTabMotion(focused);
  const pillStyle = usePillStyle(motion);
  const popStyle = usePopStyle(motion);
  const isAccount = route.name === 'Account';
  // Account: a long press opens "Select account" from any tab (Max, 2026-12-08).
  const onLongPress = isAccount ? () => accounts?.openSelect() : undefined;
  const onPress = () => {
    const event = navigation.emit({type: 'tabPress', target: route.key, canPreventDefault: true});
    if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
  };
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="tab"
      accessibilityState={{selected: focused}}
      accessibilityLabel={isAccount ? `${label}, ${openName ?? ''}` : label}
      accessibilityHint={isAccount ? 'Long press to select an account' : undefined}
      accessibilityActions={isAccount ? [{name: 'longpress', label: 'Select account'}] : undefined}
      onAccessibilityAction={isAccount ? e => e.nativeEvent.actionName === 'longpress' && onLongPress() : undefined}
      testID={`tab-${route.name}`}
      style={styles.item}>
      {/* The ripple stays inside the pill, as in Material 3. The inner pressable is out of the
          accessibility tree (TalkBack, 2026-12-14): a Pressable is focusable by default, and
          accessible={false} alone left one "Unlabelled" stop per tab and, on Account, the letter. The
          tab itself is the one stop. */}
      <View style={styles.pill}>
        <Animated.View style={[styles.pillFill, pillStyle]} />
        <Pressable
          onPress={onPress}
          onLongPress={onLongPress}
          android_ripple={{color: '#FFFFFF29', borderless: false}}
          style={styles.pillTouch}
          accessible={false}
          focusable={false}
          importantForAccessibility="no-hide-descendants">
          {isAccount ? (
            <Animated.View style={popStyle}>
              <AccountTile initial={accountInitial(openName)} size={24} active={focused} />
            </Animated.View>
          ) : (
            <AndroidTabIcon route={route.name} color={focused ? colors.androidActive : colors.text} motion={motion} selected={focused} />
          )}
        </Pressable>
      </View>
      {/* a11y-reason: the Material 3 navigation bar has a fixed height (80 dp, room for 150 %) and
          five tabs share its width (72 dp each on a 360 dp phone); the labels grow up to 150 % and
          all take the one size at which the widest ("Credentials") fits its tab (AndroidTabBar), so
          each stays whole on one line. TalkBack reads the full name. */}
      <Text
        style={[styles.label, {fontFamily: focused ? fonts.semibold : fonts.regular, fontSize: labelSize, color: focused ? colors.androidActive : colors.textSecondary}]}
        maxFontSizeMultiplier={1.5}
        numberOfLines={1}
        fixedLines>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // One step lighter than the page (#292929), no outline, no shadow.
  bar: {flexDirection: 'row', backgroundColor: colors.androidBar},
  item: {flex: 1, height: ANDROID_TAB_BAR_HEIGHT, alignItems: 'center', paddingTop: 12, gap: 4},
  pill: {width: 64, height: 32, borderRadius: 16, overflow: 'hidden'},
  // Explicit values: React Native 0.88 has no StyleSheet.absoluteFillObject (the pill had no size).
  pillFill: {position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderRadius: 16, backgroundColor: colors.androidActivePill},
  pillTouch: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  label: {fontFamily: fonts.semibold, lineHeight: 16, includeFontPadding: false, paddingHorizontal: LABEL_SIDE},
  // Out of sight; its width is the widest label (alignItems: each label at its own width).
  measure: {position: 'absolute', left: 0, top: 0, opacity: 0, alignItems: 'flex-start'},
});
