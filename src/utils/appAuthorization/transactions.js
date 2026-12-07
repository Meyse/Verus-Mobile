import {ContentMultiMap} from 'verus-typescript-primitives';
import {ECPair, Transaction, networks} from '@bitgo/utxo-lib';
import {normalizeIdentityKeyID} from 'verusid-ts-client';

import store from '../../store';
import {getIdentity} from '../api/channels/verusid/requests/getIdentity';
import {getBlock, getTransaction} from '../api/channels/vrpc/callCreators';
import {
  getUpdatableIdentity,
  createUpdateIdentityTxWithUtxos,
} from '../api/channels/verusid/requests/updateIdentity';
import {getSpendableUtxos} from '../api/channels/vrpc/requests/getAddressUtxos';
import {buildModifiedIdentity} from '../identityManagement/identityDefinition';
import {assertIdentityFundingSource} from '../identityManagement/identityFunds';
import {
  captureIdentityUpdateContext,
  getIdentityUpdateLockContext,
  submitReviewedIdentityUpdate,
} from '../identityUpdate/verifiedSubmission';
import {
  broadcastPendingTransactions,
  createPendingBroadcast,
} from '../spendableKey/durableBroadcast';
import {CoinDirectory} from '../CoinData/CoinDirectory';
import VrpcProvider from '../vrpc/vrpcInterface';
import {requestPrivKey} from '../auth/authBox';
import {
  confirmVerifiedClaimFees,
  verifiedClaimFees,
} from '../spendableKey/reviewFees';
import {
  walletAuthorizationKeys,
  withIndependentIdentitySigningKeys,
} from './controls';
import {
  assertAuthorizationContext,
  captureAuthorizationContext,
  getAuthorizationJob,
  updateAuthorizationJob,
} from './jobs';
import {AUTHORIZATION_STATUS, GRANT_RECEIPT_KEY} from './constants';
import {authorizationFee, prepareAuthorizationGiftFunding} from './funding';

export const AUTHORIZATION_MIN_CONFIRMATIONS = 1;

/** Share exact, verified fees with the review screen without exposing raw plans. */
export const confirmAuthorizationFees = async (
  transactions,
  details,
  context,
) => {
  assertAuthorizationContext(context);

  const currencyName = currency => {
    try {
      const coin = CoinDirectory.getBasicCoinObj(currency);
      return coin.display_ticker || coin.id;
    } catch (_) {
      return currency;
    }
  };

  const allocation = details.giftAllocation;
  const fundingDescription = allocation
    ? '\n\nGift funds after fees:\n' +
      [
        `${allocation.reserve.coins} ${currencyName(
          allocation.currency,
        )} reserved at ${allocation.reserve.identityID} for removing access.`,
        ...allocation.storage.map(
          item =>
            `${item.coins} ${currencyName(allocation.currency)} to ${
              item.identityID
            } for app storage.`,
        ),
      ].join('\n')
    : '';

  const approved = context.confirmFees
    ? await context.confirmFees({
        type: details.type,
        identityID: details.identityID,
        systemID: details.systemID,
        transactionCount: transactions.length,
        ...(details.paidFromGift ? {paidFromGift: true} : {}),
        ...(details.giftAllocation
          ? {giftAllocation: details.giftAllocation}
          : {}),
        fees: verifiedClaimFees(transactions).map(fee => ({
          ...fee,
          ticker: currencyName(fee.currency),
        })),
      })
    : await confirmVerifiedClaimFees({transactions}, currencyName, {
        title: 'Confirm network fee',
        actionLabel: 'Continue',
        description:
          (details.paidFromGift
            ? 'This single transaction transfers the gift, sets up shared storage, and records app access. Its network fee is paid from the gift funds.'
            : 'This verified network fee will be paid from your wallet or selected identity funds.') +
          fundingDescription,
      });

  // A screen can disappear or switch wallets while its fee review is open.
  assertAuthorizationContext(context);
  return approved === true;
};

const rpcResult = response => {
  if (response?.error || response?.result == null)
    throw new Error(
      response?.error?.message || 'Unable to verify chain state.',
    );

  return response.result;
};

