import {Buffer} from 'buffer';
import {GenericRequest} from 'verus-typescript-primitives';
import {
  getAppAuthorizationOperationID,
  validateAppAuthorizationRequest,
} from 'verusid-ts-client';
import store from '../../store';
import {requestServiceStoredData} from '../auth/authBox';
import {VERUSID_SERVICE_ID} from '../constants/services';
import {SET_APP_AUTHORIZATION_JOBS} from '../constants/storeType';
import {sha256} from '../crypto/hash';
import {modifyServiceStoredDataForUser} from '../../actions/actions/services/dispatchers/services';
import {
  captureSessionScope,
  scopeSessionAction,
  sessionScopeIsCurrent,
} from '../../actions/actions/updates/sessionRequests';

const COLLECTION_VERSION = 1;
const REFRESH_INTERVAL_MS = 30000;
const MAX_REFRESH_JOBS = 3;
const IDLE_REMOVAL_GRACE_MS = 60000;
const activeRefreshes = new Set();
const lastRefreshes = new Map();

export {AUTHORIZATION_STATUS} from './constants';
import {AUTHORIZATION_STATUS, GRANT_RECEIPT_KEY} from './constants';
import {receiptMayBeLive, supersededReceipts} from './submissionState';

export {
  receiptMayBeLive,
  settleAuthorizationReview,
  supersededReceipts,
  withAuthorizationSubmissionError,
  withoutAuthorizationReceipt,
} from './submissionState';
import {assertAvailableAppStorage, pendingStorageForOtherApps} from './storageExclusivity';
import {compactCompletedAuthorizationJob} from './completedRequests';

const activeOperations = new Map();

// One local lock covers authorization writes and delivery for a job.
export const withAuthorizationJob = async (
  jobId,
  context,
  operation,
  {cancel = false} = {},
) => {
  assertAuthorizationContext(context);
  const key = `${context.sessionScope.accountHash}:${jobId}`;
  const active = activeOperations.get(key);
  if (active && !cancel)
    throw new Error('This authorization is already being processed.');
  // Cancellation takes the lock immediately. An interrupted writer stops at
  // its next session check, including the final check before RPC handoff.
  active?.abort();
  const controller = new AbortController();
  activeOperations.set(key, controller);
  try {
    return await operation({
      ...context,
      signal: controller.signal,
      // Lets nested reconciliation know it runs inside this job's own lock.
      authorizationJobLock: jobId,
      assertActive: () => assertAuthorizationContext(context),
    });
  } catch (error) {
    // A removal that failed or was declined before any handoff has nothing to
    // resume. Forget it so no notification outlives the user's own decision.
    if (!controller.signal.aborted) {
      try {
        await discardIdleRemovalJob(jobId, context);
      } catch (_) {
        // The original failure matters more than this local cleanup.
      }
    }
    throw error;
  } finally {
    if (activeOperations.get(key) === controller) activeOperations.delete(key);
  }
};

// Unlocked readers must leave a job alone while its own operation is between
// signing a transaction and handing it to the network.
export const authorizationJobBusyElsewhere = (jobId, context) =>
  context.authorizationJobLock !== jobId &&
  activeOperations.has(`${context.sessionScope?.accountHash}:${jobId}`);

export const captureAuthorizationContext = (context = {}) => ({
  ...context,
  sessionScope: context.sessionScope || captureSessionScope(store.getState()),
  network:
    context.network ??
    JSON.stringify(
      store.getState().authentication.activeAccount?.testnetOverrides || {},
    ),
});

export const assertAuthorizationContext = context => {
  const state = store.getState();
  if (
    context.signal?.aborted ||
    !context.sessionScope?.accountHash ||
    !sessionScopeIsCurrent(state, context.sessionScope) ||
    JSON.stringify(
      state.authentication.activeAccount?.testnetOverrides || {},
    ) !== context.network
  ) {
    throw Object.assign(
      new Error('The wallet changed. Open the authorization again.'),
      {code: 'SESSION_CHANGED'},
    );
  }
  context.assertActive?.();
};

const recoverableReceipt = receipt => receipt && receipt.status !== 'expired';

const hasRecoverableGrant = job =>
  !!recoverableReceipt(job.transactions?.[GRANT_RECEIPT_KEY]) ||
  supersededReceipts(job, GRANT_RECEIPT_KEY).some(recoverableReceipt);

