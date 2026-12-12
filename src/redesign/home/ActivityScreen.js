// "See all" of the Home Activity card: every activity row, newest first. The Figma file has no
// frame for this page; it uses the Home card and the page form of the credential detail.
// route.params.rows: the rows Home made (ActivityList.js).
import React from 'react';
import {ScrollView, StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {BACK_SIZE, TopBar, useTopBarTop} from '../components/Layout';
import {colors, type} from '../theme/tokens';
import ActivityList from './ActivityList';

export default function ActivityScreen({navigation, route}) {
  const insets = useSafeAreaInsets();
  const top = useTopBarTop();
  const rows = route.params?.rows ?? [];
  // The back button sits where every pushed page has it (TopBar); the title keeps its place.
  return (
    <View style={[styles.root, {paddingTop: top + BACK_SIZE + 4}]} testID="activity-screen">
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
      <TopBar onBack={() => navigation.goBack()} backTestID="activity-back" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: colors.surface},
  content: {paddingHorizontal: 16, paddingTop: 24, gap: 16},
  title: {color: colors.text, paddingHorizontal: 4},
});
