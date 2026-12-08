import {AUTHORIZATION_STATUS, GRANT_RECEIPT_KEY} from './constants';

// Pure transitions for a job's saved transactions. They decide when an
// authorization waits for the chain and when it returns to the user's review.

// Signed bytes may have reached the network once a handoff was recorded.
// A receipt marked expired was verified missing past its last valid block.
export const receiptMayBeLive = receipt =>
  !!receipt &&
  receipt.status !== 'expired' &&
  (receipt.broadcastAttempted === true ||
    receipt.submitted === true ||
    receipt.status === 'submitted');

// Earlier transactions replaced by a rebuild. Each still spends an input of
// its replacement, so at most one of them can ever confirm.
export const supersededReceipts = (job, receiptKey) =>
  (job.supersededTransactions || [])
    .filter(entry => !receiptKey || entry.receiptKey === receiptKey)
    .map(entry => entry.receipt);

const APPROVAL_FIELDS = [
  'selectedIdentity',
  'grantID',
  'approved',
  'approvedDelegate',
  'approvedDelegator',
  'requestedStorageBindings',
  'storageBindings',
  'authorizationPlan',
  'expectedGrant',
  'unresolvedGiftIdentities',
];

const reviewStatus = job =>
  job.hasGift && !job.giftConfirmed
    ? AUTHORIZATION_STATUS.GIFT_REVIEW
    : AUTHORIZATION_STATUS.RECEIVED;

const submissionError = (receiptKey, error) => ({
  receiptKey,
  message:
    (typeof error === 'string' ? error : error?.message) ||
    'The authorization transaction was not sent.',
  at: Date.now(),
});

/**
 * Put an open authorization back where the user can review and approve again.
 * The frozen plan survives only while an earlier transaction could still
 * confirm; otherwise the whole approval is discarded and recomputed.
 */
export const settleAuthorizationReview = job => {
  if (
    job.kind === 'removal' ||
    job.status === AUTHORIZATION_STATUS.CANCELLED ||
    job.status === AUTHORIZATION_STATUS.COMPLETE ||
    job.responseHex
  ) {
    return job;
  }

  const next = {...job, grantConfirmed: false};
  const receipts = Object.keys(next.transactions || {});
  const committed =
    receipts.length > 0 ||
    (next.supersededTransactions || []).length > 0 ||
    (next.managedStorageSystems || []).length > 0;

  if (!committed) {
    // Nothing reached the network. Fees and chain state may have changed, so
    // the next approval recomputes the plan and reserves storage afresh.
    for (const field of APPROVAL_FIELDS) delete next[field];
    delete next.transactions;
    delete next.supersededTransactions;
    delete next.grantConfirmed;
    next.status = reviewStatus(next);
  } else if (receiptMayBeLive(next.transactions?.[GRANT_RECEIPT_KEY])) {
    next.status = AUTHORIZATION_STATUS.WAITING_FOR_GRANT;
  } else if (
    receipts.some(
      key => key !== GRANT_RECEIPT_KEY && receiptMayBeLive(next.transactions[key]),
    )
  ) {
    next.status = AUTHORIZATION_STATUS.WAITING_FOR_STORAGE;
  } else {
    next.status = reviewStatus(next);
  }

  // New submissions need an unexpired request. Earlier receipts still reconcile.
  if (
    !receiptMayBeLive(next.transactions?.[GRANT_RECEIPT_KEY]) &&
    Number.isSafeInteger(next.expiryTime) &&
    Date.now() >= next.expiryTime * 1000
  ) {
    next.status = AUTHORIZATION_STATUS.EXPIRED;
  }

  return next;
};

/**
 * Remove a receipt whose bytes are not on the network and will not be sent
 * again, recording why so the next review can show it.
 */
export const withoutAuthorizationReceipt = (job, receiptKey, error) => {
  const transactions = {...job.transactions};
  delete transactions[receiptKey];

  const next = {...job, transactions};
  if (error) next.lastSubmissionError = submissionError(receiptKey, error);

  return settleAuthorizationReview(next);
};

export const withAuthorizationSubmissionError = (job, receiptKey, error) => ({
  ...job,
  lastSubmissionError: submissionError(receiptKey, error),
});