// Deliberately allowlist fields. The original request can contain a gift seed;
// signed transaction bytes and response contents also stay in encrypted storage.
export const summarizeAuthorizationJob = job => ({
  id: job.id,
  accountHash: job.accountHash,
  systemId: job.systemId,
  delegateId: job.delegateId,
  appId: job.appId,
  appSystemId: job.appSystemId,
  status: job.status,
  kind: job.kind,
  ...(job.kind === 'removal' ? {selectedIdentity: job.selectedIdentity} : {}),
  expiryTime: job.expiryTime,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
  hasGift: job.hasGift === true,
  giftRecoveryPending:
    !!job.authorizationPlan &&
    job.hasGift &&
    hasRecoverableGrant(job) &&
    !job.giftConfirmed,
  grantTxid: job.transactions?.grant?.txid,
});

const readJobs = (data, context) => {
  const collection = data.authorizationJobs;
  if (collection == null) return {};
  if (
    collection.version !== COLLECTION_VERSION ||
    collection.accountHash !== context.sessionScope.accountHash ||
    !collection.jobs ||
    typeof collection.jobs !== 'object' ||
    Array.isArray(collection.jobs)
  ) {
    throw new Error(
      'Unsupported app authorization storage. Existing recovery data has been retained.',
    );
  }
  for (const [id, job] of Object.entries(collection.jobs)) {
    if (
      job.id !== id ||
      job.accountHash !== collection.accountHash ||
      !/^[a-f0-9]{64}$/.test(id)
    ) {
      throw new Error(
        'App authorization storage belongs to a different operation or wallet.',
      );
    }
  }
  return collection.jobs;
};

const publish = (jobs, context) => {
  assertAuthorizationContext(context);
  const summaries = Object.fromEntries(
    Object.entries(jobs).map(([id, job]) => [
      id,
      summarizeAuthorizationJob(job),
    ]),
  );
  store.dispatch(
    scopeSessionAction(
      {
        type: SET_APP_AUTHORIZATION_JOBS,
        payload: {authorizationJobs: summaries},
      },
      context.sessionScope,
    ),
  );
  return summaries;
};

const loadJobs = async context => {
  assertAuthorizationContext(context);
  const data = await requestServiceStoredData(VERUSID_SERVICE_ID);
  assertAuthorizationContext(context);
  return readJobs(data, context);
};

// Management can reuse the validated journal for display relationships without
// treating its historical grants as current authorization evidence.
export {loadJobs as loadAuthorizationJobs, readJobs as readAuthorizationJobs};

export const requestFromAuthorizationJob = job => {
  const request = new GenericRequest();
  const bytes = Buffer.from(job.requestHex, 'hex');
  if (
    request.fromBuffer(bytes) !== bytes.length ||
    getAppAuthorizationOperationID(request) !== job.id
  ) {
    throw new Error(
      'The saved authorization request does not match this operation.',
    );
  }
  return request;
};

export const getAuthorizationJob = async (id, options) => {
  const context = captureAuthorizationContext(options);
  const jobs = await loadJobs(context);
  const job = jobs[id];
  if (!job) throw new Error('App authorization was not found in this wallet.');
  if (job.network !== context.network)
    throw new Error(
      'Switch to the original network to continue this authorization.',
    );
  return job;
};

// The operation ID ignores signature encoding for replay protection. A reply
// acknowledges the exact signed bytes, so a re-signed copy cannot reuse it.
const matchSignedAuthorizationRequest = (job, requestHex) => {
  if (job.requestHex !== requestHex) {
    throw new Error('This authorization was already received with a different signature. Reopen the original signed request.');
  }
  return job;
};

export const findAuthorizationJob = async (request, options) => {
  const context = captureAuthorizationContext(options);
  const id = getAppAuthorizationOperationID(request);
  const jobs = await loadJobs(context);
  return jobs[id]?.network === context.network
    ? matchSignedAuthorizationRequest(
        jobs[id],
        request.toBuffer().toString('hex'),
      )
    : null;
};

