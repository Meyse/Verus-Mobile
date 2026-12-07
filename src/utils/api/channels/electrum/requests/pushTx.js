import {
  ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
  getBlockInfo,
  getMerkleRoot,
  getOneTransactionList,
  postElectrum,
} from '../callCreators'
import { getUnspentFormatted } from './getUnspent';
import { getOneTransaction } from './getTransaction';
import { maxSpendBalance, satsToCoins, coinsToSats, truncateDecimal } from '../../../../math'
import coinSelect from 'coinselect';
import { buildSignedTx } from '../../../../crypto/buildTx'
import { ELECTRUM } from '../../../../constants/intervalConstants';
import BigNumber from 'bignumber.js';
import { address, networks, Transaction } from 'bitgo-utxo-lib';
import { requestPrivKey } from '../../../../auth/authBox';
import { clearAcceptedPayment, withPendingPayment } from '../../../../asyncStore/pendingPayments';
import { isNodeTransactionRejection } from '../../../../errors';
import { REQUEST_TIMEOUT_MS } from '../../../../../../env/index';
import { Buffer } from 'safe-buffer';
import {
  DEFAULT_MAX_FEE_RATE_PER_BYTE,
  assertAndUseVerifiedInputValues,
  assertFeeWithinLimits,
  assertSanePotentialTransactionFee,
  estimateLegacyTransactionByteSize,
} from '../transactionFee';
import {
  getParsedTransactionId,
  parseAndVerifyRawTransaction,
  parseRawTransaction,
} from '../transactionId';

export const ELECTRUM_BROADCAST_REJECTED_CODE =
  "ELECTRUM_BROADCAST_REJECTED";
export const ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS = 30000;

const isTransactionId = value =>
  typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);

const paymentNetwork = coinObj => networks[coinObj.id.toLowerCase()] ?? networks.default;

const withElectrumPayment = async (coinObj, activeUser, operation) => {
  const address = activeUser?.keys?.[coinObj.id]?.[ELECTRUM]?.addresses?.[0];
  if (!address) throw new Error('The transaction source address is missing.');

  try {
    return await withPendingPayment(activeUser.accountHash, `electrum.${coinObj.id}.${address}`, operation);
  } catch (error) {
    if (error.code === 'PAYMENT_IN_PROGRESS') {
      throw createPendingSendError(null, error.message);
    }

    throw error;
  }
};

const createPendingSendError = (
  pendingSend,
  message =
    'A transaction for this wallet still has an unresolved broadcast status. Only its exact signed transaction can be retried.',
) => {
  const error = new Error(message);

  error.code = ELECTRUM_AMBIGUOUS_BROADCAST_CODE;
  error.ambiguousBroadcast = true;
  error.pendingTraditionalSend = true;
  error.localTxid = pendingSend?.txid;
  return error;
};

const broadcastErrorResult = ({
  ambiguous,
  code,
  message,
  response,
  localTxid,
  serverTxid,
}) => ({
  err: true,
  ambiguous,
  ambiguousBroadcast: ambiguous,
  code,
  localTxid,
  serverTxid,
  result: {
    message,
    response,
    localTxid,
    serverTxid,
  },
});

const withReconciliationTimeout = (request, timeoutMs) => {
  let timeoutId;
  const timeoutPromise = new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('Electrum transaction reconciliation timed out.'));
    }, timeoutMs);
  });

  return Promise.race([Promise.resolve(request), timeoutPromise]).finally(() => {
    clearTimeout(timeoutId);
  });
};

const waitForPropagation = delayMs =>
  new Promise(resolve => setTimeout(resolve, delayMs));

const notifyReconciliationStatus = (onReconciliationStatus, status) => {
  if (typeof onReconciliationStatus !== 'function') return;

  try {
    onReconciliationStatus(status);
  } catch (_) {
    // Loading copy must never change transaction reconciliation semantics.
  }
};

const normalizeReconciliationOptions = options => {
  if (typeof options === 'number') {
    return {requestTimeoutMs: options};
  }

  return options != null && typeof options === 'object' ? options : {};
};

