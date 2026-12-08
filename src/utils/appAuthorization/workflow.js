import {Buffer} from 'buffer';
import {IdentitySignature, networks} from '@bitgo/utxo-lib';
import {
  AppAuthorizationOutcome,
  AppAuthorizationRequestDetails,
  AuthorizationCredential,
  AuthorizationStorageBindingCredential,
  CompactIAddressObject,
  DataDescriptor,
  EHashTypes,
  GenericResponse,
  RecipientConstraint,
  ContentMultiMapRemoveKey,
  deriveAppAuthorizationGrantID,
  deriveAppAuthorizationStorageManifest,
  verifyAppAuthorizationStorageManifest,
} from 'verus-typescript-primitives';
import {
  assertAppDelegatorProfileSupportedV1,
  createAppAuthorizationResponse,
  getIdentityPrimaryKeyIDs,
  inspectAuthorizationSigners,
  loadIdentityRevision,
  loadIdentityRevisionAtOutpoint,
  validateAppAuthorizationRequest,
  validateAuthenticationRecipient,
  verifyAppDelegatorState,
} from 'verusid-ts-client';
import store from '../../store';
import {assertShieldedSeedConfigured} from '../crypto/getKeyMaterial';
import {refreshLinkedIdentityWallet} from '../identityManagement/unlinkAfterUpdate';
import {assertExperimentalGenericRequestAllowed} from '../deeplink/experimentalDeeplinks';
import {assertPreparedAppEncryptionGrant} from '../deeplink/validator/appEncryptionAuthorization';
import {
  assertAppEncryptionSystem,
  assertAppEncryptionUser,
} from './channelScope';
import {encryptGenericResponseDetails} from '../deeplink/genericResponse/encryptGenericResponseDetails';
import {getGenericResponseSigner} from '../deeplink/genericResponse/ensureGenericResponseSigner';
import {
  deliverGenericResponse,
  getGenericResponseUri,
} from '../deeplink/genericResponse/deliverGenericResponse';
import {
  loadAuthorizationCredentials,
  encryptAuthorizationCredentials,
  encryptProjectedAuthorizationCredentials,
  invalidateAuthorizationCredentials,
  assertAuthorizationCredentialsCurrent,
  buildAuthorizationRemovals,
} from './credentials';
import {
  assertAuthorizationStorageControl,
  assertIndependentIdentityControl,
  withAuthorizationReadScope,
  authorizationSource,
  authorizationRelatedSource,
  withIndependentIdentitySigningKeys,
} from './controls';
import {
  AUTHORIZATION_STATUS as STATUS,
  authorizationMaintenanceUsers,
  assertAuthorizationContext,
  captureAuthorizationContext,
  authorizationJobBusyElsewhere,
  discardIdleRemovalJob,
  getAuthorizationJob,
  requestFromAuthorizationJob,
  summarizeAuthorizationJob,
  updateAuthorizationJob,
  withAuthorizationJob,
  createAuthorizationMaintenanceJob,
} from './jobs';
import {
  receiptMayBeLive,
  settleAuthorizationReview,
  supersededReceipts,
  withoutAuthorizationReceipt,
} from './submissionState';
import {
  confirmAuthorizationTransaction,
  getAuthorizationTransactionStatus,
  submitAuthorizationIdentityUpdate,
} from './transactions';
import {
  IDENTITY_SIGNATURE_VERSION,
  IDENTITY_SIGNATURE_HEADER_BYTES,
  IDENTITY_COMPACT_SIGNATURE_BYTES,
  GRANT_RECEIPT_KEY,
} from './constants';

// A signed transaction with a "prepared" receipt may already be on the network.
// Keep that possibility visible when the user stops the request locally.
const approvalMayRemain = job =>
  !!(
    Object.values(job.transactions || {}).some(
      receipt => receipt.status !== 'expired',
    ) ||
    supersededReceipts(job).some(receiptMayBeLive) ||
    job.grantConfirmed ||
    (job.responseHex && job.outcome !== AppAuthorizationOutcome.REJECTED)
  );

// Cancelling is a local decision. The wallet never signs or sends anything to
// the app for a cancelled request, including a response prepared beforehand.
const assertNotCancelled = job => {
  if (
    job.status === STATUS.CANCELLED ||
    (job.outcome != null && job.outcome !== AppAuthorizationOutcome.SUCCESS)
  ) {
    throw new Error(
      'This request was cancelled in this wallet. Nothing is sent to the app for a cancelled request; manage any existing app access in Connected apps.',
    );
  }
};

// A transaction that may have been handed off and has not confirmed can be
// rebuilt while the signed request still admits new submissions.
const pendingSubmissionKey = job => {
  if (
    job.kind === 'removal' ||
    !job.approved ||
    !job.authorizationPlan ||
    job.grantConfirmed ||
    job.responseHex ||
    job.outcome != null ||
    ![STATUS.WAITING_FOR_GRANT, STATUS.WAITING_FOR_STORAGE].includes(job.status)
  ) {
    return null;
  }

  if (receiptMayBeLive(job.transactions?.[GRANT_RECEIPT_KEY])) {
    return GRANT_RECEIPT_KEY;
  }
  const batch = job.authorizationPlan.foreignStorageUpdates?.find(
    item =>
      !job.managedStorageSystems?.includes(item.systemID) &&
      receiptMayBeLive(job.transactions?.[`storage-${item.systemID}`]),
  );
  return batch ? `storage-${batch.systemID}` : null;
};

// Build the cancellation screen from saved data so the user can stop offline.
const localAuthorizationReview = (job, delegate = job.approvedDelegate) => {
  let hasResponseDestination = false;
  try {
    hasResponseDestination = !!getGenericResponseUri(
      requestFromAuthorizationJob(job).responseURIs,
    );
  } catch (_) {
    // An unreadable request must never prevent stopping the job locally.
  }

  return {
    ...summarizeAuthorizationJob(job),
    hasResponseDestination,
    appName: job.appId,
    delegateName: delegate?.fullyqualifiedname || job.delegateId,
    delegateAuthorities: delegate?.identity.primaryaddresses || [],
    delegateThreshold: delegate?.identity.minimumsignatures,
    delegateRevision: delegate && {
      txid: delegate.txid,
      vout: delegate.vout,
      blockheight: delegate.blockheight,
    },
    selectedIdentity: job.selectedIdentity,
    // An approval is saved together with its first signed transaction and is
    // discarded again when nothing of it can reach the network.
    selectionsLocked:
      job.status === STATUS.CANCELLED ||
      job.outcome === AppAuthorizationOutcome.REJECTED ||
      job.approved === true,
    storageBindings: (
      job.requestedStorageBindings ||
      job.storageBindings ||
      []
    ).map(binding => ({
      storageIdentity: binding.storageID,
      storageSystemID: binding.storageSystemID ?? job.systemId,
      revocationIdentity: binding.revocationID,
      recoveryIdentity: binding.recoveryID,
    })),
    offers: [],
    requiresSharedStorage: false,
    giftConfirmed: job.giftConfirmed === true,
    grantConfirmed: job.grantConfirmed === true,
    canRetryResponse: !!job.responseHex && job.status === STATUS.COMPLETE,
    approvalMayRemain: approvalMayRemain(job),
    canRebuildSubmission:
      pendingSubmissionKey(job) != null &&
      job.expiryTime > Math.floor(Date.now() / 1000),
    // Why the last submission did not finish, until a new one is signed.
    submissionError:
      job.status === STATUS.CANCELLED || job.status === STATUS.COMPLETE
        ? undefined
        : job.lastSubmissionError?.message,
  };
};

const completePendingRequest = async job => {
  if (!job.pendingDeeplinkId) return;

  try {
    const {
      markPendingDeeplinkComplete,
    } = require('../deeplink/pendingDeeplinkStorage');
    await markPendingDeeplinkComplete(job.pendingDeeplinkId);
  } catch (_) {
    // The pending-request list is secondary bookkeeping. The durable
    // authorization job already owns the outcome and all recovery material.
  }
};

