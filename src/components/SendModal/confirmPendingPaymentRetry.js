import {Alert} from 'react-native';
import {resolvePendingElectrumPayment} from '../../utils/api/channels/electrum/requests/pushTx';
import {resolvePendingVrpcPayment} from '../../utils/api/channels/vrpc/requests/send';

// Consent applies to the earlier signed payment shown here, including when a
// different payment is open on the form after restarting the wallet.
export const confirmPendingPaymentRetry = receipt => new Promise(resolve => {
  Alert.alert(
    'Retry saved payment?',
    `${receipt.description}\n\nTransaction ID: ${receipt.txid}\n\nRetry sends the previously signed transaction.`,
    [
      {text: 'Cancel', style: 'cancel', onPress: () => resolve(false)},
      {text: 'Retry saved payment', onPress: () => resolve(true)},
    ],
    {cancelable: true, onDismiss: () => resolve(false)},
  );
});

const showPendingPaymentResult = resolved => {
  if (!resolved) return false;

  const {receipt, status} = resolved;
  const messages = {
    accepted: 'The network accepted the earlier payment.',
    expired: 'The earlier payment expired with an unspent input. You may review a new payment.',
    conflicted: `A confirmed transaction spent an input of the saved payment. Check whether it paid the recipient before sending again.\n\nConfirmed transaction ID: ${resolved.conflictingTxid}`,
  };

  if (status !== 'canceled') {
    Alert.alert('Saved payment', `${messages[status]}\n\n${receipt.description}\n\nTransaction ID: ${receipt.txid}`);
  }

  return true;
};

export const reviewPendingVrpcPayment = async (accountHash, channelId) =>
  showPendingPaymentResult(await resolvePendingVrpcPayment(accountHash, channelId, confirmPendingPaymentRetry));

export const reviewPendingElectrumPayment = async (coinObj, activeUser) =>
  showPendingPaymentResult(await resolvePendingElectrumPayment(coinObj, activeUser, confirmPendingPaymentRetry));