export const reconcileElectrumBroadcast = async (
  coinObj,
  localTxid,
  network,
  options = {},
) => {
  const {
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
    propagationDelayMs = ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS,
    wait = waitForPropagation,
    onReconciliationStatus,
  } = normalizeReconciliationOptions(options);

  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) return false;
  if (!Number.isFinite(propagationDelayMs) || propagationDelayMs < 0) return false;
  if (typeof wait !== 'function') return false;

  try {
    // A response can be lost after one backend accepts the transaction while
    // the backend selected for reconciliation has not indexed it yet.
    notifyReconciliationStatus(onReconciliationStatus, {
      phase: 'waiting',
      delayMs: propagationDelayMs,
      txid: localTxid,
      coinId: coinObj.id,
    });

    if (propagationDelayMs > 0) await wait(propagationDelayMs);

    notifyReconciliationStatus(onReconciliationStatus, {
      phase: 'checking',
      delayMs: propagationDelayMs,
      txid: localTxid,
      coinId: coinObj.id,
    });

    const response = await withReconciliationTimeout(
      getOneTransaction(coinObj, localTxid),
      requestTimeoutMs,
    );

    if (typeof response?.result !== 'string') return false;

    parseAndVerifyRawTransaction(response.result, localTxid, network);
    return true;
  } catch (_) {
    return false;
  }
};

const reconciledBroadcastResult = localTxid => ({
  err: false,
  reconciled: true,
  result: {
    txid: localTxid,
    params: {reconciled: true},
  },
});

export const pushTx = async (
  coinObj,
  _rawtx,
  reconciliationOptions = {},
  beforeDispatch,
) => {
  const callType = 'pushtx'
  let serverList = coinObj.electrum_endpoints
  let data = { rawtx: _rawtx }
  const network = paymentNetwork(coinObj);
  let localTxid;

  try {
    localTxid = getParsedTransactionId(parseRawTransaction(_rawtx, network));
  } catch (error) {
    return broadcastErrorResult({
      ambiguous: false,
      code: ELECTRUM_BROADCAST_REJECTED_CODE,
      message: error?.message || 'Unable to parse the signed transaction.',
    });
  }

  const resolveAmbiguousBroadcast = async ({message, response, serverTxid}) => {
    const reconciled = await reconcileElectrumBroadcast(
      coinObj,
      localTxid,
      network,
      reconciliationOptions,
    );

    if (reconciled) return reconciledBroadcastResult(localTxid);

    return broadcastErrorResult({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      message,
      response,
      localTxid,
      serverTxid,
    });
  };

  try {
    const response = await postElectrum(
      serverList, callType, data, undefined, REQUEST_TIMEOUT_MS, beforeDispatch,
    );
    const resultLooksLikeServerError =
      response?.result != null &&
      typeof response.result === "object" &&
      (response.result.code != null || response.result.message != null);

    if (
      response?.error != null ||
      response?.msg === "error" ||
      resultLooksLikeServerError
    ) {
      const responseError = response.error || response.result;
      const message =
        responseError?.message ||
        (typeof responseError === "string"
          ? responseError
          : "The Electrum proxy returned an unclear broadcast response.");

      // Only a node's decode or validation rejection proves the first relay
      // failed. Proxies also return error envelopes for lost responses.
      if ((response.error != null && response.result != null) || !isNodeTransactionRejection(responseError)) {
        return resolveAmbiguousBroadcast({message, response});
      }

      return broadcastErrorResult({
        ambiguous: false,
        code: responseError.code,
        message,
        response,
        localTxid,
      });
    }

    if (!isTransactionId(response?.result)) {
      return resolveAmbiguousBroadcast({
        message:
          "Transaction broadcast status is unknown because the Electrum proxy returned no valid transaction ID. Do not resend until you check transaction history.",
        response,
      });
    }

    if (response.result.toLowerCase() !== localTxid) {
      return resolveAmbiguousBroadcast({
        message:
          "Transaction broadcast status is unknown because the Electrum proxy returned a different transaction ID. Do not resend until you check transaction history.",
        response,
        serverTxid: response.result,
      });
    }

    return {
      err: false,
      result: {
        txid: localTxid,
        params: {},
      },
    };
  } catch (error) {
    if (error?.requestDispatched !== false) {
      return resolveAmbiguousBroadcast({
        message:
          "Transaction broadcast status is unknown because the Electrum response was lost. Do not resend until you check transaction history.",
      });
    }

    return broadcastErrorResult({
      ambiguous: false,
      code: error?.code || ELECTRUM_BROADCAST_REJECTED_CODE,
      message: error?.message || "Unable to broadcast transaction.",
      localTxid,
    });
  }
}

