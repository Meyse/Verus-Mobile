// The identity check (Sumsub, native SDK) for the onboarding step, the Home card and the Identity
// check screen: the state of the check (proofOfPersonhoodStatus.js), the SDK launch with the
// session guard and the offline check, and the error sheet. The check is free: no purchase, no
// old-UI hand-off.
import {useCallback, useEffect, useRef, useState} from 'react';
import {AccessibilityInfo} from 'react-native';
import {useStore} from 'react-redux';
import ValuProvider from '../../utils/services/ValuProvider';
import {SUMSUB_OUTCOME, isSumsubOffline, launchSumsubSdk} from '../../utils/sumsub/sumsubSdk';
import {useAfterDismiss} from '../components/useAfterDismiss';
import {IDENTITY, loadIdentityStatus, stateAfterOutcome} from './proofOfPersonhoodStatus';

// Fixed texts only: never an SDK or server message, a token or a URL.
export const CHECK_ERRORS = Object.freeze({
  offline: {title: 'No internet connection', body: 'Check your connection and try again.'},
  // Also "Payment not received" (payment switch on) and a server without the token route: there is
  // no purchase and no other way in the new UI.
  start: {title: 'The identity check could not start', body: 'Check your connection and try again.'},
});

// The SDK outcome of the last check on this phone, per account, until the server state moves on
// from the state it had when the SDK closed: {[accountHash]: {server, state}}. In memory only.
const outcomes = new Map();

export const resetIdentityCheckMemory = () => outcomes.clear();

const withOutcome = (accountHash, server) => {
  const kept = outcomes.get(accountHash);
  if (!kept) return server;
  if (kept.server !== server) {
    outcomes.delete(accountHash);
    return server;
  }
  return kept.state;
};

// Spoken once when the state changes while the screen is open (no colour-only status: the title
// says the state too).
const SPOKEN = {
  [IDENTITY.STARTED]: 'Identity check not finished',
  [IDENTITY.IN_REVIEW]: 'Identity check in review',
  [IDENTITY.ON_HOLD]: 'Identity check in review',
  [IDENTITY.RETRY]: 'Check your ID again',
  [IDENTITY.REJECTED]: 'We could not verify your identity',
  [IDENTITY.APPROVED]: 'Identity verified',
};

