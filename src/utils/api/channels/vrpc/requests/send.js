import {Buffer} from 'buffer';
import BigNumber from 'bignumber.js';
import {networks, Transaction, ECPair, smarttxs} from '@bitgo/utxo-lib';
import {REQUEST_TIMEOUT_MS} from '../../../../../../env/index';
import {requestPrivKey} from '../../../../auth/authBox';
import {VRPC} from '../../../../constants/intervalConstants';
import {satsToCoins} from '../../../../math';
import {
  clearAcceptedPayment,
  withPendingPayment,
} from '../../../../asyncStore/pendingPayments';
import VrpcProvider from '../../../../vrpc/vrpcInterface';
import {
  broadcastSignedTransaction,
  deriveRawTransactionId,
  findSignedTransaction,
  getErrorMessage,
  withRequestTimeout,
} from '../../../../vrpc/signedTransaction';
import {sendRawTransaction} from './sendRawTransaction';

const walletKey = channelId => {
  const [channel, source, systemId] = channelId.split('.');
  if (channel !== VRPC || !source || !systemId)
    throw new Error('Invalid VRPC payment wallet.');

  return `vrpc.${systemId}.${source}`;
};

const pendingError = (receipt, error, delegated = false) => {
  if (error?.code === 'SESSION_CHANGED') return error;

  const recovery = delegated
    ? 'Check the recorded app payment before taking further action.'
    : 'Return to the send form to check the saved payment.';

  const message = `${getErrorMessage(error)}\n\n${recovery} Transaction ID: ${
    receipt.txid
  }`;
  return Object.assign(new Error(message), {
    ambiguousBroadcast: true,
    localTxid: receipt.txid,
    txid: receipt.txid,
  });
};

const signPayment = async (coinObj, hex, inputs) => {
  let keyPair;
  try {
    const key = await requestPrivKey(coinObj.id, VRPC);
    keyPair = ECPair.fromWIF(key, networks.verus);
  } catch (e) {
    throw new Error(
      'Cannot spend transaction because user priv keys failed to decrypt.',
    );
  }

  const scripts = inputs.map(input => Buffer.from(input.script, 'hex'));
  const builder = smarttxs.getFundedTxBuilder(hex, networks.verus, scripts);

  for (let i = 0; i < builder.inputs.length; i++) {
    builder.sign(i, keyPair, null, Transaction.SIGHASH_ALL, inputs[i].satoshis);
  }

  return builder.build().toHex();
};

// The confirmation screen's amount and destination also identify the earlier
// payment when the wallet is reopened with a different transfer on screen.
const describePayment = (coinObj, params) => {
  const {output, names, toAddress, value, validation, fee, feeCurr} = params;
  if (!output) {
    const ticker = coinObj.display_ticker || coinObj.id;
    const transfer = `${value} ${ticker} to ${toAddress}`;

    return fee == null
      ? transfer
      : `${transfer}\nFee: ${fee} ${feeCurr || ticker}`;
  }

  const name = id => names?.get(id) || id;
  const coins = sats => satsToCoins(BigNumber(sats)).toString();
  const amount = coins(output.satoshis);
  const lines = [
    `${output.burn ? 'Burn ' : ''}${amount} ${name(output.currency)}`,
    `Destination: ${output.address.getAddressString()}`,
  ];

  if (output.convertto) lines.push(`Convert to: ${name(output.convertto)}`);
  if (output.via) lines.push(`Via: ${name(output.via)}`);
  if (output.exportto)
    lines.push(`Destination network: ${name(output.exportto)}`);

  // The confirmation may charge fees in several currencies.
  const fees = Object.entries(validation?.fees || {});
  if (fees.length) {
    const paid = fees.filter(([, sats]) => !BigNumber(sats).isZero());
    lines.push(
      `Fee: ${
        paid
          .map(([currency, sats]) => `${coins(sats)} ${name(currency)}`)
          .join(', ') || '0'
      }`,
    );
  }

  return lines.join('\n');
};

const relayPayment = async (
  receipt,
  paymentStore,
  {delegated, firstAttempt} = {},
) => {
  try {
    paymentStore.assertCurrent();
    await broadcastSignedTransaction(
      receipt,
      sendRawTransaction(receipt.systemId, receipt.rawTx),
      REQUEST_TIMEOUT_MS,
      paymentStore.assertCurrent,
    );
    if (!delegated) await clearAcceptedPayment(paymentStore, receipt.txid);
  } catch (error) {
    // A rejection of a retry says nothing about the first handoff. Only a
    // definite rejection of our first relay can retire an ordinary payment.
    if (firstAttempt && !delegated && error?.nodeRejected) {
      await paymentStore.clear(receipt.txid);
      throw error;
    }

    throw pendingError(receipt, error, delegated);
  }
};