export const txPreflight = (
  coinObj,
  activeUser,
  outputAddress,
  value,
  params,
  signTx = false
) => {
  let {defaultFee, network, verifyMerkle} = params;
  value = BigNumber(truncateDecimal(coinsToSats(value), coinObj.decimals));

  return new Promise((resolve, reject) => {
    getUnspentFormatted(coinObj, activeUser, verifyMerkle)
      .then(async (res) => {
        let utxoList = res.utxoList;
        let unshieldedFunds = res.unshieldedFunds;

        if (utxoList && utxoList.length) {
          let totalInterest = 0;
          let interestClaimThreshold = 200;
          let utxoVerified = true;
          let changeAddress;
          let feePerByte = 0;
          let btcFees = false;
          let feeTakenFromAmount = false;
          let amountSubmitted = value;

          if (
            typeof defaultFee === "object" &&
            defaultFee != null &&
            defaultFee.feePerByte != null
          ) {
            //BTC Fee style detected, changing fee unit to fee per byte and
            //feeding value into coinselect
            feePerByte = Number(defaultFee.feePerByte);

            if (!Number.isFinite(feePerByte) || feePerByte <= 0) {
              throw new Error("Invalid transaction fee rate.");
            }

            defaultFee = BigNumber(0);
            btcFees = true;
          }

          if (
            activeUser.keys[coinObj.id] != null &&
            activeUser.keys[coinObj.id].electrum != null &&
            activeUser.keys[coinObj.id].electrum.addresses.length > 0
          ) {
            changeAddress = activeUser.keys[coinObj.id].electrum.addresses[0];
          } else {
            throw new Error(
              "Error, " +
                activeUser.id +
                " user keys for active coin " +
                coinObj.display_ticker +
                " not found!"
            );
          }

          const utxoListFormatted = assertAndUseVerifiedInputValues(utxoList);

          const _maxSpendBalance = maxSpendBalance(utxoListFormatted);

          let targets = [
            {
              address: outputAddress,
              value: value,
            },
          ];

          //If a no fee per byte is passed, the default transaction fee is used
          if (feePerByte === 0) {
            //if transaction value is more than what is spendable with fee included, subtract fee from amount
            //else, add fee to amount to take fee from wallet
            if (value.isGreaterThan(_maxSpendBalance.minus(defaultFee))) {
              amountSubmitted = value;
              value = _maxSpendBalance.minus(defaultFee);
              targets[0].value = _maxSpendBalance;

              feeTakenFromAmount = true;
            } else {
              targets[0].value = targets[0].value.plus(defaultFee);
            }
          }

          targets[0].value = targets[0].value.toNumber();

          let { inputs, outputs, fee } = coinSelect(
            utxoListFormatted,
            targets,
            feePerByte
          );

          if (!outputs) {
            amountSubmitted = value;
            value = value.minus(BigNumber(fee));
            targets[0].value = value.toNumber();
            feeTakenFromAmount = true;

            let secondRun = coinSelect(utxoListFormatted, targets, feePerByte);
            inputs = secondRun.inputs;
            outputs = secondRun.outputs;
            fee = secondRun.fee;
          }

          if (!outputs) {
            throw new Error(
              "Insufficient funds. Failed to calculate acceptable transaction amount with fee of " +
                satsToCoins(BigNumber(fee ? fee : defaultFee)) +
                "."
            );
          }

          if (!fee) {
            outputs[0].value = BigNumber(outputs[0].value)
              .minus(defaultFee)
              .toNumber();
          }

          let _change = 0;

          if (outputs && outputs.length === 2) {
            _change = outputs[1].value;
          }

          // check if any outputs are unverified
          if (inputs && inputs.length) {
            for (let i = 0; i < inputs.length; i++) {
              if (!inputs[i].verifiedMerkle) {
                utxoVerified = false;
                break;
              }
            }

            for (let i = 0; i < inputs.length; i++) {
              if (Number(inputs[i].interestSats) > interestClaimThreshold) {
                totalInterest += Number(inputs[i].interestSats);
              }
            }
          }

          if (value.isGreaterThan(_maxSpendBalance)) {
            const successObj = {
              err: true,
              result:
                `Spend value is too large. Max available amount is ${satsToCoins(
                  _maxSpendBalance
                ).toString()}.` +
                (unshieldedFunds.isGreaterThan(BigNumber(0))
                  ? `\n\nThis is most likely due to the fact that you have ${satsToCoins(
                      unshieldedFunds
                    ).toString()} ${coinObj.id}
          in unshielded funds received from mining in your wallet. Please unshield through a native client prior to sending through Verus Mobile`
                  : null),
            };

            resolve(successObj);
          } else {
            // account for KMD interest
            if (
              (network.coin === "komodo" || network.coin === "kmd") &&
              totalInterest > 0
            ) {
              // account for extra vout
              // const _feeOverhead = outputs.length === 1 ? estimateTxSize(0, 1) * feeRate : 0;
              const _feeOverhead = 0;

              if (__DEV__) {
                console.log(
                  `max interest to claim ${totalInterest} (${
                    totalInterest * 0.00000001
                  })`
                );
                console.log(`estimated fee overhead ${_feeOverhead}`);
                console.log(
                  `current change amount ${_change} (${
                    _change * 0.00000001
                  }), boosted change amount ${
                    _change + (totalInterest - _feeOverhead)
                  } (${
                    (_change + (totalInterest - _feeOverhead)) * 0.00000001
                  })`
                );
              }

              if (_maxSpendBalance.isEqualTo(value)) {
                _change = Math.abs(totalInterest) - _change - _feeOverhead;

                if (outputAddress === changeAddress) {
                  value = value.plus(BigNumber(_change));
                  _change = 0;
                  if (__DEV__) {
                    console.log(
                      `send to self ${outputAddress} = ${changeAddress}`
                    );
                    console.log(
                      `send to self old val ${value}, new val ${
                        value + _change
                      }`
                    );
                  }
                }
              } else {
                _change = _change + (Math.abs(totalInterest) - _feeOverhead);
              }
            }

            if (!inputs && !outputs) {
              const successObj = {
                err: true,
                result: "Can't find best fit utxo. Try lower amount.",
              };

              resolve(successObj);
            } else {
              const plannedFee = btcFees ? fee : defaultFee;
              const claimedInterest =
                network.coin === "komodo" || network.coin === "kmd"
                  ? totalInterest
                  : 0;
              const calculatedFee = assertSanePotentialTransactionFee(
                inputs,
                value,
                _change,
                plannedFee,
                claimedInterest,
              );
              const maxFeeRatePerByte =
                coinObj.max_fee_rate_per_byte == null
                  ? DEFAULT_MAX_FEE_RATE_PER_BYTE
                  : coinObj.max_fee_rate_per_byte;
              const maxAbsoluteFee = btcFees ? null : coinObj.fee;
              const estimatedTransactionSize = estimateLegacyTransactionByteSize(
                inputs.length,
                _change > 0 ? 2 : 1,
              );

              assertFeeWithinLimits(calculatedFee, estimatedTransactionSize, {
                maxAbsoluteFee,
                maxFeeRatePerByte,
              });

              let _rawtx;

              // The preflight router passes its channel ID in this argument.
              // Only final submission may unlock the key and sign.
              if (signTx === true) {
                if (
                  params.toAddress !== outputAddress ||
                  params.fromAddress !== changeAddress ||
                  !satsToCoins(value).isEqualTo(params.value) ||
                  !satsToCoins(calculatedFee).isEqualTo(params.fee)
                ) {
                  throw new Error("The Electrum payment or fee changed. Review the transaction again.");
                }

                _rawtx = buildSignedTx(
                  outputAddress,
                  changeAddress,
                  await requestPrivKey(coinObj.id, ELECTRUM),
                  network,
                  inputs,
                  _change,
                  value.toNumber(),
                  maxFeeRatePerByte
                );

                const signedTransaction = Transaction.fromHex(_rawtx, network);
                // Check the recipient and change in the actual bytes before broadcast.
                const expectedOutputs = [{recipient: outputAddress, amount: value.toNumber()}];
                if (_change > 0) expectedOutputs.push({recipient: changeAddress, amount: _change});

                if (
                  signedTransaction.outs.length !== expectedOutputs.length ||
                  expectedOutputs.some(({recipient, amount}, index) => {
                    const output = signedTransaction.outs[index];
                    const expectedScript = address.toOutputScript(recipient, network);
                    return output.value !== amount || !expectedScript.equals(Buffer.from(output.script));
                  })
                ) {
                  throw new Error("The signed outputs do not match the reviewed Electrum payment.");
                }

                assertFeeWithinLimits(
                  calculatedFee,
                  signedTransaction.byteLength(),
                  {maxAbsoluteFee, maxFeeRatePerByte},
                );
              }
              
              const successObj = {
                err: false,
                result: {
                  fee: satsToCoins(calculatedFee).toString(),
                  value: satsToCoins(value).toString(),
                  toAddress: outputAddress,
                  fromAddress: changeAddress,
                  amountSubmitted: satsToCoins(amountSubmitted).toString(),
                  memo: null,
                  params: {
                    utxoSet: inputs,
                    change: _change,
                    inputs,
                    outputs,
                    feeTakenFromAmount,
                    network,
                    rawtx: _rawtx,
                    utxoVerified,
                    unshieldedFunds,
                  },
                },
              };

              resolve(successObj);
            }
          }
        } else {
          resolve({
            err: true,
            result:
              `No spendable funds found.` +
              (unshieldedFunds.isGreaterThan(BigNumber(0))
                ? `\n\nThis is most likely due to the fact that you have ${satsToCoins(
                    unshieldedFunds
                  ).toString()} ${coinObj.display_ticker}
        in unshielded funds received from mining in your wallet. Please unshield through a native client prior to sending through Verus Mobile`
                : null),
          });
        }
      })
      .catch((e) => {
        reject(e);
      });
  });
};

