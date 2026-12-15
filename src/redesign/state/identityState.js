// What the user hid of the identity card on Home, per account. "Not now" (not started, not
// finished) lasts until the app starts again: in memory only. "Dismiss" of a final rejection is
// stored: that card does not come back. No personal data.
import AsyncStorage from '@react-native-async-storage/async-storage';
import {IDENTITY} from '../credentials/proofOfPersonhoodStatus';

const keyFor = accountHash => `valu.redesign.identity.${accountHash}`;
const STORED = [IDENTITY.REJECTED];

const hidden = new Map(); // accountHash -> Set of states hidden until the next start

export async function readIdentityDismissed(accountHash) {
  const states = [...(hidden.get(accountHash) ?? [])];
  try {
    const raw = await AsyncStorage.getItem(keyFor(accountHash));
    const stored = raw ? JSON.parse(raw)?.dismissed : null;
    if (Array.isArray(stored)) states.push(...stored.filter(s => STORED.includes(s)));
  } catch (e) {
    // A failed read shows the card again: never hides it by mistake.
  }
  return states;
}

export async function dismissIdentityCard(accountHash, state) {
  if (!accountHash) return;
  if (!STORED.includes(state)) {
    hidden.set(accountHash, new Set([...(hidden.get(accountHash) ?? []), state]));
    return;
  }
  try {
    await AsyncStorage.setItem(keyFor(accountHash), JSON.stringify({dismissed: [state]}));
  } catch (e) {
    hidden.set(accountHash, new Set([...(hidden.get(accountHash) ?? []), state]));
  }
}

// Tests: a new app start.
export const resetIdentityHidden = () => hidden.clear();