// Confirm the exact saved transaction in the endpoint's active chain.
// A mempool acknowledgement alone cannot establish inclusion.
export const getAuthorizationTransactionStatus = async (
  receipt,
  options,
  {checkExpiry = false} = {},
) => {
  const context = captureAuthorizationContext(options);
  assertAuthorizationContext(context);
  if (!receipt?.systemId || !receipt.txid)
    throw new Error('The saved authorization transaction is incomplete.');

  const coin = CoinDirectory.getBasicCoinObj(receipt.systemId);
  if (coin?.system_id !== receipt.systemId || !coin.vrpc_endpoints?.[0]) {
    throw new Error(
      'The saved authorization transaction belongs to an unsupported network.',
    );
  }

  VrpcProvider.initEndpoint(receipt.systemId, coin.vrpc_endpoints[0]);
  const response = await getTransaction(receipt.systemId, receipt.txid, 1);
  assertAuthorizationContext(context);

  if (response?.error?.code === -5) {
    if (checkExpiry && receipt.rawTx) {
      const signed = Transaction.fromHex(receipt.rawTx, networks.verus);
      if (signed.getId() !== receipt.txid)
        throw new Error('The saved transaction does not match its receipt.');

      const tip = await getIdentityUpdateLockContext(
        captureIdentityUpdateContext({...context, systemId: receipt.systemId}),
      );
      if (
        signed.expiryHeight > 0 &&
        tip.nextBlockHeight > signed.expiryHeight
      ) {
        // Check absence again after reading the tip. The transaction could
        // have been mined in its last valid block between the two reads.
        const status = await getAuthorizationTransactionStatus(
          receipt,
          context,
        );
        return status === 'missing' ? 'expired' : status;
      }
    }
    return 'missing';
  }

  const transaction = rpcResult(response);
  if (
    !Number.isSafeInteger(transaction.confirmations) ||
    transaction.confirmations < AUTHORIZATION_MIN_CONFIRMATIONS
  )
    return 'pending';

  if (
    transaction.txid !== receipt.txid ||
    Transaction.fromHex(transaction.hex, networks.verus).getId() !==
      receipt.txid ||
    (receipt.rawTx != null && transaction.hex !== receipt.rawTx) ||
    !transaction.blockhash
  ) {
    throw new Error(
      'The confirmed transaction does not match the saved authorization update.',
    );
  }

  const block = rpcResult(
    await getBlock(receipt.systemId, transaction.blockhash, 1),
  );
  assertAuthorizationContext(context);
  if (
    block.hash !== transaction.blockhash ||
    !Number.isSafeInteger(block.height) ||
    block.height < 1 ||
    !Number.isSafeInteger(block.confirmations) ||
    block.confirmations < AUTHORIZATION_MIN_CONFIRMATIONS ||
    !block.tx?.includes(receipt.txid)
  )
    return 'pending';

  // A reorganization can leave the block available by hash. Look up its
  // height independently to confirm that the block is still active.
  const active = rpcResult(
    await getBlock(receipt.systemId, String(block.height), 1),
  );
  assertAuthorizationContext(context);
  const confirmed =
    active.hash === transaction.blockhash &&
    active.height === block.height &&
    Number.isSafeInteger(active.confirmations) &&
    active.confirmations >= AUTHORIZATION_MIN_CONFIRMATIONS;
  return confirmed ? 'confirmed' : 'pending';
};

export const confirmAuthorizationTransaction = async (receipt, options) =>
  (await getAuthorizationTransactionStatus(receipt, options)) === 'confirmed';