const relayPayment = async (coinObj, journal, payment, reconciliationOptions, retry = false) => {
  journal.assertCurrent();
  const result = await pushTx(coinObj, payment.rawTx, reconciliationOptions, journal.assertCurrent);

  if (result.err) {
    // A rejection on a retry cannot disprove acceptance of the original broadcast.
    if (retry || result.ambiguousBroadcast) {
      const message = result.ambiguousBroadcast ? result.result.message :
        'The exact rebroadcast was rejected. The original broadcast status is still unknown.';
      const error = createPendingSendError(payment, message);
      error.result = result;
      throw error;
    }

    await journal.clear(payment.txid);
    throw Object.assign(new Error(result.result.message), {
      code: result.code, ambiguousBroadcast: false, localTxid: payment.txid, result,
    });
  }

  await clearAcceptedPayment(journal, payment.txid);
  return result;
};

// A rejected retry alone cannot retire a receipt. Look for an actual double
// spend in the wallet's recent history and verify it against an independent header.
const confirmedConflict = async (coinObj, activeUser, original, network) => {
  const history = await getOneTransactionList(coinObj, activeUser);
  const originalTxid = getParsedTransactionId(original);

  for (const {raw, height} of history.result) {
    if (!Number.isSafeInteger(height) || height <= 0) continue;

    const candidate = parseRawTransaction(raw, network);
    const txid = getParsedTransactionId(candidate);
    if (txid === originalTxid) continue;

    const sharesInput = candidate.ins.some(input =>
      original.ins.some(other =>
        input.index === other.index && Buffer.from(input.hash).equals(Buffer.from(other.hash)),
      ),
    );
    if (!sharesInput) continue;

    const proof = await getMerkleRoot(coinObj, txid, height);
    const proofHost = proof?.electrumUsed?.ip?.toLowerCase();
    if (
      !proofHost || proof.result?.height !== height ||
      !Number.isSafeInteger(proof.result.index) || proof.result.index < 1 ||
      !isTransactionId(proof.result.root)
    ) continue;

    // A cached header could belong to an old fork. Ask another host for its
    // current header before releasing the receipt that prevents duplicate sends.
    const header = await getBlockInfo(coinObj, height, proofHost, false);
    if (Number(header?.blockHeight) >= height && header.result?.merkle_root === proof.result.root) {
      return txid;
    }
  }

  return null;
};