const checkAdmission = async (job, context) => {
  assertAuthorizationContext(context);
  const request = requestFromAuthorizationJob(job);
  assertExperimentalGenericRequestAllowed(request, store.getState());
  validateAppAuthorizationRequest(request);
  assertAppEncryptionSystem(request);

  // The signed deadline can pass while identity reads are in flight.
  context.authorizationChecks?.add(() =>
    validateAppAuthorizationRequest(request),
  );

  const source = authorizationSource(job.systemId, context);
  const appSource = authorizationRelatedSource(
    job.appSystemId,
    source,
    context,
  );
  const signature = await source.client.getSignatureInfo(
    job.delegateId,
    request.signature.signatureAsVch.toString('base64'),
    job.systemId,
  );

  // Read the signing-height delegate and current app policy in parallel.
  // Then fetch the delegate revision used for review and submission.
  const [valid, signedDelegate, delegator] = await Promise.all([
    source.client.verifyGenericRequest(
      request,
      undefined,
      job.systemId,
      undefined,
      false,
      systemID => authorizationRelatedSource(systemID, source, context).client,
    ),
    loadIdentityRevision(
      source,
      {systemID: job.systemId, identityID: job.delegateId},
      signature.height,
    ),
    assertAppDelegatorProfileSupportedV1(appSource, {
      systemID: job.appSystemId,
      identityID: job.appId,
    }),
  ]);
  assertAuthorizationContext(context);
  if (!valid) throw new Error('The authorization request is no longer valid.');

  const delegate = await loadIdentityRevision(source, {
    systemID: job.systemId,
    identityID: job.delegateId,
  });
  assertAuthorizationContext(context);
  if (delegate.blockheight < 1) {
    throw new Error('Wait for the delegate identity to confirm.');
  }

  // The signatures must authorize the delegate revision the user reviews.
  if (!inspectAuthorizationSigners(request, signedDelegate, delegate).valid) {
    throw new Error(
      'The request signatures do not authorize the reviewed delegate revision.',
    );
  }

  return {request, source, delegate, delegator};
};

const sameRevision = (a, b) =>
  typeof a?.txid === 'string' &&
  Number.isSafeInteger(a.vout) &&
  a.txid === b?.txid &&
  a.vout === b?.vout;

// Reuse the current revision when possible. After an app update, resolve the
// saved outpoint again so a reorganization cannot leave an unusable grant.
const assertApprovedDelegatorCurrent = async (job, current, context) => {
  const approved = job.approvedDelegator;
  const original = sameRevision(approved, current)
    ? current
    : await loadIdentityRevisionAtOutpoint(
        authorizationSource(job.appSystemId, context),
        {systemID: job.appSystemId, identityID: job.appId},
        {txid: approved.txid, vout: approved.vout},
      );

  if (!verifyAppDelegatorState(original, current)) {
    throw new Error(
      'The app signing authority changed. Request a new authorization.',
    );
  }
};

const normalizedBindings = (bindings, delegateSystemID) =>
  (bindings || []).map(binding => ({
    storageID: binding.storageIdentity,
    storageSystemID: binding.storageSystemID ?? delegateSystemID,
    revocationID: binding.revocationIdentity,
    recoveryID: binding.recoveryIdentity,
  }));

const managementRecords = job =>
  (job.storageBindings || []).map(
    (binding, relationshipIndex) =>
      new AuthorizationStorageBindingCredential({
        version: AuthorizationStorageBindingCredential.VERSION_CURRENT,
        grantID: job.grantID,
        relationshipIndex,
        storageSystemID:
          binding.storageSystemID === job.systemId
            ? undefined
            : binding.storageSystemID,
        storageID: binding.storageID,
      }),
  );

const authorizationGrant = (job, records, rootSystemID) =>
  new AuthorizationCredential({
    version: AuthorizationCredential.VERSION_CURRENT,
    flags: records.length
      ? AuthorizationCredential.FLAG_CONTAINS_STORAGE_BINDINGS
      : AuthorizationCredential.FLAGS_NONE,
    grantID: job.grantID,
    delegateSystemID: job.systemId === rootSystemID ? undefined : job.systemId,
    delegatorSystemID:
      job.appSystemId === job.systemId ? undefined : job.appSystemId,
    delegateRevision: {
      txid: job.approvedDelegate.txid,
      vout: job.approvedDelegate.vout,
    },
    delegatorRevision: {
      txid: job.approvedDelegator.txid,
      vout: job.approvedDelegator.vout,
    },
    ...(records.length
      ? {
          storageManifestHash: deriveAppAuthorizationStorageManifest(
            records,
            job.systemId,
          ),
        }
      : {}),
  });

// A request may gift assets to an existing identity. The wallet checks the full
// authority graph when the selected response identity is itself a gift.
const responseIdentityControlContext = (job, user, context) => ({
  ...context,
  requireAuthorityControl:
    job.giftDiscovery?.systems.some(
      system =>
        system.systemId === user.systemID &&
        system.identities.some(
          identity => identity.identityAddress === user.identityID,
        ),
    ) === true,
});

const verifyStorageControl = async (job, records, context) => {
  if (!records.length) return;

  const {primaryaddresses, minimumsignatures} = job.approvedDelegate.identity;
  const appKeyIDs = [
    ...getIdentityPrimaryKeyIDs(primaryaddresses, minimumsignatures),
  ];

  for (const record of records) {
    await assertAuthorizationStorageControl(
      record,
      appKeyIDs,
      context,
      job.systemId,
    );
  }
};

const checkSetup = async (job, context) => {
  const user = await assertIndependentIdentityControl(
    job.selectedIdentity,
    responseIdentityControlContext(job, job.selectedIdentity, context),
  );

  const request = requestFromAuthorizationJob(job);
  validateAuthenticationRecipient(request.details[0].data, {
    ...job.selectedIdentity,
    parentID: user.identity.parent,
  });
  await verifyStorageControl(job, managementRecords(job), context);
  assertAuthorizationContext(context);

  return user;
};

// Each transaction must still match consent, including confirmed storage on
// any chain whose update preceded this one.
const assertReviewedPlanCanSubmit = (jobId, context, pendingSystemID) =>
  withAuthorizationReadScope(context, async context => {
    const job = await getAuthorizationJob(jobId, context);
    if (
      job.outcome != null ||
      job.status === STATUS.CANCELLED ||
      job.responseHex
    ) {
      throw new Error(
        'This authorization has already stopped or reached its outcome.',
      );
    }

    const {assertAuthorizationPlanCurrent} = require('./plan');
    for (const batch of job.authorizationPlan.foreignStorageUpdates || []) {
      if (batch.systemID === pendingSystemID) break;

      const receipt = job.transactions?.[`storage-${batch.systemID}`];
      if (
        !receipt ||
        !(await confirmAuthorizationTransaction(receipt, context))
      ) {
        throw new Error('Wait for the shared storage update to confirm.');
      }
    }

    await assertAuthorizationPlanCurrent(job, context, pendingSystemID);
    const admitted = await checkAdmission(job, context);
    if (!sameRevision(admitted.delegate, job.approvedDelegate)) {
      throw new Error(
        'The delegate authority changed. Review again before submitting.',
      );
    }

    if (!pendingSystemID) {
      // The local batch still has to install its own storage keys. Every remote
      // storage identity must already provide the control promised by the grant.
      const remote = managementRecords(job).filter(
        record => record.getSystemID(job.systemId) !== job.systemId,
      );
      await verifyStorageControl(job, remote, context);
    }

    // Content-only app updates need no new consent. The immutable approved
    // signing policy must still be permitted by the app's current identity.
    await assertApprovedDelegatorCurrent(job, admitted.delegator, context);
  });

