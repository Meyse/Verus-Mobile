// The accepted credentials and passes of the open account, decrypted from the attestation store
// (state.attestation holds the encrypted text). Read again whenever that text changes.
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useSelector, useStore} from 'react-redux';
import {ATTESTATIONS_PROVISIONED} from '../../utils/constants/attestations';
import {isExpired} from './credentialFormat';
import {listCredentials} from './credentialStore';

// The last read, kept in memory for this session only, so a screen or sheet that opens later (the
// credential view from Home) shows the cards in its first frame instead of a spinner while the same
// text decrypts again. It holds the items of one store text of one account in one session, and it is
// dropped when the session ends (lock or sign-out).
let lastRead = null; // {encrypted, accountHash, sessionEpoch, items}
let dropOnSignOut = null;

function keepRead(store, scope, encrypted, items) {
  // A read that ends after a lock, an account switch or a store change keeps nothing: the decrypted
  // items stay in memory only for the session and the store text they were read in.
  const state = store.getState();
  const auth = state.authentication;
  if (
    !auth.signedIn ||
    auth.activeAccount?.accountHash !== scope.accountHash ||
    (auth.sessionEpoch || 0) !== scope.sessionEpoch ||
    state.attestation?.[ATTESTATIONS_PROVISIONED] !== encrypted
  ) {
    return;
  }
  lastRead = {...scope, encrypted, items};
  if (dropOnSignOut) return;
  dropOnSignOut = store.subscribe(() => {
    if (lastRead && !store.getState().authentication.signedIn) lastRead = null;
  });
}

// The kept items of this store text, account and session, with `expired` checked again now (a card
// can expire between the read and the open of the sheet).
function readFor(scope, encrypted) {
  if (
    !lastRead ||
    lastRead.encrypted !== encrypted ||
    lastRead.accountHash !== scope.accountHash ||
    lastRead.sessionEpoch !== scope.sessionEpoch
  ) {
    return null;
  }
  const now = new Date();
  return lastRead.items.map(item => {
    const expired = isExpired(item.card, now);
    return expired === item.expired ? item : {...item, expired};
  });
}

export function useStoredCredentials() {
  const encrypted = useSelector(state => state.attestation?.[ATTESTATIONS_PROVISIONED]);
  const signedIn = useSelector(state => state.authentication.signedIn);
  const accountHash = useSelector(state => state.authentication.activeAccount?.accountHash);
  const sessionEpoch = useSelector(state => state.authentication.sessionEpoch || 0);
  const reduxStore = useStore();
  // `source`: the encrypted text the state was read from.
  const [state, setState] = useState(() => {
    const items = signedIn && encrypted != null ? readFor({accountHash, sessionEpoch}, encrypted) : null;
    return items
      ? {loaded: true, items, error: false, source: encrypted}
      : {loaded: false, items: [], error: false, source: undefined};
  });
  // Raised by retry(): the same store text is read again (after a read that failed).
  const [attempt, setAttempt] = useState(0);
  // The first state came from the last read of this same text: no second decrypt, which would only
  // render the same cards again while the sheet slides in.
  const fromLastRead = useRef(state.loaded);
  useEffect(() => {
    let alive = true;
    if (!signedIn) return undefined;
    if (fromLastRead.current) {
      fromLastRead.current = false;
      return undefined;
    }
    if (encrypted == null) {
      setState({loaded: true, items: [], error: false, source: encrypted});
      return undefined;
    }
    (async () => {
      try {
        const {requestAttestationData} = require('../../utils/auth/authBox');
        const data = await requestAttestationData(ATTESTATIONS_PROVISIONED);
        const items = listCredentials(data);
        keepRead(reduxStore, {accountHash, sessionEpoch}, encrypted, items);
        if (alive) setState({loaded: true, items, error: false, source: encrypted});
      } catch (e) {
        if (alive) setState({loaded: true, items: [], error: true, source: encrypted});
      }
    })();
    return () => {
      alive = false;
    };
  }, [encrypted, signedIn, attempt, accountHash, sessionEpoch, reduxStore]);
  // `current`: the state is of the encrypted text in the store now (false while a new text decrypts).
  const current = state.source === encrypted;
  // retry: reads the store again; `loaded` is false until that read ends.
  const retry = useCallback(() => {
    setState(s => ({...s, loaded: false}));
    setAttempt(a => a + 1);
  }, []);
  return useMemo(() => ({...state, current, retry}), [state, current, retry]);
}