// navigation: the screen's navigation (the session guard checks that it still has focus).
// canLaunch (optional): false when the SDK screens must not open any more (the user went on).
export function useIdentityCheck({navigation, canLaunch} = {}) {
  const store = useStore();
  // status: {state, reasonCode} or null before the first read.
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  // The error sheet keeps its text while it closes.
  const [sheet, setSheet] = useState(null); // {title, body}
  const [sheetOpen, setSheetOpen] = useState(false);
  const after = useAfterDismiss();
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const accountOf = useCallback(() => store.getState().authentication.activeAccount?.accountHash ?? null, [store]);
  // The account and the session when an action began.
  const sessionOf = useCallback(() => {
    const auth = store.getState().authentication;
    return `${auth.signedIn ? 1 : 0}:${auth.activeAccount?.accountHash}:${auth.sessionEpoch || 0}`;
  }, [store]);
  const stillHere = useCallback(
    session =>
      alive.current && navigation?.isFocused?.() !== false && canLaunch?.() !== false && sessionOf() === session,
    [canLaunch, navigation, sessionOf],
  );

  // Each read has a number; only the latest read changes the state (an older read that ends later
  // would bring back an old state).
  const readId = useRef(0);
  const lastRead = useRef(0);
  // minGap: skip the read when the last one is newer than this (ms). Resolves to the state, or null.
  const reload = useCallback(
    async ({minGap = 0} = {}) => {
      if (minGap && Date.now() - lastRead.current < minGap) return null;
      lastRead.current = Date.now();
      const id = ++readId.current;
      const session = sessionOf();
      const account = accountOf();
      try {
        const next = await loadIdentityStatus();
        if (!alive.current || id !== readId.current || sessionOf() !== session) return null;
        const shown = {...next, state: withOutcome(account, next.state)};
        setStatus(shown);
        setLoadError(false);
        return shown;
      } catch (e) {
        if (alive.current && id === readId.current) setLoadError(true);
        return null;
      }
    },
    [accountOf, sessionOf],
  );
  // A read in flight ends without changing the state (screen leaves focus).
  const cancelReads = useCallback(() => {
    readId.current += 1;
  }, []);

  const showError = useCallback(error => {
    setSheet(error);
    setSheetOpen(true);
  }, []);

  // Opens the SDK screens. Resolves to the new state, or null when the check did not open.
  // A second tap before the button shows busy does not open a second check.
  const busyRef = useRef(false);
  const setBusyBoth = useCallback(value => {
    busyRef.current = value;
    setBusy(value);
  }, []);
  const verify = useCallback(async () => {
    if (busyRef.current) return null;
    setBusyBoth(true);
    const session = sessionOf();
    const account = accountOf();
    const before = status?.state ?? IDENTITY.NOT_STARTED;
    let result;
    try {
      // The user left (back, "Do it later") while the token loads: the SDK screens do not open.
      result = await launchSumsubSdk(ValuProvider.getSumsubSdkToken, {}, {shouldLaunch: () => stillHere(session)});
    } catch (error) {
      if (!alive.current) return null;
      setBusyBoth(false);
      showError(isSumsubOffline(error) ? CHECK_ERRORS.offline : CHECK_ERRORS.start);
      return null;
    }
    if (!alive.current) return null;
    if (sessionOf() !== session) {
      setBusyBoth(false);
      return null;
    }
    if (result.outcome === SUMSUB_OUTCOME.ERROR) {
      setBusyBoth(false);
      // result.message is a fixed text of sumsubSdk.js (never the SDK's errorMsg).
      showError({title: CHECK_ERRORS.start.title, body: result.message || CHECK_ERRORS.start.body});
      return null;
    }
    // Read the server again now the SDK screens are closed; the SDK outcome counts until the
    // server state moves on.
    let server = before;
    try {
      server = (await loadIdentityStatus()).state;
    } catch (e) {
      // Offline after the check: the SDK outcome shows.
    }
    if (!alive.current) return null;
    if (sessionOf() !== session) {
      setBusyBoth(false);
      return null;
    }
    const state = stateAfterOutcome(server, result);
    if (state !== server && account) outcomes.set(account, {server, state});
    readId.current += 1;
    lastRead.current = Date.now();
    setStatus(s => ({reasonCode: s?.reasonCode ?? null, state}));
    setBusyBoth(false);
    return state;
  }, [accountOf, sessionOf, setBusyBoth, showError, status, stillHere]);

  // The screen reader hears a new state once.
  const spoken = useRef(null);
  const state = status?.state ?? null;
  useEffect(() => {
    if (!state) return;
    if (spoken.current && spoken.current !== state && SPOKEN[state]) {
      AccessibilityInfo.announceForAccessibility?.(SPOKEN[state]);
    }
    spoken.current = state;
  }, [state]);

  // The sheet closes first; the check opens again once it is gone (iOS drops a screen presented
  // while a sheet is still leaving, and the SDK presents its own screen).
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const retry = useCallback(() => {
    setSheetOpen(false);
    after.after('identity-error', () => verify());
  }, [after, verify]);

  // Props for the error Sheet (S10).
  const sheetProps = {
    visible: sheetOpen,
    onClose: closeSheet,
    onDismiss: () => after.dismissed('identity-error'),
    title: sheet?.title ?? CHECK_ERRORS.start.title,
    body: sheet?.body,
    buttons: [
      {label: 'Try again', variant: 'accent', onPress: retry, testID: 'identity-error-retry'},
      {label: 'Close', onPress: closeSheet, testID: 'identity-error-close'},
    ],
    testID: 'identity-error-sheet',
  };

  return {status, state, loadError, busy, reload, cancelReads, verify, sheetProps};
}