const assertGrantWalletReady = (job, context) => {
  // A resumed plan may already contain encrypted credentials. Require the
  // profile's own Z seed before submitting that plan too.
  const {coin} = authorizationSource(job.systemId, context);
  assertShieldedSeedConfigured(
    store.getState().authentication.activeAccount,
    coin.id,
  );

  // A gift may still belong to its donor. Check its reviewed on-chain origin.
  const user = job.selectedIdentity;
  const update = job.authorizationPlan?.updates?.find(
    item => item.identityID === user?.identityID,
  );
  return assertAppEncryptionUser(
    requestFromAuthorizationJob(job),
    user,
    context,
    update?.reviewedRevision,
  );
};

// A prepared gift still spends the original donor's outpoints when retried.
// Use the same reviewed funding source for the first handoff and every retry.
const grantFundingSource = job => {
  if (!job.authorizationPlan?.ownerWalletBinding) {
    return {sweepFunding: false, donorKeys: []};
  }

  const gift = job.giftDiscovery?.systems.find(
    system => system.systemId === job.systemId,
  );
  if (!gift?.claimWif) throw new Error('The reviewed gift funding key is missing.');

  return {sweepFunding: true, donorKeys: [gift.claimWif]};
};

// Hand the exact saved grant bytes to the node again when it no longer knows
// them. This never builds a transaction or asks for a fee: an expired or
// never-sent receipt returns to review through reconciliation instead.
const resumeGrantSubmission = async (job, context) => {
  const receipt = job.transactions?.[GRANT_RECEIPT_KEY];
  if (
    !receipt ||
    job.grantConfirmed ||
    !job.authorizationPlan ||
    !receiptMayBeLive(receipt) ||
    // After the signed deadline the saved receipt can only be reconciled.
    job.expiryTime <= Math.floor(Date.now() / 1000)
  ) {
    return;
  }

  await assertGrantWalletReady(job, context);
  await submitAuthorizationIdentityUpdate(
    job.id,
    {
      ...job.selectedIdentity,
      ...grantFundingSource(job),
      receiptKey: GRANT_RECEIPT_KEY,
      resendOnly: true,
      beforeSend: () => assertReviewedPlanCanSubmit(job.id, context),
    },
    context,
  );
};

// Navigation receives the display fields. The signed request stays in the job.
export const loadAuthorizationReview = (jobId, options) =>
  withAuthorizationReadScope(
    captureAuthorizationContext(options),
    async context => {
      const job = await getAuthorizationJob(jobId, context);
      let reviewedDelegate = job.approvedDelegate;
      let reviewedDelegator;
      if (job.status === STATUS.CANCELLED) return localAuthorizationReview(job);

      const request = requestFromAuthorizationJob(job);
      const {authentication, authorization, appEncryption} =
        validateAppAuthorizationRequest(request, {
          checkExpiry: false,
        });

      if (
        !job.transactions?.[GRANT_RECEIPT_KEY] &&
        job.status !== STATUS.COMPLETE &&
        job.outcome == null &&
        job.expiryTime > Math.floor(Date.now() / 1000)
      ) {
        const {delegate, delegator} = await checkAdmission(job, context);
        // The review displays this revision so approval can detect a later change.
        reviewedDelegate = delegate;
        reviewedDelegator = delegator;
      }

      const app =
        reviewedDelegator ||
        (await loadIdentityRevision(
          authorizationRelatedSource(
            job.appSystemId,
            authorizationSource(job.systemId, context),
            context,
          ),
          {
            systemID: job.appSystemId,
            identityID: job.appId,
          },
        ));
      assertAuthorizationContext(context);

      const requestedUsers = [
        ...new Set(
          (authentication.recipientConstraints || [])
            .filter(
              constraint => constraint.type === RecipientConstraint.REQUIRED_ID,
            )
            .map(constraint => constraint.identity.toIAddress()),
        ),
      ];

      return {
        ...localAuthorizationReview(job, reviewedDelegate),
        requestedUserID: requestedUsers.length === 1 ? requestedUsers[0] : null,
        appEncryption: appEncryption && {
          returnESK: appEncryption.returnESK(),
          hasDerivationID: appEncryption.hasDerivationID(),
        },
        appName: app.fullyqualifiedname || job.appId,
        offers: (authorization.offeredIdentities || []).map(offer => ({
          role: offer.role,
          identityID: offer.identity.toIAddress(),
          systemID: offer.systemID?.toIAddress() ?? job.systemId,
        })),
        requiresSharedStorage: !authorization.flags
          .and(AppAuthorizationRequestDetails.FLAG_REQUIRES_SHARED_STORAGE)
          .isZero(),
      };
    },
  );

const submitAuthorizationPlan = async (job, selection, admitted, context) => {
  const {prepareAuthorizationPlan} = require('./plan');
  const {selectedIdentity, storageBindings} = selection;
  const plan = await withAuthorizationReadScope(context, scoped =>
    prepareAuthorizationPlan(job, selection, admitted.delegate, scoped),
  );

  validateAuthenticationRecipient(admitted.request.details[0].data, {
    ...selectedIdentity,
    parentID: plan.projectedUser.parent,
  });

  const grantID = deriveAppAuthorizationGrantID(
    selectedIdentity,
    {systemID: job.systemId, identityID: job.delegateId},
    job.appId,
    admitted.request.getRawDataSha256().toString('hex'),
    job.appSystemId,
  );
  const approval = {
    selectedIdentity,
    grantID,
    approved: true,
    approvedDelegate: admitted.delegate,
    approvedDelegator: admitted.delegator,
    requestedStorageBindings: storageBindings,
    storageBindings: plan.storageBindings,
  };

  // Keep the plan in memory until the user approves the fee. The job saves
  // the credentials and reviewed revisions alongside its first signed receipt.
  const projectedJob = {...job, ...approval};
  const records = managementRecords(projectedJob);
  const grant = authorizationGrant(
    projectedJob,
    records,
    authorizationSource(job.systemId, context).rootSystemID,
  );

  // A gifted user receives credentials under its new wallet authority.
  const contentmultimap = plan.giftIdentityIDs.includes(
    selectedIdentity.identityID,
  )
    ? await encryptProjectedAuthorizationCredentials(
        selectedIdentity,
        [grant, ...records],
        plan.projectedUser,
        context,
      )
    : await encryptAuthorizationCredentials(
        selectedIdentity,
        [grant, ...records],
        context,
      );

  const updates = plan.updates.map(update =>
    update.identityID === selectedIdentity.identityID
      ? {...update, contentmultimap}
      : update,
  );
  const prepared = {
    ...approval,
    authorizationPlan: {...plan, updates},
    expectedGrant: grant.toPayload(),
    unresolvedGiftIdentities: plan.giftIdentityIDs,
  };

  return submitReviewedPlan({...job, ...prepared}, context, prepared);
};