const checkSavedPayment = async (receipt, systemId, paymentStore) => {
  const tx = Transaction.fromHex(receipt.rawTx, networks.verus);
  if (receipt.systemId !== systemId || tx.getId() !== receipt.txid) {
    throw new Error(
      'The saved payment does not match its wallet or transaction ID.',
    );
  }

  try {
    // Use the same endpoint for lookup, height and unspent-output evidence.
    const rpc = VrpcProvider.getEndpoint(systemId);
    const found = await findSignedTransaction(
      receipt,
      rpc.getRawTransaction(receipt.txid, 0),
    );
    paymentStore.assertCurrent();

    if (found) return 'accepted';

    if (!tx.expiryHeight) return 'pending';

    const info = await withRequestTimeout(
      rpc.getInfo(),
      REQUEST_TIMEOUT_MS,
      'Chain height lookup',
    );
    const tip = info?.result;
    if (
      info?.error ||
      tip?.chainid !== systemId ||
      !Number.isSafeInteger(tip.blocks)
    ) {
      throw new Error('Could not verify the payment network height.');
    }
    if (tip.blocks <= tx.expiryHeight) return 'pending';

    // A pruned node can miss an accepted payment. After expiry, at least one
    // original input must still be unspent before a new payment can be built.
    if (
      !Number.isSafeInteger(tip.longestchain) ||
      tip.blocks < tip.longestchain
    ) {
      throw new Error(
        'The payment node is still synchronizing. Check the saved payment again.',
      );
    }

    for (const input of tx.ins) {
      paymentStore.assertCurrent();
      const prevTxid = Buffer.from(input.hash).reverse().toString('hex');
      const prevout = await withRequestTimeout(
        rpc.getTxOut(prevTxid, input.index, true),
        REQUEST_TIMEOUT_MS,
        'Payment input lookup',
      );

      if (prevout?.error || !prevout?.result?.scriptPubKey?.hex) continue;

      // The node must have observed that unspent input on the post-expiry tip.
      const block = await withRequestTimeout(
        rpc.getBlockHash(tip.blocks),
        REQUEST_TIMEOUT_MS,
        'Payment input block lookup',
      );
      if (
        !block?.error &&
        /^[0-9a-f]{64}$/i.test(block?.result) &&
        block.result === prevout.result.bestblock
      )
        return 'expired';

      break;
    }

    throw new Error(
      'Could not verify whether the earlier payment spent its inputs.',
    );
  } catch (error) {
    throw pendingError(receipt, error);
  }
};

// Recovery starts before new form validation or funding. This also reaches
// payments that spent the last available input before the wallet was closed.
export const resolvePendingVrpcPayment = async (
  accountHash,
  channelId,
  confirmRetry,
) => {
  if (channelId?.split('.')[0] !== VRPC) return null;

  return withPendingPayment(
    accountHash,
    walletKey(channelId),
    async paymentStore => {
      const receipt = await paymentStore.read();
      if (!receipt) return null;

      const status = await checkSavedPayment(
        receipt,
        channelId.split('.')[2],
        paymentStore,
      );
      paymentStore.assertCurrent();

      if (status !== 'pending') {
        if (status === 'accepted')
          await clearAcceptedPayment(paymentStore, receipt.txid);
        else await paymentStore.clear(receipt.txid);

        return {receipt, status};
      }

      if (!(await confirmRetry(receipt))) return {receipt, status: 'canceled'};

      await relayPayment(receipt, paymentStore);
      return {receipt, status: 'accepted'};
    },
  );
};

export const sendCurrencyTransfer = async (
  coinObj,
  channelId,
  activeUser,
  params,
) => {
  try {
    const {hex, inputs, beforeSend} = params;
    const systemId = channelId.split('.')[2];

    return await withPendingPayment(
      activeUser.accountHash,
      walletKey(channelId),
      async paymentStore => {
        const previous = await paymentStore.read();

        // A receipt found after review belongs to an earlier handoff. Recovery
        // must finish on the form before a fresh transaction can be submitted.
        if (previous) {
          throw new Error(
            `Return to the send form to check the earlier payment. Transaction ID: ${previous.txid}`,
          );
        }

        const rawTx = await signPayment(coinObj, hex, inputs);
        const txid = deriveRawTransactionId(rawTx);
        const receipt = {systemId, rawTx, txid};

        // A delegated invoice stores these bytes with its one-shot grant before
        // returning. Its recovery must stay with that app and request.
        if (beforeSend) {
          await beforeSend({step: 'transfer', receipt});
        } else {
          await paymentStore.save({
            ...receipt,
            description: describePayment(coinObj, params),
          });
        }

        await relayPayment(receipt, paymentStore, {
          firstAttempt: true,
          delegated: Boolean(beforeSend),
        });
        return {err: false, result: {txid}};
      },
    );
  } catch (error) {
    if (error?.ambiguousBroadcast || error?.code === 'SESSION_CHANGED')
      throw error;

    return {
      err: true,
      result: error?.message || 'Payment failed before submission.',
    };
  }
};

export const send = (coinObj, activeUser, address, amount, params, channelId) =>
  sendCurrencyTransfer(coinObj, channelId, activeUser, {
    ...params,
    toAddress: params.toAddress || address,
    value: params.value ?? amount.toString(),
  });