export const resolvePendingElectrumPayment = (coinObj, activeUser, confirmRetry) =>
  withElectrumPayment(coinObj, activeUser, async journal => {
    const receipt = await journal.read();
    if (!receipt) return null;

    // Check an earlier broadcast immediately. The normal propagation delay still
    // applies if an explicitly approved rebroadcast loses its response.
    const network = paymentNetwork(coinObj);
    const original = parseAndVerifyRawTransaction(receipt.rawTx, receipt.txid, network);
    const accepted = await reconcileElectrumBroadcast(coinObj, receipt.txid, network, {propagationDelayMs: 0});
    journal.assertCurrent();

    if (accepted) {
      await clearAcceptedPayment(journal, receipt.txid);
    } else {
      if (!(await confirmRetry(receipt))) return {receipt, status: 'canceled'};

      try {
        await relayPayment(coinObj, journal, receipt, undefined, true);
      } catch (error) {
        // A node response can identify a conflict. An offline lookup, incomplete
        // history, or invalid proof must leave the original receipt recoverable.
        if (error.result?.ambiguous !== false || typeof error.result.code !== 'number') throw error;

        const conflictingTxid = await confirmedConflict(coinObj, activeUser, original, network).catch(() => null);
        if (!conflictingTxid) throw error;

        await journal.clear(receipt.txid);
        return {receipt, status: 'conflicted', conflictingTxid};
      }
    }

    return {receipt, status: 'accepted'};
  });