// Storage on a different chain must confirm before the grant can commit to it.
// Persist the entire approved plan with the first signed transaction. A retry
// reuses that plan and each chain's receipt, including after an app restart.
// `rebuild` replaces the one transaction still awaiting confirmation with a
// freshly built and fee-reviewed one. The submission layer only allows that
// while the replacement spends an output of every earlier transaction.
const submitReviewedPlan = async (
  job,
  context,
  jobChanges,
  {rebuild = false} = {},
) => {
  await assertGrantWalletReady(job, context);
  const plan = job.authorizationPlan;
  let changes = jobChanges;

  for (const batch of plan.foreignStorageUpdates || []) {
    const receiptKey = `storage-${batch.systemID}`;
    const saved = job.transactions?.[receiptKey];
    const status =
      saved?.status === 'submitted'
        ? await getAuthorizationTransactionStatus(saved, context)
        : 'missing';

    if (status === 'pending' && !rebuild) return summarizeAuthorizationJob(job);
    if (status !== 'confirmed') {
      // The job starts waiting only once this transaction is handed off.
      const receipt = await submitAuthorizationIdentityUpdate(
        job.id,
        {
          ...batch,
          identityID: batch.updates[0].identityID,
          receiptKey,
          rebuild,
          jobChanges: changes,
          beforeSend: () =>
            assertReviewedPlanCanSubmit(job.id, context, batch.systemID),
        },
        context,
      );

      changes = undefined;
      job = await getAuthorizationJob(job.id, context);
      if (!(await confirmAuthorizationTransaction(receipt, context))) {
        return summarizeAuthorizationJob(job);
      }
    }

    job = await registerConfirmedStorage(job, batch.systemID, context);
  }

  // All remote storage is confirmed. Submit the grant and local updates together.
  await submitAuthorizationIdentityUpdate(
    job.id,
    {
      ...job.selectedIdentity,
      ...grantFundingSource(job),
      updates: plan.updates,
      signingIdentities: plan.signingIdentities,
      signingKeyIDs: plan.signingKeyIDs,
      fundingUtxos: plan.fundingUtxos,
      giftFunding: plan.giftFunding,
      receiptKey: GRANT_RECEIPT_KEY,
      rebuild,
      jobChanges: changes,
      beforeSend: () => assertReviewedPlanCanSubmit(job.id, context),
    },
    context,
  );

  invalidateAuthorizationCredentials();
  return reconcileAuthorizationJob(job.id, context);
};

const assertOpenForSubmission = job => {
  if (job.outcome != null || job.status === STATUS.CANCELLED) {
    throw new Error(
      'This authorization was cancelled or completed with another outcome. Request a new authorization before approving again.',
    );
  }
};

/**
 * Replace a submitted transaction the network does not know with a new build.
 * The user reviews its fee again. The earlier transaction stays tracked, and
 * whichever of the two confirms completes the authorization.
 */
export const rebuildAuthorizationSubmission = async (jobId, options) => {
  const context = captureAuthorizationContext(options);

  return withAuthorizationJob(jobId, context, async context => {
    // The earlier transaction may have confirmed or expired in the meantime.
    await reconcileAuthorizationJob(jobId, context);
    const job = await getAuthorizationJob(jobId, context);
    assertOpenForSubmission(job);
    if (!pendingSubmissionKey(job)) return summarizeAuthorizationJob(job);

    // Signing another transaction requires a fresh, unexpired admission.
    await withAuthorizationReadScope(context, scoped =>
      checkAdmission(job, scoped),
    );
    return submitReviewedPlan(job, context, undefined, {rebuild: true});
  });
};

const registerConfirmedStorage = async (job, systemID, context) => {
  if (job.managedStorageSystems?.includes(systemID)) return job;

  const {recordAuthorizationStorageIdentities} = require('./plan');
  await recordAuthorizationStorageIdentities(job, context, [], [], systemID);

  return updateAuthorizationJob(
    job.id,
    current => ({
      ...current,
      managedStorageSystems: [
        ...new Set([...(current.managedStorageSystems || []), systemID]),
      ],
    }),
    context,
  );
};

// Reconcile first: a grant that expired or was never handed off returns to
// review here instead of having its stale bytes sent again. A submitted grant
// the node no longer knows is handed to it again, unchanged.
const checkSubmittedGrant = async (jobId, context) => {
  const reconciled = await reconcileAuthorizationJob(jobId, context);
  const job = await getAuthorizationJob(jobId, context);
  if (
    !job.transactions?.[GRANT_RECEIPT_KEY] ||
    job.grantConfirmed ||
    job.status === STATUS.CANCELLED ||
    job.status === STATUS.COMPLETE
  ) {
    return reconciled;
  }

  await resumeGrantSubmission(job, context);
  return reconcileAuthorizationJob(jobId, context);
};

/**
 * The waiting screen's explicit progress check. Unlike background refreshes it
 * may resend the exact saved grant, but it never builds or signs anything.
 */
export const checkAuthorizationProgress = async (jobId, options) => {
  const context = captureAuthorizationContext(options);

  return withAuthorizationJob(jobId, context, context =>
    checkSubmittedGrant(jobId, context),
  );
};

export const approveAuthorization = async (jobId, selection, options) => {
  const context = captureAuthorizationContext(options);

  return withAuthorizationJob(jobId, context, async context => {
    const job = await getAuthorizationJob(jobId, context);
    assertOpenForSubmission(job);

    // A prior approval may already have signed part or all of the plan.
    if (
      job.transactions?.[GRANT_RECEIPT_KEY] ||
      job.status === STATUS.COMPLETE
    ) {
      return checkSubmittedGrant(jobId, context);
    }

    if (job.authorizationPlan && job.approved) {
      // Signing a subsequent transaction requires a fresh explicit continuation.
      await withAuthorizationReadScope(context, scoped =>
        checkAdmission(job, scoped),
      );
      return submitReviewedPlan(job, context);
    }

    // Bind this new approval to the delegate revision displayed during review.
    const {request, delegate, delegator} = await withAuthorizationReadScope(
      context,
      scoped => checkAdmission(job, scoped),
    );
    if (!sameRevision(selection.delegateRevision, delegate)) {
      throw Object.assign(
        new Error(
          'The delegate changed after review. Review its current authority before approving.',
        ),
        {code: 'AUTHORIZATION_DELEGATE_CHANGED'},
      );
    }

    const selectedIdentity = selection.selectedIdentity;
    if (!selectedIdentity?.identityID || !selectedIdentity.systemID) {
      throw new Error('Select an independently controlled user identity.');
    }

    const bindings = normalizedBindings(
      selection.storageBindings,
      job.systemId,
    );
    const {authorization} = validateAppAuthorizationRequest(request);
    if (
      !authorization.flags
        .and(AppAuthorizationRequestDetails.FLAG_REQUIRES_SHARED_STORAGE)
        .isZero() &&
      !bindings.length
    ) {
      throw new Error(
        'This app requires at least one shared storage identity.',
      );
    }

    return submitAuthorizationPlan(
      job,
      {selectedIdentity, storageBindings: bindings, reviewedRecoveryID: selection.reviewedRecoveryID},
      {request, delegate, delegator},
      context,
    );
  });
};

// The caller persists confirmation after these reads pass their freshness checks.
const checkConfirmedGrant = async (job, context) => {
  const receipt = job.transactions?.[GRANT_RECEIPT_KEY];

  // Confirmation may come after expiry. Require a recorded handoff before the
  // signed deadline.
  if (
    !receipt?.broadcastAttempted ||
    !Number.isSafeInteger(receipt.admittedAt) ||
    receipt.admittedAt >= job.expiryTime * 1000
  ) {
    throw new Error(
      'The grant has no recorded submission before the signed deadline.',
    );
  }

  const controlledUser = await checkSetup(job, context);
  const source = authorizationSource(job.systemId, context);
  const appSource = authorizationRelatedSource(
    job.appSystemId,
    source,
    context,
  );
  const delegator = await assertAppDelegatorProfileSupportedV1(appSource, {
    systemID: job.appSystemId,
    identityID: job.appId,
  });
  await assertApprovedDelegatorCurrent(job, delegator, context);

  const view = await loadAuthorizationCredentials(
    job.selectedIdentity,
    context,
  );
  const matchingGrants = view.records.filter(
    entry =>
      entry.record instanceof AuthorizationCredential &&
      entry.record.data.grantID === job.grantID,
  );
  if (!matchingGrants.length) {
    throw new Error(
      'The confirmed authorization is absent from the effective credential view.',
    );
  }

  const grant = matchingGrants[0];
  if (
    grant.identities?.appID !== job.appId ||
    grant.identities?.delegateID !== job.delegateId
  ) {
    throw new Error(
      'The approved identity revisions could not be verified. Refresh the authorization before notifying the app.',
    );
  }

  const original = grant.record.data.delegateRevision;
  if (!sameRevision(original, job.approvedDelegate)) {
    throw new Error(
      'The confirmed grant does not match the approved delegate revision.',
    );
  }

  if (
    !sameRevision(grant.record.data.delegatorRevision, job.approvedDelegator)
  ) {
    throw new Error(
      'The confirmed grant does not match the approved app revision.',
    );
  }

  // Every copy of this grant and its storage manifest must match the saved plan.
  const management = view.records
    .filter(
      entry =>
        !(entry.record instanceof AuthorizationCredential) &&
        entry.record.data.grantID === job.grantID,
    )
    .map(entry => entry.record);

  if (
    matchingGrants.some(
      entry =>
        JSON.stringify(entry.record.toPayload()) !==
        JSON.stringify(job.expectedGrant),
    ) ||
    !verifyAppAuthorizationStorageManifest(
      grant.record,
      management,
      source.rootSystemID,
    )
  ) {
    throw new Error(
      'The confirmed authorization or storage records differ from the approved arrangement.',
    );
  }

  await assertAuthorizationCredentialsCurrent(view, context);
  return controlledUser;
};

