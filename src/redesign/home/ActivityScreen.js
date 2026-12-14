// "See all" of the Home Activity card: every activity row, newest first. The Figma file has no
// frame for this page; it uses the Home card and the page form of the credential detail.
// route.params.rows: the rows Home made (ActivityList.js).
import React from 'react';
import {Platform, ScrollView, StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {BackButton, useTopBarTop} from '../components/Layout';
import {colors, type} from '../theme/tokens';
import ActivityList from './ActivityList';

export default function ActivityScreen({navigation, route}) {
  const insets = useSafeAreaInsets();
  const top = useTopBarTop();
  const rows = route.params?.rows ?? [];
  // iOS: the back button is where every pushed page has it (TopBar, the fixed glass button above
  // the stack); the title keeps its place.
  const paddingTop = Platform.OS === 'ios' ? top : insets.top + 12;
  return (
    <View style={[styles.root, {paddingTop}]} testID="activity-screen">
      <View style={styles.top}>
        <BackButton onPress={() => navigation.goBack()} testID="activity-back" />
      </View>
      <ScrollView contentContainerStyle={[styles.content, {paddingBottom: insets.bottom + 32}]}>
        <Text style={[type.title, styles.title]} accessibilityRole="header">
          Activity
        </Text>
        <ActivityList
          rows={rows}
          testID="activity-row"
          onOpen={row => navigation.navigate('RedesignCredentialDetail', {id: row.id})}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.surface},
  top: Platform.OS === 'ios' ? {paddingHorizontal: 20, paddingBottom: 4} : {paddingHorizontal: 16, minHeight: 48, justifyContent: 'center'},
  content: {paddingHorizontal: 16, paddingTop: 24, gap: 16},
  title: {color: colors.text, paddingHorizontal: 4},
});