export const sendRawTx = async (
  coinObj,
  activeUser,
  outputAddress,
  value,
  params,
  channelIdOrReconciliationOptions,
  explicitReconciliationOptions,
) => {
  const {
    network,
    reconciliationOptions: paramsReconciliationOptions,
    memo,
  } = params;
  // send() reserves the sixth argument for channelId. Direct callers and older
  // tests passed reconciliation options there, so continue accepting both
  // forms while preferring an explicit seventh argument when provided.
  let reconciliationOptions = paramsReconciliationOptions;

  if (explicitReconciliationOptions != null) {
    reconciliationOptions = explicitReconciliationOptions;
  } else if (
    channelIdOrReconciliationOptions != null &&
    typeof channelIdOrReconciliationOptions !== 'string'
  ) {
    reconciliationOptions = channelIdOrReconciliationOptions;
  }

  return withElectrumPayment(coinObj, activeUser, async journal => {
    const previous = await journal.read();

    // Even identical invoices can be separate payments. Resolve old receipts in
    // the dedicated recovery flow before allowing a fresh confirmation through.
    if (previous) {
      throw createPendingSendError(previous, 'Open the send form to check the earlier payment.');
    }

    if (!BigNumber(value).isEqualTo(params.value)) {
      throw new Error('The Electrum payment amount changed. Review the transaction again.');
    }

    const preflight = await txPreflight(
      coinObj, activeUser, outputAddress, BigNumber(params.amountSubmitted ?? value), params, true,
    );

    if (preflight.err) {
      const message = typeof preflight.result === 'string' ? preflight.result : 'Transaction preflight failed.';
      throw Object.assign(new Error(message), {result: preflight});
    }

    const reviewed = preflight.result;
    const rawTx = reviewed.params.rawtx;
    const payment = {
      txid: getParsedTransactionId(parseRawTransaction(rawTx, network)),
      rawTx,
      description: `${reviewed.value} ${coinObj.display_ticker} to ${outputAddress} (fee ${reviewed.fee} ${coinObj.display_ticker})`,
    };

    // Persist the signed bytes before the first network handoff.
    await journal.save(payment);
    const sent = await relayPayment(coinObj, journal, payment, reconciliationOptions);

    return {
      ...sent,
      result: {
        ...sent.result,
        toAddress: outputAddress,
        fromAddress: reviewed.fromAddress,
        value: reviewed.value,
        fee: reviewed.fee,
        memo: memo ?? null,
        utxoCrossChecked: reviewed.params.utxoVerified,
      },
    };
  });
};