const SUBMISSION_INTERRUPTED =
  'The authorization transaction was signed but never sent. Review the fee to submit it again.';
const SUBMISSION_EXPIRED =
  'The authorization transaction expired before it confirmed. Review the fee to submit it again.';

const jobClosed = job =>
  job.status === STATUS.CANCELLED || job.status === STATUS.COMPLETE;

// A rebuild leaves its predecessor able to confirm instead. Whichever of the
// conflicting transactions confirms becomes the job's receipt; the usual
// content checks then decide whether it carries the approved grant.
const reconcileSupersededTransactions = async (job, context) => {
  for (const entry of job.supersededTransactions || []) {
    const status = await getAuthorizationTransactionStatus(
      entry.receipt,
      context,
      {checkExpiry: true},
    );
    if (status !== 'confirmed' && status !== 'expired') continue;

    job = await updateAuthorizationJob(
      job.id,
      current => {
        const others = (current.supersededTransactions || []).filter(
          item =>
            item.receipt.txid !== entry.receipt.txid &&
            // Every sibling spends an input of the confirmed transaction.
            (status !== 'confirmed' || item.receiptKey !== entry.receiptKey),
        );
        const next = {...current, supersededTransactions: others};
        if (!others.length) delete next.supersededTransactions;

        if (status === 'confirmed') {
          next.transactions = {
            ...current.transactions,
            [entry.receiptKey]: {...entry.receipt, status: 'submitted'},
          };
          delete next.lastSubmissionError;
          if (jobClosed(current) || current.responseHex) return next;
          return {
            ...next,
            grantConfirmed: false,
            status:
              entry.receiptKey === GRANT_RECEIPT_KEY
                ? STATUS.WAITING_FOR_GRANT
                : STATUS.WAITING_FOR_STORAGE,
          };
        }

        // The last transaction that could confirm is gone. Without a current
        // receipt the approval itself is discarded for a fresh review.
        return current.transactions?.[GRANT_RECEIPT_KEY] ||
          current.status === STATUS.WAITING_FOR_STORAGE
          ? next
          : settleAuthorizationReview(next);
      },
      context,
    );
    if (status === 'confirmed') {
      // The remaining entries were removed with it.
      return reconcileSupersededTransactions(job, context);
    }
  }

  return job;
};

// Removal bookkeeping that needs no chain state: receipts that never reached
// the network are dropped, and a removal left with nothing is forgotten.
const settleRemovalJob = async (job, context) => {
  const cancelled = job.status === STATUS.CANCELLED;
  const unsent = Object.entries(job.transactions || {}).filter(
    ([key, receipt]) =>
      !key.startsWith('expired-') &&
      receipt.status !== 'expired' &&
      !receiptMayBeLive(receipt),
  );

  if (unsent.length) {
    job = await updateAuthorizationJob(
      job.id,
      current => {
        const transactions = {...current.transactions};
        for (const [key, receipt] of unsent) {
          if (transactions[key]?.txid === receipt.txid) delete transactions[key];
        }
        return {...current, transactions};
      },
      context,
    );
  }

  if (cancelled) {
    // A cancelled removal cannot be recalled once broadcast. Follow it until
    // it confirms or can no longer do so.
    for (const [key, receipt] of Object.entries(job.transactions || {})) {
      if (key.startsWith('expired-') || !receiptMayBeLive(receipt)) continue;
      const status = await getAuthorizationTransactionStatus(receipt, context, {
        checkExpiry: true,
      });
      if (status === 'expired') {
        job = await updateAuthorizationJob(
          job.id,
          current =>
            current.transactions?.[key]?.txid === receipt.txid
              ? {
                  ...current,
                  transactions: {
                    ...current.transactions,
                    [key]: {...receipt, status},
                  },
                }
              : current,
          context,
        );
      }
    }
  }

  const live = Object.entries(job.transactions || {}).some(
    ([key, receipt]) => !key.startsWith('expired-') && receiptMayBeLive(receipt),
  );
  if (!live && (cancelled || !Object.keys(job.transactions || {}).length)) {
    const discarded = await discardIdleRemovalJob(
      job.id,
      context,
      current =>
        current.status !== STATUS.COMPLETE &&
        !Object.entries(current.transactions || {}).some(
          ([key, receipt]) =>
            !key.startsWith('expired-') && receiptMayBeLive(receipt),
        ) &&
        (current.status === STATUS.CANCELLED ||
          !Object.keys(current.transactions || {}).length),
    );
    if (discarded || cancelled) {
      return {job, settled: {...summarizeAuthorizationJob(job), discarded}};
    }
  }

  return {job};
};