const writeJob = async (id, updater, context, create = false) => {
  let saved;
  let changed = false;
  const data = await modifyServiceStoredDataForUser(
    current => {
      assertAuthorizationContext(context);
      const jobs = readJobs(current, context);
      const previous = jobs[id];
      if (!previous && !create)
        throw new Error('App authorization was not found in this wallet.');
      let proposed = updater(previous);
      if (proposed?.then)
        throw new Error('Authorization storage updates must be synchronous.');
      if (previous) {
        for (const field of [
          'id',
          'accountHash',
          'network',
          'requestHex',
          'systemId',
          'delegateId',
          'appId',
          'appSystemId',
          'expiryTime',
        ]) {
          if (proposed[field] !== previous[field])
            throw new Error(
              'A saved authorization request cannot be replaced.',
            );
        }
        if (proposed.revision !== previous.revision)
          throw new Error(
            'Authorization changed. Reload its current progress.',
          );
        if (
          previous.responseHex &&
          proposed.responseHex !== previous.responseHex
        ) {
          throw new Error(
            'A prepared authorization response cannot be changed.',
          );
        }
        if (
          previous.appEncryptionResponse &&
          JSON.stringify(proposed.appEncryptionResponse) !==
            JSON.stringify(previous.appEncryptionResponse)
        ) {
          throw new Error(
            'A prepared authorization encryption result cannot be changed.',
          );
        }
      }
      if (!previous?.approved && proposed.approved && proposed.storageBindings?.length) {
        // Two reviews can finish their chain reads together. Reserve the
        // selected storage in this serialized write before either broadcasts.
        assertAvailableAppStorage(
          proposed.storageBindings,
          proposed.systemId,
          pendingStorageForOtherApps(jobs, proposed, context.network),
        );
      }
      // Save compact records with the frozen response so transaction data does
      // not accumulate while notification is pending. No extra write is needed.
      proposed = compactCompletedAuthorizationJob(proposed);
      if (previous) {
        // Reconciliation often observes the same chain state. Returning the
        // existing service document skips encryption and leaves its revision
        // unchanged, so subscribers do not reload an unchanged job.
        if (JSON.stringify(proposed) === JSON.stringify(previous)) {
          saved = previous;
          return current;
        }
      }
      changed = true;
      saved = {
        ...proposed,
        revision: (previous?.revision || 0) + 1,
        updatedAt: Date.now(),
      };
      return {
        ...current,
        authorizationJobs: {
          version: COLLECTION_VERSION,
          accountHash: context.sessionScope.accountHash,
          jobs: {...jobs, [id]: saved},
        },
      };
    },
    VERUSID_SERVICE_ID,
    context.sessionScope.accountHash,
    context,
  );
  assertAuthorizationContext(context);
  if (changed) publish(readJobs(data, context), context);
  return saved;
};

export const updateAuthorizationJob = (id, update, options) => {
  const context = captureAuthorizationContext(options);
  return writeJob(
    id,
    previous =>
      typeof update === 'function'
        ? update(previous)
        : {...previous, ...update},
    context,
  );
};

// Only local maintenance jobs are ever forgotten. A received app request stays
// in the journal so its operation ID cannot be replayed.
const deleteRemovalJob = async (id, context, canDelete) => {
  let deleted = false;
  const data = await modifyServiceStoredDataForUser(
    current => {
      assertAuthorizationContext(context);
      const jobs = readJobs(current, context);
      const job = jobs[id];
      deleted = !!job && job.kind === 'removal' && canDelete(job);
      if (!deleted) return current;

      const remaining = {...jobs};
      delete remaining[id];
      return {
        ...current,
        authorizationJobs: {
          version: COLLECTION_VERSION,
          accountHash: context.sessionScope.accountHash,
          jobs: remaining,
        },
      };
    },
    VERUSID_SERVICE_ID,
    context.sessionScope.accountHash,
    context,
  );
  assertAuthorizationContext(context);
  if (deleted) publish(readJobs(data, context), context);
  return deleted;
};

// Replaced removals keep their expired receipt under this prefix. Those
// transactions were verified missing after their last valid block.
const hasRemovalReceipt = job =>
  Object.keys(job.transactions || {}).some(key => !key.startsWith('expired-'));

const idleRemovalJob = job =>
  job.kind === 'removal' &&
  job.status !== AUTHORIZATION_STATUS.COMPLETE &&
  !hasRemovalReceipt(job);

/** Forget a removal that never handed a transaction to the network. */
export const discardIdleRemovalJob = (id, options, canDelete = idleRemovalJob) =>
  deleteRemovalJob(id, captureAuthorizationContext(options), canDelete);

