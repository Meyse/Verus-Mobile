import store from '../../store';
import {modifyServiceStoredDataForUser} from '../../actions/actions/services/dispatchers/services';
import {captureSessionScope, sessionScopeIsCurrent} from '../../actions/actions/updates/sessionRequests';

const activePayments = new Set();

const hasSignedTransaction = receipt =>
  typeof receipt?.txid === 'string' && receipt.txid.length > 0 &&
  typeof receipt.rawTx === 'string' && receipt.rawTx.length > 0;

// Keep signed bytes in the profile's encrypted service storage. Reading through
// the same queue as writes also works before the Redux cache has been restored.
const paymentStore = (accountHash, walletKey) => {
  const scope = captureSessionScope(store.getState(), accountHash);

  const assertCurrent = () => {
    const state = store.getState();
    if (!accountHash || state.authentication.signedIn === false || !sessionScopeIsCurrent(state, scope)) {
      throw Object.assign(new Error('The active payment wallet changed.'), {code: 'SESSION_CHANGED'});
    }
  };

  assertCurrent();

  const update = change => modifyServiceStoredDataForUser(current => {
    // Corrupt storage must never look like an empty wallet ready to pay again.
    if (!current || typeof current !== 'object' || Array.isArray(current) ||
        (current[walletKey] !== undefined && !hasSignedTransaction(current[walletKey]))) {
      throw new Error('Unable to read saved payments for this wallet.');
    }

    return change(current);
  }, 'pending_payments', accountHash, scope);

  return {
    assertCurrent,

    read: async () => {
      const receipts = await update(current => current);
      return receipts[walletKey] ?? null;
    },

    save: async receipt => {
      if (!hasSignedTransaction(receipt)) throw new Error('The signed payment is incomplete.');

      await update(current => {
        const previous = current[walletKey];

        // A retry can record new status only for the exact bytes saved before relay.
        if (previous != null && (previous.txid !== receipt.txid || previous.rawTx !== receipt.rawTx)) {
          throw new Error('Resolve the previous payment before starting another.');
        }

        return {...current, [walletKey]: receipt};
      });
    },

    clear: txid => update(current => {
      if (current[walletKey] == null) return current;
      if (current[walletKey].txid !== txid) throw new Error('The saved payment changed.');

      const remaining = {...current};
      delete remaining[walletKey];
      return remaining;
    }),
  };
};

export const clearAcceptedPayment = async (journal, txid) => {
  try {
    await journal.clear(txid);
  } catch (_) {
    // The network accepted this payment. A failed cleanup leaves its receipt
    // available for the next reconciliation, so still report the accepted txid.
    journal.assertCurrent();
  }
};

export const withPendingPayment = async (accountHash, walletKey, operation) => {
  const key = JSON.stringify([accountHash, walletKey]);

  // Reject overlapping confirmations. Queuing a second tap could start another
  // payment immediately after the first one succeeds and clears its receipt.
  if (activePayments.has(key)) {
    throw Object.assign(new Error('A payment is already in progress for this wallet.'), {
      code: 'PAYMENT_IN_PROGRESS',
    });
  }

  activePayments.add(key);
  try {
    return await operation(paymentStore(accountHash, walletKey));
  } finally {
    activePayments.delete(key);
  }
};