export const reconcileAuthorizationJob = async (jobId, options) => {
  const context = captureAuthorizationContext(options);
  let job = await getAuthorizationJob(jobId, context);

  if (job.kind === 'removal') {
    if (authorizationJobBusyElsewhere(jobId, context)) {
      return summarizeAuthorizationJob(job);
    }
    const removal = await settleRemovalJob(job, context);
    if (removal.settled) return removal.settled;
    job = removal.job;

    if (job.targets.kind === 'storage-keys') {
      const {reconcileStorageRemoval} = require('./storageManagement');
      return reconcileStorageRemoval(job, context);
    }
    return reconcileAuthorizationRemoval(job, context);
  }

  job = await reconcileSupersededTransactions(job, context);

  // Classify each saved receipt once. Only a transaction that may have been
  // handed off is ever waited for; anything else returns the job to review.
  const statuses = new Map();
  const settle = async key => {
    if (statuses.has(key)) return statuses.get(key);

    const saved = job.transactions[key];
    const cancelled = job.status === STATUS.CANCELLED;
    const open = !jobClosed(job) && !job.responseHex && !job.grantConfirmed;
    let status;

    if (saved.status === 'expired') {
      status = 'expired';
    } else if ((open || cancelled) && saved.rawTx && !receiptMayBeLive(saved)) {
      // The wallet stopped between signing and handoff. Nothing was sent.
      // While its own operation is still running, that handoff is yet to come.
      if (authorizationJobBusyElsewhere(jobId, context)) {
        statuses.set(key, 'pending');
        return 'pending';
      }
      status = 'unsent';
    } else {
      status = await getAuthorizationTransactionStatus(saved, context, {
        checkExpiry: open || cancelled,
      });
    }

    if (status === 'unsent' || (status === 'expired' && saved.status !== 'expired')) {
      job = await updateAuthorizationJob(
        jobId,
        current => {
          if (current.transactions?.[key]?.txid !== saved.txid) return current;
          if (jobClosed(current) || current.responseHex) {
            // After cancellation, track signed transactions until they confirm
            // or expire. Keep an expired receipt, but release reservations and
            // recovery notifications once it can no longer reach the chain.
            const transactions = {...current.transactions};
            if (status === 'unsent') delete transactions[key];
            else transactions[key] = {...saved, status};
            return {...current, transactions};
          }
          return withoutAuthorizationReceipt(
            current,
            key,
            status === 'unsent' ? SUBMISSION_INTERRUPTED : SUBMISSION_EXPIRED,
          );
        },
        context,
      );
    }

    statuses.set(key, status);
    return status;
  };
  const confirmed = async key => (await settle(key)) === 'confirmed';

  // Storage on another chain may have confirmed even if the grant was never sent.
  for (const batch of job.authorizationPlan?.foreignStorageUpdates || []) {
    const key = `storage-${batch.systemID}`;
    if (
      job.transactions?.[key] &&
      !job.managedStorageSystems?.includes(batch.systemID) &&
      (await confirmed(key))
    ) {
      job = await registerConfirmedStorage(job, batch.systemID, context);
    }
  }

  let receiptConfirmed;
  let recoveredGift = false;
  if (
    job.authorizationPlan &&
    job.hasGift &&
    !job.giftConfirmed &&
    job.transactions?.[GRANT_RECEIPT_KEY]
  ) {
    receiptConfirmed = await confirmed(GRANT_RECEIPT_KEY);
    if (receiptConfirmed) {
      // Local cancellation cannot strand donated assets already transferred in
      // the saved batch. Recovery verifies final ownership without re-submitting.
      const {reconcileAuthorizationGift} = require('./plan');
      job = await reconcileAuthorizationGift(job, context);
      recoveredGift = job.giftConfirmed === true;
    }
  }

  if (
    job.status === STATUS.CANCELLED &&
    job.authorizationPlan &&
    job.storageBindings?.length &&
    !job.storageIdentitiesManaged &&
    job.transactions?.[GRANT_RECEIPT_KEY] &&
    (receiptConfirmed ?? (await confirmed(GRANT_RECEIPT_KEY)))
  ) {
    // Keep confirmed storage manageable after the user stops the request.
    await withAuthorizationReadScope(context, scoped =>
      checkSetup(job, scoped),
    );
    const {recordAuthorizationStorageIdentities} = require('./plan');
    job = await recordAuthorizationStorageIdentities(job, context);
    await refreshLinkedIdentityWallet(
      authorizationSource(job.systemId, context).coin.id,
      context,
    );
    assertAuthorizationContext(context);
    job = await updateAuthorizationJob(
      jobId,
      {storageIdentitiesManaged: true},
      context,
    );
  }

  if (
    job.status === STATUS.COMPLETE ||
    job.status === STATUS.CANCELLED ||
    job.responseHex ||
    (job.outcome != null && job.outcome !== AppAuthorizationOutcome.SUCCESS)
  ) {
    if (recoveredGift) {
      job = await updateAuthorizationJob(
        jobId,
        {
          giftConfirmed: true,
          unresolvedGiftIdentities: [],
          storageIdentitiesManaged: job.storageIdentitiesManaged === true,
          userIdentityLinked: job.userIdentityLinked === true,
        },
        context,
      );
    }

    return summarizeAuthorizationJob(job);
  }

  if (job.transactions?.[GRANT_RECEIPT_KEY]) {
    if (!(receiptConfirmed ?? (await confirmed(GRANT_RECEIPT_KEY)))) {
      // A grant that was never sent or has expired is already back in review.
      if (
        !job.transactions?.[GRANT_RECEIPT_KEY] ||
        (job.status === STATUS.WAITING_FOR_GRANT && job.grantConfirmed !== true)
      ) {
        return summarizeAuthorizationJob(job);
      }

      job = await updateAuthorizationJob(
        jobId,
        current =>
          current.status === STATUS.CANCELLED ||
          current.status === STATUS.COMPLETE
            ? current
            : {
                ...current,
                grantConfirmed: false,
                status: STATUS.WAITING_FOR_GRANT,
              },
        context,
      );
      return summarizeAuthorizationJob(job);
    }

    // Once linked and recorded, the grant will be verified again at signing.
    if (
      job.grantConfirmed &&
      job.userIdentityLinked &&
      (!job.storageBindings?.length || job.storageIdentitiesManaged) &&
      job.status === STATUS.RESPONSE_READY
    ) {
      return summarizeAuthorizationJob(job);
    }

    const controlledUser = await withAuthorizationReadScope(context, scoped =>
      checkConfirmedGrant(job, scoped),
    );

    const source = authorizationSource(job.systemId, context);
    const userWasLinked = job.userIdentityLinked;
    const {recordAuthorizationStorageIdentities} = require('./plan');
    const alreadyManaged = job.storageIdentitiesManaged;
    job = await recordAuthorizationStorageIdentities(
      job,
      context,
      [],
      userWasLinked
        ? []
        : [
            {
              ...controlledUser,
              identity: {
                ...controlledUser.identity,
                identityaddress: job.selectedIdentity.identityID,
              },
            },
          ],
    );

    if (!userWasLinked || (!alreadyManaged && job.storageIdentitiesManaged)) {
      await refreshLinkedIdentityWallet(source.coin.id, context);
      assertAuthorizationContext(context);
    }

    job = await updateAuthorizationJob(
      jobId,
      current => {
        const next = {
          ...current,
          grantConfirmed: true,
          ...(recoveredGift
            ? {giftConfirmed: true, unresolvedGiftIdentities: []}
            : {}),
          userIdentityLinked: true,
          storageIdentitiesManaged: job.storageIdentitiesManaged === true,
          status:
            current.status === STATUS.CANCELLED ||
            current.status === STATUS.COMPLETE
              ? current.status
              : STATUS.RESPONSE_READY,
        };
        delete next.lastSubmissionError;
        return next;
      },
      context,
    );
  } else if (
    job.status !== STATUS.EXPIRED &&
    job.expiryTime <= Math.floor(Date.now() / 1000)
  ) {
    job = await updateAuthorizationJob(
      jobId,
      current =>
        current.status === STATUS.CANCELLED ||
        current.status === STATUS.COMPLETE ||
        current.transactions?.[GRANT_RECEIPT_KEY]
          ? current
          : {...current, status: STATUS.EXPIRED},
      context,
    );
  }

  return summarizeAuthorizationJob(job);
};

// Older jobs may already hold a signed response. Check its requested system too.
const requestForAuthorizationResponse = job => {
  const request = requestFromAuthorizationJob(job);
  if (job.outcome == null || job.outcome === AppAuthorizationOutcome.SUCCESS) {
    assertAppEncryptionSystem(request, job.selectedIdentity);
  }
  return request;
};