export const createAuthorizationJob = async (request, options) => {
  const context = captureAuthorizationContext(options);
  assertAuthorizationContext(context);
  const {authentication, authorization} = validateAppAuthorizationRequest(
    request,
    {checkExpiry: false},
  );
  const id = getAppAuthorizationOperationID(request);
  const requestHex = request.toBuffer().toString('hex');
  return writeJob(
    id,
    previous => {
      if (previous)
        return matchSignedAuthorizationRequest(previous, requestHex);
      validateAppAuthorizationRequest(request);
      return {
        id,
        accountHash: context.sessionScope.accountHash,
        network: context.network,
        pendingDeeplinkId: context.pendingDeeplinkId,
        requestHex,
        systemId: request.signature.systemID.toIAddress(),
        delegateId: request.signature.identityID.toIAddress(),
        appId: request.appOrDelegatorID.toIAddress(),
        appSystemId: request.getDelegatorSystemID(),
        expiryTime: authentication.expiryTime.toNumber(),
        hasGift: authorization.gift != null,
        status: authorization.gift
          ? AUTHORIZATION_STATUS.GIFT_REVIEW
          : AUTHORIZATION_STATUS.RECEIVED,
        createdAt: Date.now(),
      };
    },
    context,
    true,
  );
};

// Management is a local user action, independent of an app request. Its stable
// target set makes interrupted removals resumable after restart.
export const authorizationMaintenanceUsers = (user, options = {}) => {
  const users = new Map();
  for (const current of [user, ...(options.relatedUsers || [])]) {
    if (current.systemID !== user.systemID) {
      throw new Error(
        'App access can only be changed across identities on the same network.',
      );
    }
    users.set(current.identityID, {
      identityID: current.identityID,
      systemID: current.systemID,
    });
  }
  return [...users.values()].sort((left, right) =>
    left.identityID.localeCompare(right.identityID),
  );
};

// Grant records may disappear on one chain before a user reviews fees on
// another. Retrieve the original receipt set independently of current grants.
export const findPendingStorageRemoval = async (user, storage, context) =>
  Object.values(await loadJobs(context)).find(job =>
    job.kind === 'removal' && job.status !== AUTHORIZATION_STATUS.COMPLETE &&
    job.removalReceiptKeys?.length > 1 && job.network === context.network &&
    job.selectedIdentity.systemID === user.systemID && job.selectedIdentity.identityID === user.identityID &&
    JSON.stringify(job.targets.storage) === JSON.stringify(storage));

export const createAuthorizationMaintenanceJob = async (
  user,
  targets,
  options,
) => {
  const context = captureAuthorizationContext(options);
  assertAuthorizationContext(context);
  const id = sha256(
    Buffer.from(
      JSON.stringify(['app-authorization-removal', user, targets]),
      'utf8',
    ),
  ).toString('hex');
  return writeJob(
    id,
    previous =>
      previous || {
        id,
        kind: 'removal',
        accountHash: context.sessionScope.accountHash,
        network: context.network,
        selectedIdentity: {...user},
        systemId: user.systemID,
        targets,
        status: AUTHORIZATION_STATUS.READY,
        createdAt: Date.now(),
      },
    context,
    true,
  );
};

export const publishAuthorizationJobs = async options => {
  const context = captureAuthorizationContext(options);
  return publish(await loadJobs(context), context);
};

const unmanagedStorageReceipts = job =>
  Object.entries(job.transactions || {}).some(
    ([key, receipt]) =>
      key.startsWith('storage-') &&
      recoverableReceipt(receipt) &&
      !job.managedStorageSystems?.includes(key.slice('storage-'.length)),
  );

// Only jobs with something on chain to reconcile cost a network round-trip.
const needsChainRefresh = job => {
  const status = job.status;
  const cancelled = status === AUTHORIZATION_STATUS.CANCELLED;

  if (job.kind === 'removal') {
    if (status === AUTHORIZATION_STATUS.WAITING_FOR_REMOVAL) return true;
    // A stopped removal may still confirm. Track it until it does or expires.
    return (
      cancelled &&
      Object.entries(job.transactions || {}).some(
        ([key, receipt]) => !key.startsWith('expired-') && receiptMayBeLive(receipt),
      )
    );
  }

  const superseded = supersededReceipts(job).some(recoverableReceipt);

  if (
    cancelled ||
    status === AUTHORIZATION_STATUS.COMPLETE ||
    status === AUTHORIZATION_STATUS.RESPONSE_READY
  ) {
    // Gift or storage transactions can confirm after the review closes.
    // Keep polling until the wallet records the assets it now controls.
    const pendingForeignStorage =
      job.authorizationPlan?.foreignStorageUpdates?.some(batch => {
        const receipt = job.transactions?.[`storage-${batch.systemID}`];

        return (
          recoverableReceipt(receipt) &&
          !job.managedStorageSystems?.includes(batch.systemID)
        );
      });

    const pendingGift = job.hasGift && !job.giftConfirmed;
    const pendingStorage =
      cancelled && job.storageBindings?.length && !job.storageIdentitiesManaged;
    const pendingGrant =
      job.authorizationPlan &&
      hasRecoverableGrant(job) &&
      (pendingGift || pendingStorage);

    return !!(pendingForeignStorage || pendingGrant || (cancelled && superseded));
  }

  if (
    status === AUTHORIZATION_STATUS.WAITING_FOR_GRANT ||
    status === AUTHORIZATION_STATUS.WAITING_FOR_STORAGE
  ) {
    return true;
  }

  // Requests still under review, and expired ones, have nothing on chain
  // unless an earlier submission left a transaction that may yet confirm.
  return !!(
    recoverableReceipt(job.transactions?.[GRANT_RECEIPT_KEY]) ||
    superseded ||
    unmanagedStorageReceipts(job)
  );
};

