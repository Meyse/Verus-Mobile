// The redesign switch and the small UI state the redesigned shell needs.
// The switch is a UI preference only, for one session. It never touches profiles, keys or passwords.
import {useSyncExternalStore} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'valu.redesign.enabled';
// Default on in the redesign branch.
export const REDESIGN_DEFAULT = true;

let state = {
  enabled: REDESIGN_DEFAULT,
  // True from the start of wallet creation until the user leaves R15 "Wallet ready".
  // It keeps the onboarding on screen while the new account signs in behind it.
  // In memory only: after an app restart the normal routing applies.
  holdOnboarding: false,
};
const listeners = new Set();

const emit = () => listeners.forEach(listener => listener());
const setState = patch => {
  state = {...state, ...patch};
  emit();
};
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// The app always starts in the new UI (Max, 2026-12-14). A choice for the old UI holds only until
// the app closes: it is not stored. A value stored by an earlier build is removed.
export const loadRedesignFlag = async () => {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    // Nothing to do: the stored value is not read.
  }
};

export const setRedesignEnabled = async enabled => {
  setState({enabled});
};

export const setHoldOnboarding = holdOnboarding => setState({holdOnboarding});
export const getRedesignState = () => state;

export const useRedesignEnabled = () => useSyncExternalStore(subscribe, () => state.enabled);
export const useHoldOnboarding = () => useSyncExternalStore(subscribe, () => state.holdOnboarding);