export const prepareAuthorizationResponse = async (jobId, options) => {
  const context = captureAuthorizationContext(options);

  return withAuthorizationJob(jobId, context, async context => {
    let job = await getAuthorizationJob(jobId, context);
    assertNotCancelled(job);
    const request = requestForAuthorizationResponse(job);

    // Retries reuse the signed bytes, including any encrypted channel details.
    if (job.responseHex) return summarizeAuthorizationJob(job);

    // The only response this wallet ever signs reports a confirmed approval.
    const outcome = AppAuthorizationOutcome.SUCCESS;
    if (!job.grantConfirmed) {
      // Signing rechecks the full grant after encryption and any unlock prompt.
      await reconcileAuthorizationJob(jobId, context);
      job = await getAuthorizationJob(jobId, context);
      if (!job.grantConfirmed) {
        await resumeGrantSubmission(job, context);
        throw new Error('Wait for the authorization transaction to confirm.');
      }
    }

    const userContext = responseIdentityControlContext(
      job,
      job.selectedIdentity,
      context,
    );
    const user = await assertIndependentIdentityControl(
      job.selectedIdentity,
      userContext,
    );

    let appEncryptionResponse;
    // A grant submitted on time may confirm after the request expires.
    const {appEncryption} = validateAppAuthorizationRequest(request, {
      checkExpiry: false,
    });

    if (appEncryption) {
      await assertAppEncryptionUser(
        request,
        job.selectedIdentity,
        context,
        user,
      );

      const {
        deriveEncryptedAppEncryptionResponse,
        buildEncryptedAppEncryptionResponseDetail,
      } = require('../deeplink/handlers/appEncryptionRequestHandler');
      const requestHash = request.getRawDataSha256(true).toString('hex');
      const binding = JSON.stringify(job.selectedIdentity);
      let saved = job.appEncryptionResponse;

      if (
        saved &&
        (saved.requestHash !== requestHash || saved.user !== binding)
      ) {
        throw new Error(
          'The saved encryption channel belongs to a different authorization.',
        );
      }

      if (!saved) {
        const source = authorizationSource(
          request.signature.systemID.toIAddress(),
          context,
        );
        const result = await deriveEncryptedAppEncryptionResponse({
          encryptionRequest: appEncryption,
          responseSignerID: job.selectedIdentity.identityID,
          coinObj: source.coin,
          appScopeID: request.appOrDelegatorID.toIAddress(),
          context: {
            ...context,
            assertActive: () => assertAuthorizationContext(context),
          },
        });
        saved = {
          requestHash,
          user: binding,
          descriptor: result.encryptedDescriptorJson,
        };

        // Save the encrypted channel with the signed response after verification.
        job = {...job, appEncryptionResponse: saved};
      }

      appEncryptionResponse = buildEncryptedAppEncryptionResponseDetail(
        appEncryption,
        DataDescriptor.fromJson(saved.descriptor),
      );
    }

    let response = createAppAuthorizationResponse(request, {
      user: {...job.selectedIdentity, parentID: user.identity.parent},
      outcome,
      ...(appEncryptionResponse ? {appEncryptionResponse} : {}),
      ...(job.storageBindings?.length
        ? {
            storageIDs: job.storageBindings.map(binding => ({
              storageID: CompactIAddressObject.fromAddress(binding.storageID),
              systemID:
                binding.storageSystemID &&
                binding.storageSystemID !== job.systemId
                  ? CompactIAddressObject.fromAddress(binding.storageSystemID)
                  : undefined,
            })),
          }
        : {}),
    });
    response = await encryptGenericResponseDetails({request, response});

    // Unlock first so any time spent in the prompt precedes the final checks.
    const keys = [];
    let grantUnconfirmed = false;

    try {
      const {height} = await withAuthorizationReadScope(
        context,
        async context => {
          const finalUserContext = responseIdentityControlContext(
            job,
            job.selectedIdentity,
            context,
          );
          const signingUser = await withIndependentIdentitySigningKeys(
            job.selectedIdentity,
            finalUserContext,
            key => keys.push(key),
          );

          {
            const currentJob = await getAuthorizationJob(jobId, context);
            if (
              currentJob.status === STATUS.CANCELLED ||
              (currentJob.outcome != null &&
                currentJob.outcome !== AppAuthorizationOutcome.SUCCESS)
            ) {
              throw new Error('This authorization was cancelled.');
            }

            grantUnconfirmed = !(await confirmAuthorizationTransaction(
              currentJob.transactions?.[GRANT_RECEIPT_KEY],
              context,
            ));
            if (grantUnconfirmed) {
              throw new Error(
                'Wait for the authorization transaction to confirm.',
              );
            }
            await checkConfirmedGrant(currentJob, context);
          }

          const source = authorizationSource(
            job.selectedIdentity.systemID,
            context,
          );
          const height = await source.client.getCurrentHeight();
          assertAuthorizationContext(context);
          const currentUser = await assertIndependentIdentityControl(
            job.selectedIdentity,
            finalUserContext,
          );
          if (!sameRevision(signingUser, currentUser)) {
            throw new Error(
              'Your response-signing identity changed. Review its current authority before preparing the response.',
            );
          }

          return {height};
        },
      );

      response.setSigned();
      const hash = response.getDetailsIdentitySignatureHash(height);
      const signature = new IdentitySignature(
        networks.verus,
        IDENTITY_SIGNATURE_VERSION,
        EHashTypes.HASH_SHA256,
        height,
        [],
        job.selectedIdentity.systemID,
        job.selectedIdentity.identityID,
      );
      keys.forEach(key => signature.signHashOffline(hash, key));

      const bytes = Buffer.alloc(
        IDENTITY_SIGNATURE_HEADER_BYTES +
          IDENTITY_COMPACT_SIGNATURE_BYTES * signature.signatures.length,
      );
      signature.toBuffer(bytes);
      response.signature.signatureAsVch = bytes;

      // Export and callback delivery both reuse these exact signed bytes.
      job = await updateAuthorizationJob(
        jobId,
        {
          ...(appEncryptionResponse
            ? {appEncryptionResponse: job.appEncryptionResponse}
            : {}),
          responseHex: response.toBuffer().toString('hex'),
          status: STATUS.RESPONSE_READY,
        },
        context,
      );

      return summarizeAuthorizationJob(job);
    } catch (error) {
      if (grantUnconfirmed) {
        // A reorganization can return the grant to pending during preparation.
        await updateAuthorizationJob(
          jobId,
          current => ({
            ...current,
            grantConfirmed: false,
            status:
              current.status === STATUS.CANCELLED ||
              current.status === STATUS.COMPLETE
                ? current.status
                : STATUS.WAITING_FOR_GRANT,
          }),
          context,
        );
      }
      throw error;
    } finally {
      keys.length = 0;
    }
  });
};

// Cancelling is always available and purely local: one write to the saved job,
// with no chain read, signature or message to the app. A transaction already
// handed to the network cannot be recalled, so its receipt stays and later
// reconciliation still records any identity, storage or grant it produces.
export const cancelAuthorization = async (jobId, _selectedIdentity, options) => {
  const context = captureAuthorizationContext(options);

  return withAuthorizationJob(
    jobId,
    context,
    async context => {
      const saved = await updateAuthorizationJob(
        jobId,
        job => {
          if (
            job.status === STATUS.COMPLETE ||
            job.status === STATUS.CANCELLED
          ) {
            return job;
          }

          // A transaction that was signed but never handed off cannot be sent
          // once the job is cancelled. Dropping it releases its reservations.
          const transactions = Object.fromEntries(
            Object.entries(job.transactions || {}).filter(
              ([, receipt]) => !receipt.rawTx || receiptMayBeLive(receipt),
            ),
          );
          const next = {
            ...job,
            ...(job.transactions ? {transactions} : {}),
            status: STATUS.CANCELLED,
          };
          delete next.lastSubmissionError;
          return next;
        },
        context,
      );

      if (saved.kind === 'removal') {
        // Nothing of an unsent removal is worth keeping in the journal.
        try {
          await discardIdleRemovalJob(jobId, context);
        } catch (_) {
          // The removal is already cancelled. Later refreshes repeat this.
        }
        return summarizeAuthorizationJob(saved);
      }

      await completePendingRequest(saved);
      return localAuthorizationReview(saved);
    },
    {cancel: true},
  );
};