// Local bookkeeping that needs no network: expire abandoned requests once and
// forget removals that never produced a transaction.
const settleIdleJobs = async (jobs, context) => {
  const {accountHash} = context.sessionScope;

  for (const job of Object.values(jobs)) {
    if (
      job.network !== context.network ||
      activeOperations.has(`${accountHash}:${job.id}`)
    ) {
      continue;
    }

    try {
      if (
        idleRemovalJob(job) &&
        // A removal being prepared takes its lock just after it is created.
        Date.now() - (job.updatedAt || job.createdAt || 0) >= IDLE_REMOVAL_GRACE_MS
      ) {
        await deleteRemovalJob(job.id, context, idleRemovalJob);
      } else if (
        job.kind !== 'removal' &&
        [
          AUTHORIZATION_STATUS.RECEIVED,
          AUTHORIZATION_STATUS.GIFT_REVIEW,
          AUTHORIZATION_STATUS.READY,
        ].includes(job.status) &&
        !job.transactions?.[GRANT_RECEIPT_KEY] &&
        Number.isSafeInteger(job.expiryTime) &&
        Date.now() >= job.expiryTime * 1000
      ) {
        await writeJob(
          job.id,
          current =>
            current.status === job.status &&
            !current.transactions?.[GRANT_RECEIPT_KEY]
              ? {...current, status: AUTHORIZATION_STATUS.EXPIRED}
              : current,
          context,
        );
      }
    } catch (_) {
      // Leave the job as it is. A session change stops the whole refresh.
      assertAuthorizationContext(context);
    }
  }
};

/** Check a limited number of saved jobs for on-chain confirmations. */
export const refreshAuthorizationJobs = async options => {
  const context = captureAuthorizationContext(options);
  const {accountHash, sessionEpoch} = context.sessionScope;
  const scope = `${accountHash}:${sessionEpoch}`;
  let jobs = await loadJobs(context);
  publish(jobs, context);

  // Several services can request a refresh for the same wallet session.
  if (activeRefreshes.has(scope)) return;
  activeRefreshes.add(scope);

  try {
    await settleIdleJobs(jobs, context);
    jobs = await loadJobs(context);

    const lastRefresh = job => lastRefreshes.get(`${scope}:${job.id}`) || 0;
    const now = Date.now();
    const candidates = Object.values(jobs)
      .filter(
        job =>
          job.network === context.network &&
          !activeOperations.has(`${accountHash}:${job.id}`) &&
          needsChainRefresh(job) &&
          now - lastRefresh(job) >= REFRESH_INTERVAL_MS,
      )
      // Never-checked jobs first, then the one checked longest ago, so a few
      // old jobs cannot keep newer ones from ever being reconciled.
      .sort(
        (left, right) =>
          lastRefresh(left) - lastRefresh(right) ||
          (left.createdAt || 0) - (right.createdAt || 0),
      )
      .slice(0, MAX_REFRESH_JOBS);

    for (const job of candidates) {
      // An operation may have started on this job during an earlier check.
      if (activeOperations.has(`${accountHash}:${job.id}`)) continue;
      lastRefreshes.set(`${scope}:${job.id}`, Date.now());

      try {
        const {reconcileAuthorizationJob} = require('./workflow');
        await reconcileAuthorizationJob(job.id, context);
      } catch (_) {
        // Keep the receipt on RPC failure. A session change stops the whole poll.
        assertAuthorizationContext(context);
      }
    }
  } finally {
    activeRefreshes.delete(scope);

    for (const key of lastRefreshes.keys()) {
      if (!key.startsWith(`${scope}:`)) lastRefreshes.delete(key);
    }
  }
};