/** Shared durable writer for combined authorization and access removals. */
export const submitAuthorizationIdentityUpdate = async (
  jobId,
  options,
  requestContext,
) => {
  const context = captureAuthorizationContext(requestContext);
  const {
    identityID,
    systemID,
    contentmultimap,
    changes,
    receiptKey,
    beforeSend,
  } = options;
  if (!receiptKey)
    throw new Error('An authorization update needs a stable receipt key.');

  let job = await getAuthorizationJob(jobId, context);
  const coin = CoinDirectory.getBasicCoinObj(systemID);
  if (!coin?.vrpc_endpoints?.[0])
    throw new Error('Unsupported authorization identity chain.');
  VrpcProvider.initEndpoint(systemID, coin.vrpc_endpoints[0]);
  if (job.systemId && systemID !== job.systemId) {
    const remote = VrpcProvider.getVerusIdInterface(systemID).interface;
    const info = rpcResult(await remote.getInfo());
    assertAuthorizationContext(context);
    if (info.chainid !== systemID)
      throw new Error('The endpoint is on a different storage system.');
  }

  const identityContext = captureIdentityUpdateContext({
    sessionScope: context.sessionScope,
    signal: context.signal,
    systemId: systemID,
    assertActive: () => assertAuthorizationContext(context),
  });

  // Chain and policy reads can outlast the signed deadline. Both submission
  // paths call this synchronously after their final read, just before the RPC.
  const assertCanBroadcast = () => {
    assertAuthorizationContext(context);
    if (
      job.kind !== 'removal' &&
      (!Number.isSafeInteger(job.expiryTime) ||
        Date.now() >= job.expiryTime * 1000)
    )
      throw new Error('The authorization request has expired.');
  };

  // A deposit can arrive during signing, persistence or final input checks.
  // Read wallet-selected storage once more immediately before either handoff.
  const checkStorageFunds =
    receiptKey === GRANT_RECEIPT_KEY || receiptKey === `storage-${systemID}`
      ? async () => {
          if (job.storageBindings?.length) {
            const {assertStorageEmptyBeforeBroadcast} = require('./plan');
            await assertStorageEmptyBeforeBroadcast(job, systemID, context);
          }
        }
      : undefined;

  // Verify monetary inputs against the payer independently of the address
  // index. Gift change is distributed to the recipients approved in review.
  const checkFundingSource = (built, expectedChange) => {
    let payer = built.fundingApproval?.changeAddress;
    if (
      !payer ||
      !built.utxos?.length ||
      (expectedChange && payer !== expectedChange)
    ) {
      throw new Error(
        'The update does not match the reviewed funding source and change address.',
      );
    }

    if (options.sweepFunding) {
      const donor = ECPair.fromWIF(options.donorKeys[0], networks.verus);
      payer = donor.getAddress();

      const walletKeys = walletAuthorizationKeys(
        store.getState().authentication.activeAccount,
        !!coin.testnet,
      );
      const donorKeyID = normalizeIdentityKeyID(payer);
      if (walletKeys.some(key => key.keyID === donorKeyID)) {
        throw new Error(
          'A wallet-owned address cannot fund an authorization as a gift.',
        );
      }
    }

    return assertIdentityFundingSource(built, systemID, payer);
  };

  const saved = job.transactions?.[receiptKey];
  let expiredRemoval;
  const persist = async receipt => {
    // Keep the first attempted handoff time. A later acknowledgement can
    // arrive after the signed request expires.
    const admittedAt =
      (job.transactions?.[receiptKey]?.txid === receipt.txid &&
        job.transactions[receiptKey].admittedAt) ||
      receipt.admittedAt ||
      (receipt.broadcastAttempted ? Date.now() : undefined);
    const savedReceipt = {...receipt, ...(admittedAt ? {admittedAt} : {})};

    job = await updateAuthorizationJob(
      jobId,
      current => ({
        ...current,
        // Save reviewed authorization data with the first signed receipt. Fee
        // review stays read-only, and a crash can never leave a signed receipt
        // without the plan needed to validate its eventual handoff.
        ...(!current.transactions?.[receiptKey] ? options.jobChanges : {}),
        transactions: {
          ...current.transactions,
          // Keep the expired receipt until the replacement has been reviewed,
          // signed and durably recorded in the same write.
          ...(expiredRemoval
            ? {[`expired-${expiredRemoval.txid}`]: expiredRemoval}
            : {}),
          [receiptKey]: savedReceipt,
        },
        ...(receiptKey === GRANT_RECEIPT_KEY && receipt.status === 'submitted'
          ? {
              grantConfirmed: false,
              status:
                current.status === AUTHORIZATION_STATUS.CANCELLED ||
                current.status === AUTHORIZATION_STATUS.COMPLETE
                  ? current.status
                  : AUTHORIZATION_STATUS.WAITING_FOR_GRANT,
            }
          : {}),
      }),
      context,
    );
  };

  // Build a replacement removal only after the old transaction has expired
  // and a second lookup has confirmed its absence.
  if (saved) {
    if (saved.systemId !== systemID)
      throw new Error('The saved transaction belongs to a different system.');
    const status = await getAuthorizationTransactionStatus(saved, context, {
      checkExpiry: job.kind === 'removal',
    });
    if (status === 'confirmed') return saved;
    if (!saved.rawTx) {
      throw new Error(
        'The completed authorization transaction is no longer confirmed. Review current app access before submitting another update.',
      );
    }
    if (saved.status === 'submitted' && status === 'pending') return saved;
    if (status === 'expired') expiredRemoval = saved;
  }

  if (saved && !expiredRemoval) {
    // A transaction can disappear after a successful handoff. Its exact bytes
    // must pass the durable writer's lookup and admission checks before retry.
    const retained =
      saved.status === 'submitted' ? {...saved, status: 'prepared'} : saved;

    // Reconcile receipts even after request expiry. The handoff checks still
    // enforce the signed deadline before resending any bytes.
    await broadcastPendingTransactions({
      pendingBroadcast: createPendingBroadcast({
        kind: 'app-authorization',
        transactions: [retained],
      }),
      persistPendingBroadcast: batch => persist(batch.transactions[0]),
      beforeSend: async (...args) => {
        // Previously signed receipts must satisfy the same source policy
        // before resubmission. Already confirmed receipts reconcile above.
        checkFundingSource({
          fundingApproval: retained.fundingApproval,
          utxos: retained.inputs,
        });

        await beforeSend?.(...args);
      },
      assertCanBroadcast,
      beforeBroadcast: checkStorageFunds,
      assertCurrent: () => assertAuthorizationContext(context),
      identityContext,
      resumeSavedTransactions: true,
    });
    return job.transactions[receiptKey];
  }

  const definitions = options.updates || [
    {identityID, changes, contentmultimap},
  ];
  const updates = [];
  for (const definition of definitions) {
    const current = rpcResult(
      await getIdentity(systemID, definition.identityID),
    );
    assertAuthorizationContext(context);
    if (
      definition.reviewedRevision &&
      (current.txid !== definition.reviewedRevision.txid ||
        current.vout !== definition.reviewedRevision.vout)
    ) {
      throw new Error(
        'An identity changed after authorization review. Review it again.',
      );
    }

    const {tx, identity} = await getUpdatableIdentity(systemID, current);
    assertAuthorizationContext(context);
    const updated = definition.changes
      ? buildModifiedIdentity(identity, definition.changes)
      : identity;

    // Keep only the reviewed receiving address. Additional private addresses
    // would leave part of the gift under donor control.
    if (definition.replacePrivateAddresses) {
      updated.privateAddresses = updated.privateAddresses.slice(0, 1);
    }

    // This transaction carries only the content operations approved in review.
    updated.clearContentMultiMap();
    if (definition.contentmultimap) {
      updated.contentMultiMap = ContentMultiMap.fromJson(
        definition.contentmultimap,
      );
    }

    updates.push({
      identity: updated,
      rawIdentityTransaction: tx,
      identityTransactionHeight: current.blockheight,
    });
  }

  const keyMap = new Map();
  const keys = [];
  try {
    const signingIdentities = options.updates
      ? options.signingIdentities || []
      : [
          options.signingIdentity || {identityID, systemID},
          ...(options.signingIdentities || []),
        ];
    const seen = new Set();
    for (const signingIdentity of signingIdentities) {
      const binding = `${signingIdentity.systemID}:${signingIdentity.identityID}`;
      if (seen.has(binding)) continue;
      seen.add(binding);
      await withIndependentIdentitySigningKeys(
        signingIdentity,
        context,
        key => {
          keyMap.set(
            normalizeIdentityKeyID(key.getPublicKeyBuffer()),
            key.toWIF(),
          );
        },
      );
      assertAuthorizationContext(context);
    }

    // Shared storage can use a different wallet key from the user identity.
    // Match the private key to the storage key approved during review.
    const candidates = walletAuthorizationKeys(
      store.getState().authentication.activeAccount,
      !!coin.testnet,
    );
    for (const keyID of options.signingKeyIDs || []) {
      if (keyMap.has(keyID)) continue;
      const candidate = candidates.find(key => key.keyID === keyID);
      if (!candidate)
        throw new Error(
          'The selected storage signing key is unavailable in this profile.',
        );
      const wif = await requestPrivKey(
        candidate.coin.id,
        candidate.channel,
        context,
      );
      assertAuthorizationContext(context);
      const pair = ECPair.fromWIF(
        wif,
        networks[candidate.coin.bitgojs_network_key],
      );
      if (normalizeIdentityKeyID(pair.getPublicKeyBuffer()) !== keyID) {
        throw new Error(
          'The storage private key does not match the approved wallet key.',
        );
      }
      keyMap.set(keyID, pair.toWIF());
    }

    for (const wif of options.donorKeys || []) {
      const pair = ECPair.fromWIF(wif, networks.verus);
      keyMap.set(
        normalizeIdentityKeyID(pair.getPublicKeyBuffer()),
        pair.toWIF(),
      );
    }

    keys.push(...keyMap.values());
    if (!keys.length)
      throw new Error('No usable signing keys for this identity.');

    let utxos = options.fundingUtxos;
    const giftFunding = options.sweepFunding
      ? prepareAuthorizationGiftFunding(
          updates,
          options.giftFunding,
          utxos,
          systemID,
        )
      : null;

    let changeAddress = giftFunding?.changeAddress;
    if (!giftFunding) {
      // An update has one change output. Pick one payer with sufficient funds
      // of its own, so a fee never moves another address's remaining balance.
      const addresses = new Set([options.changeAddress || identityID, identityID]);
      if (job.selectedIdentity?.systemID === systemID) {
        addresses.add(job.selectedIdentity.identityID);
      }

      for (const wif of keys) {
        addresses.add(ECPair.fromWIF(wif, networks.verus).getAddress());
      }

      const available = await getSpendableUtxos(systemID, systemID, [
        ...addresses,
      ]);
      assertAuthorizationContext(context);

      // Use the preferred address (including a gift's removal reserve) when
      // it can pay. Let the builder try the largest balance if the estimate
      // differs from the node's fee. Verified scripts determine the final payer.
      const estimatedFee = authorizationFee(updates, 0, 1);
      let largestBalance = 0;
      for (const address of addresses) {
        const inputs = available.filter(input => input.address === address);
        const balance = inputs.reduce(
          (sum, input) => sum + Number(input.satoshis), 0,
        );

        if (balance > largestBalance) {
          largestBalance = balance;
          changeAddress = address;
          utxos = inputs;
        }
        if (balance >= estimatedFee) break;
      }
      if (!changeAddress) {
        throw new Error('No single address has funds for this update.');
      }
    }

    const built = options.updates
      ? await VrpcProvider.getVerusIdInterface(
          systemID,
        ).createUpdateIdentitiesTransaction(updates, changeAddress, utxos, {
          chainIAddr: systemID,
          parseVdxfObjects: true,
          isTestnet: !!coin.testnet,
          useAllFundingInputs: options.sweepFunding === true,
          ...(giftFunding
            ? {
                currencyTransferOutputs: giftFunding.currencyTransferOutputs,
                nativeFee: giftFunding.nativeFee,
              }
            : {}),
        })
      : await createUpdateIdentityTxWithUtxos({
          systemId: systemID,
          identity: updates[0].identity,
          changeAaddr: changeAddress,
          rawIdTx: updates[0].rawIdentityTransaction,
          idHeight: updates[0].identityTransactionHeight,
          utxos,
          isTestnet: !!coin.testnet,
        });
    assertAuthorizationContext(context);

    // The verified SDK receipt distinguishes monetary inputs from the
    // zero-valued definitions that sign for the identities being updated.
    const monetaryInputs = checkFundingSource(built, changeAddress);

    if (giftFunding) {
      // The builder verifies the source outputs. Check the total paid and fee
      // against the planned gift allocation before showing the fee review.
      const paid = Transaction.fromHex(built.hex, networks.verus).outs.reduce(
        (sum, output) => sum + output.value,
        0,
      );
      if (
        !Number.isSafeInteger(paid) ||
        String(paid) !== giftFunding.allocatedAtomic ||
        built.fundingApproval.nativeFee !== giftFunding.nativeFee
      ) {
        throw new Error(
          'The verified gift balance changed. Review the gift funding again.',
        );
      }
    }

    const approved = await confirmAuthorizationFees(
      [
        {
          type: 'identity',
          systemId: systemID,
          txHex: built.hex,
          inputs: built.utxos,
          fundingApproval: built.fundingApproval,
        },
      ],
      {
        type:
          options.feeType || (options.updates ? 'authorization' : 'removal'),
        identityID,
        systemID,
        paidFromGift: options.sweepFunding === true,
        giftAllocation: giftFunding?.allocation,
      },
      context,
    );
    assertAuthorizationContext(context);
    if (!approved)
      throw Object.assign(
        new Error('Authorization update cancelled before signing.'),
        {code: 'AUTHORIZATION_FEES_DECLINED'},
      );

    const result = await submitReviewedIdentityUpdate({
      built,
      context: identityContext,
      assertCanBroadcast,
      beforeBroadcast: checkStorageFunds,
      // Only definition inputs may need both the wallet and donor keys.
      getKeys: async () => built.utxos.map(input =>
        giftFunding && monetaryInputs.has(input) ? [options.donorKeys[0]] : keys,
      ),
      persistSignedTransaction: async receipt => {
        const transaction = Transaction.fromHex(receipt.rawTx, networks.verus);
        if (transaction.getId() !== receipt.txid)
          throw new Error('Invalid authorization transaction receipt.');
        await persist({...receipt, identityID, status: 'prepared'});
      },
      beforeSend: async () => {
        assertAuthorizationContext(context);
        // Record the attempt before handoff so reconciliation can find the
        // transaction by ID even if the wallet exits before acknowledgement.
        await persist({
          ...job.transactions[receiptKey],
          broadcastAttempted: true,
        });
        await beforeSend?.();
      },
    });

    await persist({
      ...job.transactions[receiptKey],
      status: 'submitted',
      txid: result.txid,
    });
    return job.transactions[receiptKey];
  } finally {
    keys.length = 0;
    keyMap.clear();
  }
};