const preparedResponseFromJob = async (job, request, context) => {
  assertNotCancelled(job);

  if (!job.responseHex) {
    throw new Error('Prepare the authorization response first.');
  }
  if (!/^(?:[0-9a-f]{2})+$/i.test(job.responseHex)) {
    throw new Error('The saved response is invalid.');
  }

  // Verify that the saved bytes round-trip and identify the original request.
  const response = new GenericResponse({
    details: [],
    requestDelegateSystemID: job.systemId,
  });
  const bytes = Buffer.from(job.responseHex, 'hex');
  if (
    response.fromBuffer(bytes) !== bytes.length ||
    !response.toBuffer().equals(bytes) ||
    !response.requestHashType?.eqn(EHashTypes.HASH_SHA256) ||
    !response.requestHash?.equals(request.getRawDataSha256(true))
  ) {
    throw new Error('The saved response is invalid.');
  }

  if (
    (job.outcome == null || job.outcome === AppAuthorizationOutcome.SUCCESS) &&
    assertAppEncryptionSystem(request, job.selectedIdentity)
  ) {
    const signer = getGenericResponseSigner(response);
    if (
      !signer ||
      signer.identityID !== job.selectedIdentity?.identityID ||
      signer.systemID !== job.selectedIdentity.systemID
    ) {
      throw new Error(
        'The saved encryption response does not match its selected user identity.',
      );
    }

    // The response can outlive its grant, including after a failed first delivery.
    // Completed jobs retain the grant ID even after the signing plan is discarded.
    if (!job.grantID) {
      throw new Error('The saved encryption response has no authorization grant.');
    }

    const grant = await assertPreparedAppEncryptionGrant(
      request,
      signer,
      context,
      job.grantID,
    );

    // The same request can be approved on another device with different storage.
    // Older completed jobs retained only the delegate revision and storage list.
    if (
      !sameRevision(grant.data.delegateRevision, job.approvedDelegate) ||
      (job.approvedDelegator &&
        !sameRevision(grant.data.delegatorRevision, job.approvedDelegator)) ||
      !verifyAppAuthorizationStorageManifest(grant, managementRecords(job), job.systemId)
    ) {
      throw new Error('The active grant differs from the approval in this response.');
    }
  }

  return response;
};

// Explicit reads observe the same release and cancellation checks as delivery.
export const loadPreparedAuthorizationResponse = async (jobId, options) => {
  const context = captureAuthorizationContext(options);

  return withAuthorizationJob(jobId, context, async context => {
    const job = await getAuthorizationJob(jobId, context);
    const response = await preparedResponseFromJob(
      job,
      requestForAuthorizationResponse(job),
      context,
    );
    assertAuthorizationContext(context);
    return response;
  });
};

export const deliverAuthorizationResponse = async (
  jobId,
  options,
  onManualExport,
) => {
  const context = captureAuthorizationContext(options);
  await prepareAuthorizationResponse(jobId, context);

  return withAuthorizationJob(jobId, context, async context => {
    const job = await getAuthorizationJob(jobId, context);

    // The user can cancel between preparation and delivery. Read the job again
    // under the delivery lock before handing the saved bytes to the callback.
    const request = requestForAuthorizationResponse(job);
    const response = await preparedResponseFromJob(job, request, context);
    assertAuthorizationContext(context);

    if (onManualExport && !getGenericResponseUri(request.responseURIs)) {
      onManualExport(response);
    } else {
      await deliverGenericResponse(request, response);
    }
    assertAuthorizationContext(context);

    // Record delivery after the callback returns. A suspended wallet can retry.
    const completed = await updateAuthorizationJob(
      jobId,
      current =>
        current.status === STATUS.CANCELLED
          ? current
          : {...current, status: STATUS.COMPLETE},
      context,
    );
    await completePendingRequest(completed);
    return summarizeAuthorizationJob(completed);
  });
};

const REMOVAL_RECEIPT_KEY = 'remove-grants';

const reconcileAuthorizationRemoval = async (job, context) => {
  if (job.status === STATUS.COMPLETE) return summarizeAuthorizationJob(job);

  const {pendingRemovalReview} = require('./storageManagement');
  const pending = await pendingRemovalReview(
    job,
    [REMOVAL_RECEIPT_KEY],
    context,
  );
  if (pending) return pending;

  // Verify each affected user has lost the grant before marking removal complete.
  invalidateAuthorizationCredentials();
  await withAuthorizationReadScope(context, async scoped => {
    for (const user of job.targets.users) {
      // The removal is already confirmed. Unreadable entries are not grants and
      // must not keep this job open.
      const view = await loadAuthorizationCredentials(user, scoped, {
        tolerateUnreadable: true,
      });
      if (
        view.grants.some(entry =>
          job.targets.grantIDs.includes(entry.record.data.grantID),
        )
      ) {
        throw new Error(
          'App approval is still present. Refresh its effective records before continuing.',
        );
      }
    }
  });

  return summarizeAuthorizationJob(
    await updateAuthorizationJob(job.id, {status: STATUS.COMPLETE}, context),
  );
};

// Remove this app and delegate's grants from each selected user identity.
export const revokeAuthorization = async (user, appID, delegateID, options) => {
  const {preserveInheritedStorageSystems} = require('./storageManagement');
  const appSystemID = options?.appSystemID ?? user.systemID;
  const delegateSystemID = options?.delegateSystemID ?? user.systemID;
  const context = captureAuthorizationContext(options);
  const views = [];

  const maintenanceUsers = authorizationMaintenanceUsers(user, options);
  let unreadable;

  for (const selectedUser of maintenanceUsers) {
    let view;
    try {
      // Undecodable entries are skipped so the readable grants can be revoked.
      view = await loadAuthorizationCredentials(selectedUser, context, {
        tolerateUnreadable: true,
      });
    } catch (error) {
      // One unreadable related identity must not block revoking the others.
      if (error?.code === 'SESSION_CHANGED' || maintenanceUsers.length === 1) {
        throw error;
      }
      unreadable = unreadable || error;
      continue;
    }
    const grants = view.grants.filter(
      entry =>
        entry.identities?.appID === appID &&
        entry.identities?.delegateID === delegateID &&
        entry.record.getDelegateSystemID(view.rootSystemID) ===
          delegateSystemID &&
        entry.record.getDelegatorSystemID(view.rootSystemID) === appSystemID,
    );
    if (grants.length) views.push({user: selectedUser, view, grants});
  }

  const grants = views.flatMap(view => view.grants);
  if (!grants.length) {
    if (unreadable) throw unreadable;
    return {pending: false};
  }

  // Stable grant IDs and stored values identify the same removal on retry.
  const grantIDs = [
    ...new Set(grants.map(entry => entry.record.data.grantID)),
  ].sort();
  const targets = {
    appID,
    appSystemID,
    delegateID,
    delegateSystemID,
    users: views.map(view => view.user),
    grantIDs,
    values: grants
      .map(
        entry =>
          `${entry.source.outerKey}:${entry.source.storedValue.toString(
            'hex',
          )}`,
      )
      .sort(),
  };

  const job = await createAuthorizationMaintenanceJob(user, targets, context);
  return withAuthorizationJob(job.id, context, async () => {
    const updates = [];

    for (const {user: selectedUser, view, grants} of views) {
      // Retained storage must still resolve to the same chain after its grant
      // is removed. Qualify inherited nonroot systems in this same update.
      const {entries, records} = preserveInheritedStorageSystems(view, grants);
      const additions = records.length
        ? await encryptAuthorizationCredentials(selectedUser, records, context)
        : {};

      updates.push({
        identityID: selectedUser.identityID,
        reviewedRevision: view.identity,
        contentmultimap: {
          ...additions,
          [ContentMultiMapRemoveKey.vdxfid]: buildAuthorizationRemovals(
            entries,
          ).map(removal => ({
            [ContentMultiMapRemoveKey.vdxfid]: removal.toJson(),
          })),
        },
      });
    }

    const receipt = await submitAuthorizationIdentityUpdate(
      job.id,
      {
        ...user,
        updates,
        signingIdentities: views.map(view => view.user),
        receiptKey: REMOVAL_RECEIPT_KEY,
        feeType: 'removal',
        beforeSend: async () => {
          for (const {user: selectedUser, view} of views) {
            await assertIndependentIdentityControl(selectedUser, context);
            await assertAuthorizationCredentialsCurrent(view, context);
          }
        },
      },
      context,
    );

    invalidateAuthorizationCredentials();
    const saved = await updateAuthorizationJob(
      job.id,
      {status: STATUS.WAITING_FOR_REMOVAL},
      context,
    );
    const result = await reconcileAuthorizationRemoval(saved, context);

    return {
      txid: receipt.txid,
      jobId: job.id,
      pending: result.status !== STATUS.COMPLETE,
    };
  });
};
