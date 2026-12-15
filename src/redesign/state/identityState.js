// The identity check memory of this phone, per account. No personal data.
// - Hidden cards: "Not now" (not started, not finished) lasts until the app starts again (memory
//   only); "Dismiss" of a final rejection is stored, so that card does not come back.
// - The SDK outcome of the last check, until the server state moves on from the state it had when
//   the SDK closed (memory only): the server can be behind for a while.
// Account hashes come from profile names: clearIdentityRecord (account removal, name reuse) drops
// both, so a new profile with an old name starts clean.
import AsyncStorage from '@react-native-async-storage/async-storage';

const keyFor = accountHash => `valu.redesign.identity.${accountHash}`;
// IDENTITY.REJECTED (credentials/proofOfPersonhoodStatus.js). Not imported: account cleanup loads
// this module, and that one loads the Valu service.
const STORED = ['rejected'];

const hidden = new Map(); // accountHash -> Set of states hidden until the next start
const outcomes = new Map(); // accountHash -> {server, state}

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

// The SDK outcome `state` while the server says `server`. Same state: nothing to keep.
export const rememberOutcome = (accountHash, server, state) => {
  if (!accountHash) return;
  if (state === server) outcomes.delete(accountHash);
  else outcomes.set(accountHash, {server, state});
};

// The state to show for a server state: the kept SDK outcome until the server moves on.
export const withOutcome = (accountHash, server) => {
  const kept = outcomes.get(accountHash);
  if (!kept) return server;
  if (kept.server !== server) {
    outcomes.delete(accountHash);
    return server;
  }
  return kept.state;
};

// Account removed, or its name used for a new profile. Throws on a failed delete (the caller's
// cleanup stops before a wallet is made).
export async function clearIdentityRecord(accountHash) {
  hidden.delete(accountHash);
  outcomes.delete(accountHash);
  if ((await AsyncStorage.getItem(keyFor(accountHash))) != null) await AsyncStorage.removeItem(keyFor(accountHash));
}

// Tests: a new app start.
export const resetIdentityHidden = () => {
  hidden.clear();
  outcomes.clear();
};
