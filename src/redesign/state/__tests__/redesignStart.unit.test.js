// The app always starts in the new UI, also when an earlier build stored the old UI choice.
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getRedesignState, loadRedesignFlag, setRedesignEnabled} from '../redesignState';

it('starts in the new UI when an earlier build stored the old UI choice', async () => {
  await AsyncStorage.setItem('valu.redesign.enabled', 'false');
  await loadRedesignFlag();
  expect(getRedesignState().enabled).toBe(true);
  expect(await AsyncStorage.getItem('valu.redesign.enabled')).toBeNull();
});

it('does not store a switch to the old UI', async () => {
  await setRedesignEnabled(false);
  expect(getRedesignState().enabled).toBe(false);
  expect(await AsyncStorage.getItem('valu.redesign.enabled')).toBeNull();
  await setRedesignEnabled(true);
});
