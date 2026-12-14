// What getSupportedBiometryType() said last (src/utils/keychain/keychain.js), kept for this run of
// the app, so a screen that shows the Face ID row has it in its first frame. The value is read at
// unlock (ReturningUser) and again in the background when a screen that shows it gets focus and
// when the app comes back to the foreground, so a change in the OS settings shows without a restart.
// Only a UI hint: an action that needs biometry asks the OS again (refreshBiometry) before it runs.
import {useEffect, useSyncExternalStore} from 'react';
import {AppState} from 'react-native';
import {getSupportedBiometryType} from '../../utils/keychain/keychain';

let cached = null; // null: never read in this run
let pending = null;
const listeners = new Set();
let appStateSub = null;

const sameValue = (a, b) => a?.biometry === b?.biometry && a?.display_name === b?.display_name;

const set = value => {
  if (cached !== null && sameValue(cached, value)) return;
  cached = value;
  listeners.forEach(l => l());
};

export const peekBiometry = () => cached;

// Asks the OS now. One read at a time; resolves to the new value. A failed read counts as "no
// biometry", as the screens did before.
export function refreshBiometry(read = getSupportedBiometryType) {
  if (!pending) {
    pending = Promise.resolve()
      .then(read)
      .catch(() => ({biometry: false}))
      .then(value => {
        pending = null;
        set(value ?? {biometry: false});
        return cached;
      });
  }
  return pending;
}

const subscribe = listener => {
  listeners.add(listener);
  // Back from the OS settings: read again.
  if (!appStateSub && AppState?.addEventListener) {
    appStateSub = AppState.addEventListener('change', s => {
      if (s === 'active') refreshBiometry();
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && appStateSub) {
      appStateSub.remove?.();
      appStateSub = null;
    }
  };
};

// The cached value (null only before the first read ever ends), read again when the screen mounts
// and each time it gets focus (navigation: the screen's navigation prop).
export function useBiometry(navigation) {
  const value = useSyncExternalStore(subscribe, peekBiometry);
  useEffect(() => {
    refreshBiometry();
    return navigation?.addListener?.('focus', () => refreshBiometry());
  }, [navigation]);
  return value;
}

// Which accounts keep their own password (names, [] for none), the second value that picks the
// body line of the Face ID row. It needs the open session, so it is read after unlock and kept
// here with the list of accounts it was read for; a different list is "not known".
let keptCached = null; // {key, names}
let keptPending = null;
let keptTask = null;
const keptListeners = new Set();

export const peekKept = key => (keptCached && keptCached.key === key ? keptCached.names : null);

export const clearKept = () => {
  keptTask?.cancel?.();
  keptTask = null;
  if (!keptCached) return;
  keptCached = null;
  keptListeners.forEach(l => l());
};

// read: () => Promise<names[]>. A failed read keeps what is cached and rejects.
export function refreshKept(key, read) {
  if (keptPending?.key === key) return keptPending.promise;
  const entry = {key};
  entry.promise = Promise.resolve()
    .then(read)
    .then(names => {
      if (keptPending === entry) keptPending = null;
      if (!Array.isArray(names)) return null;
      const same = keptCached && keptCached.key === key && JSON.stringify(keptCached.names) === JSON.stringify(names);
      if (!same) {
        keptCached = {key, names};
        keptListeners.forEach(l => l());
      }
      return names;
    })
    .catch(e => {
      if (keptPending === entry) keptPending = null;
      throw e;
    });
  keptPending = entry;
  return entry.promise;
}

// The read opens every key and is slow, so the unlock path never waits for it: it only schedules it.
// Returns at once; the read starts on idle after the move to Home (its first frames)
// and a short idle delay. A read that has not ended when Security opens leaves the screen as on a
// first run (neutral line, then the value). A failed read is dropped (Security reads again on open).
export const KEPT_READ_DELAY_MS = 1500;
export function scheduleKeptRead(key, read) {
  keptTask?.cancel?.();
  let timer = null;
  let idle = null;
  const start = () => {
    timer = setTimeout(() => {
      keptTask = null;
      refreshKept(key, read).catch(() => {});
    }, KEPT_READ_DELAY_MS);
  };
  // InteractionManager is gone in React Native 0.88: the idle callback is the same moment.
  if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(start, {timeout: 5000});
  else timer = setTimeout(start, 0);
  keptTask = {
    cancel: () => {
      if (idle != null && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle);
      if (timer) clearTimeout(timer);
    },
  };
}

export function useKept(key) {
  return useSyncExternalStore(
    l => (keptListeners.add(l), () => keptListeners.delete(l)),
    () => peekKept(key),
  );
}

export const __resetBiometryForTests = () => {
  keptCached = null;
  keptTask?.cancel?.();
  keptTask = null;
  keptPending = null;
  keptListeners.clear();
  cached = null;
  pending = null;
  listeners.clear();
  appStateSub = null;
};
