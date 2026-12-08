import {
  AuthorizationCredential,
  AuthorizationStorageBindingCredential,
  ContentMultiMapRemoveKey,
  IDENTITY_FLAG_TOKENIZED_CONTROL,
  verifyAppAuthorizationStorageManifest,
} from 'verus-typescript-primitives';
import {loadIdentityRevision, normalizeIdentityKeyID} from 'verusid-ts-client';
import {
  assertAuthorizationCredentialsCurrent,
  buildAuthorizationRemovals,
  encryptAuthorizationCredentials,
  invalidateAuthorizationCredentials,
  loadAuthorizationCredentials,
} from './credentials';
import {
  assertIndependentIdentityControl,
  authorizationContext,
  authorizationSource,
  inspectIndependentIdentityControl,
  walletAuthorizationKeys,
} from './controls';
import store from '../../store';
import {requestServiceStoredData} from '../auth/authBox';
import {VERUSID_SERVICE_ID} from '../constants/services';
import {VRPC} from '../constants/intervalConstants';
import {
  markVerusIdAsStorage,
  withLinkedVerusId,
} from '../../actions/actions/services/dispatchers/verusid/verusid';
import {modifyServiceStoredDataForUser} from '../../actions/actions/services/dispatchers/services';
import {refreshLinkedIdentityWallet} from '../identityManagement/unlinkAfterUpdate';
import {
  AUTHORIZATION_STATUS,
  assertAuthorizationContext,
  captureAuthorizationContext,
  createAuthorizationMaintenanceJob,
  findPendingStorageRemoval,
  getAuthorizationJob,
  summarizeAuthorizationJob,
  updateAuthorizationJob,
  withAuthorizationJob,
} from './jobs';
import {
  confirmAuthorizationTransaction,
  getAuthorizationTransactionStatus,
  submitAuthorizationIdentityUpdate,
} from './transactions';
import {authorizationStorageOwnerKey} from './reviewSelections';
import {GRANT_RECEIPT_KEY, STORAGE_ACCESS_STATE} from './constants';

const STORAGE_REMOVAL_KIND = 'storage-keys';
const MANAGEMENT_RECEIPT_KEY = 'storage-management';
const SINGLE_SIGNATURE = 1;

const removalReceiptKey = (user, systemID) =>
  systemID === user.systemID
    ? MANAGEMENT_RECEIPT_KEY
    : `${MANAGEMENT_RECEIPT_KEY}-${systemID}`;

const checkStorageChain = async (source, systemID, context) => {
  const info = await source.rpc.getInfo();
  assertAuthorizationContext(context);
  if (info?.error || info?.result?.chainid !== systemID) {
    throw new Error('Unable to verify the configured storage network.');
  }
};

const relationshipID = data => `${data.grantID}:${data.relationshipIndex}`;
const userKey = user => `${user.systemID}:${user.identityID}`;

// Problems accompany a list without becoming one of its rows.
const withProblems = (list, problems) =>
  Object.defineProperty(list, 'problems', {value: problems, enumerable: false});

const isSessionChange = error => error?.code === 'SESSION_CHANGED';
// The wallet does not control an identity, as opposed to a read that failed.
const isIdentityControlError = error =>
  error?.code === 'IDENTITY_CONTROL_UNAVAILABLE' ||
  error?.code === 'IDENTITY_KEYS_UNAVAILABLE';
const storageIdentityID = binding =>
  `${binding.storageSystemID}:${binding.storageID}`;

// A retained binding loses its grant's default after that approval is deleted.
// Resolve inheritance separately from manifest completeness so cleanup remains
// possible even when an approval's complete storage set is unavailable.
export const resolveAuthorizationStorageSystem = (view, record) => {
  if (record.data.storageSystemID !== undefined) return record.getSystemID();

  const systems = new Set(
    view.grants
      .filter(entry => entry.record.data.grantID === record.data.grantID)
      .map(entry => entry.record.getDelegateSystemID(view.rootSystemID)),
  );
  if (systems.size > 1) {
    throw new Error(
      'The storage record has conflicting inherited networks. Review the app’s approvals before removing access.',
    );
  }

  return record.getSystemID(
    systems.size ? systems.values().next().value : view.rootSystemID,
  );
};

/**
 * Collapse identical ciphertext copies, rejecting contradictory portable maps.
 *
 * The default read is strict and is the one used when selecting storage for a
 * new authorization. Listing and removal pass `{tolerant: true}`: a bad record
 * is then reported in the returned array's `problems` and marked with
 * `recordProblem`, while every other relationship stays listed and removable.
 */
export const readStorageRelationships = (view, {tolerant = false} = {}) => {
  const bindings = new Map();
  const checkedGrants = new Set();
  const badGrants = new Map();
  const problems = [];
  const fail = (message, detail) => {
    if (!tolerant) throw new Error(message);
    problems.push({message, ...detail});
  };
  const payloadFor = record =>
    JSON.stringify(
      new AuthorizationStorageBindingCredential({
        ...record.data,
        storageSystemID: resolveAuthorizationStorageSystem(view, record),
      }).toPayload(),
    );

  for (const {record} of view.storageBindings) {
    if (!(record instanceof AuthorizationStorageBindingCredential)) {
      fail('Invalid storage-management binding.');
      continue;
    }

    let payload;
    try {
      payload = payloadFor(record);
    } catch (error) {
      if (!tolerant) throw error;
      // Its network cannot be established, so it cannot be matched to a
      // storage identity. It is neither listed nor removed.
      problems.push({message: error.message, grantID: record.data.grantID});
      continue;
    }

    const id = `${record.data.grantID}:${record.recordID}`;
    const previous = bindings.get(id);
    if (previous && previous.payload !== payload) {
      const message =
        'Conflicting storage-management records require review before removing any signing key.';
      fail(message, {grantID: record.data.grantID});
      // Keep both copies. Each names a storage identity the user may need to
      // take back, and removal only ever deletes the copy for that identity.
      previous.problem = message;
      bindings.set(`${id}:${payload}`, {record, payload, problem: message});
      continue;
    }

    bindings.set(id, {record, payload, problem: previous?.problem});
  }

  // Each binding is independently sufficient for cleanup. The grant's manifest
  // governs authorization, but removing one storage relationship can leave
  // other bindings behind after that grant has been deleted.
  const relationships = [...bindings.values()].map(({record, problem}) => {
    const binding = record.data;
    const grants = view.grants.filter(
      entry => entry.record.data.grantID === binding.grantID,
    );
    const grant = grants[0];
    const delegateSystemID = grant?.record.getDelegateSystemID(
      view.rootSystemID,
    );
    const storageSystemID = resolveAuthorizationStorageSystem(view, record);

    if (grant && !checkedGrants.has(binding.grantID)) {
      const grantPayload = entry =>
        JSON.stringify(
          new AuthorizationCredential({
            ...entry.record.data,
            delegateSystemID: entry.record.getDelegateSystemID(
              view.rootSystemID,
            ),
          }).toPayload(),
        );
      const payload = grantPayload(grant);
      const siblings = [...bindings.values()]
        .map(item => item.record)
        .filter(item => item.data.grantID === binding.grantID);
      const conflicting = grants.some(entry => grantPayload(entry) !== payload);
      let complete = false;
      try {
        complete =
          !conflicting &&
          verifyAppAuthorizationStorageManifest(
            grant.record,
            siblings,
            view.rootSystemID,
          );
      } catch (error) {
        if (!tolerant) throw error;
      }

      if (!complete) {
        const message =
          'Storage-management records are incomplete or conflicting. Restore the complete storage bindings before removing access.';
        fail(message, {grantID: binding.grantID});
        badGrants.set(binding.grantID, {message, conflicting});
      }
      checkedGrants.add(binding.grantID);
    }

    const badGrant = badGrants.get(binding.grantID);
    const recordProblem = problem || badGrant?.message;
    // Contradictory copies of one approval cannot name its app reliably.
    const identities = badGrant?.conflicting ? undefined : grant?.identities;

    return {
      ...binding,
      storageSystemID,
      orphaned: !grant,
      approvalUnknown: !!grant && !identities,
      appID: identities?.appID,
      appSystemID: grant?.record.getDelegatorSystemID(view.rootSystemID),
      delegateSystemID,
      delegateID: identities?.delegateID,
      ...(recordProblem ? {recordProblem} : {}),
    };
  });

  return tolerant ? withProblems(relationships, problems) : relationships;
};

/**
 * Portable maps remain discoverable even after their app grants were deleted.
 * A bad management record never hides the others: it is reported in the
 * result's `problems` and the affected rows carry `recordProblem`.
 */
export const listAuthorizationStorageAccess = async (
  user,
  options,
  suppliedView,
) => {
  const context = authorizationContext(
    captureAuthorizationContext(options),
    user,
  );
  const view =
    suppliedView ||
    (await loadAuthorizationCredentials(user, context, {
      tolerateUnreadable: true,
    }));
  assertAuthorizationContext(context);
  const read = readStorageRelationships(view, {tolerant: true});
  const problems = [...read.problems];
  let relationships = [...read];

  // After a restore, the user's portable records may be the only evidence of
  // storage ownership. Verify their source before adjusting local wallet links.
  if (
    view.source?.identityID !== user.identityID ||
    view.source?.systemID !== user.systemID ||
    view.storageBindings.some(
      entry =>
        entry.source?.identityID !== user.identityID ||
        entry.source?.systemID !== user.systemID,
    )
  ) {
    throw new Error(
      'Storage-management records must belong to the selected identity and network.',
    );
  }

  // A user identity is never its own storage. Such a record is not listed and
  // never changes a wallet link, but the user's other storage stays manageable.
  const selfBound = binding =>
    binding.storageSystemID === user.systemID &&
    binding.storageID === user.identityID;
  if (relationships.some(selfBound)) {
    problems.push({
      message:
        'Storage-management records must belong to the selected identity and network.',
    });
    relationships = relationships.filter(binding => !selfBound(binding));
  }

  const ownerSource = authorizationSource(user.systemID, context);

  for (const systemID of new Set(
    relationships.map(binding => binding.storageSystemID),
  )) {
    let source;

    try {
      source = authorizationSource(systemID, context);
      if (!!source.coin.testnet !== !!ownerSource.coin.testnet) continue;
      if (systemID !== user.systemID) {
        await checkStorageChain(source, systemID, context);
      }
    } catch (error) {
      assertAuthorizationContext(context);
      // The portable record remains visible when this wallet has no matching
      // endpoint; inspection reports the unavailable chain on its own row.
      if (systemID !== user.systemID && error.code !== 'SESSION_CHANGED') {
        continue;
      }
      throw error;
    }

    const ownerKey = authorizationStorageOwnerKey(user, systemID);
    const localRelationships = relationships.filter(
      binding => binding.storageSystemID === systemID,
    );
    const {coin} = source;
    const data = await requestServiceStoredData(VERUSID_SERVICE_ID);
    assertAuthorizationContext(context);

    const storageIDs = new Set(
      localRelationships.map(binding => binding.storageID),
    );
    // A flagged record is listed so its storage can be taken back, but it
    // never changes how this wallet classifies or links an identity.
    const trustedIDs = new Set(
      localRelationships
        .filter(binding => !binding.recordProblem)
        .map(binding => binding.storageID),
    );
    const linked = data.linked_ids?.[coin.id] || {};
    const knownStorage = data.storage_ids?.[coin.id] || {};
    const walletKeys = new Set(
      walletAuthorizationKeys(
        store.getState().authentication.activeAccount,
        !!coin.testnet,
      ).map(key => key.keyID),
    );

    // A reclaimed identity stays in the wallet while all its primary keys
    // belong to this profile, even if another user still has an old binding.
    for (const identityID of storageIDs) {
      if (!Object.prototype.hasOwnProperty.call(linked, identityID)) continue;
      const current = await loadIdentityRevision(source, {
        identityID,
        systemID,
      });
      assertAuthorizationContext(context);

      const primary = current.identity.primaryaddresses;
      if (
        current.status === 'active' &&
        current.blockheight > 0 &&
        primary.length &&
        primary.every(address => {
          try {
            return walletKeys.has(normalizeIdentityKeyID(address));
          } catch (_) {
            return false;
          }
        })
      ) {
        storageIDs.delete(identityID);
      }
    }

    relationships = relationships.filter(
      binding =>
        binding.storageSystemID !== systemID ||
        storageIDs.has(binding.storageID),
    );
    const unclassified = [...storageIDs].filter(
      identityID =>
        trustedIDs.has(identityID) &&
        (Object.prototype.hasOwnProperty.call(linked, identityID) ||
          !knownStorage[identityID]?.userIdentityIDs?.includes(ownerKey)),
    );

    // Classification can commit before the wallet refresh finishes. On retry,
    // look for a stale wallet row even when the storage record already exists.
    const state = store.getState();
    const watched =
      state.channelStore_verusid?.watchedVerusIds?.[coin.id] || {};
    const needsRefresh =
      [...trustedIDs].some(
        identityID =>
          storageIDs.has(identityID) &&
          (Object.prototype.hasOwnProperty.call(linked, identityID) ||
            Object.prototype.hasOwnProperty.call(watched, identityID)),
      ) ||
      (state.coins?.activeCoinsForUser || []).some(
        activeCoin =>
          !!activeCoin.testnet === !!coin.testnet &&
          (state.coinMenus?.allSubWallets?.[activeCoin.id] || []).some(
            wallet => {
              const [channel, identityID, walletSystemID] = (
                wallet.channel || ''
              ).split('.');
              return (
                channel === VRPC &&
                (!walletSystemID || walletSystemID === systemID) &&
                storageIDs.has(identityID) &&
                trustedIDs.has(identityID)
              );
            },
          ),
      );

    if (unclassified.length || needsRefresh) {
      await assertAuthorizationCredentialsCurrent(view, context);
      assertAuthorizationContext(context);

      for (const identityID of unclassified) {
        await markVerusIdAsStorage(
          identityID,
          knownStorage[identityID]?.name || linked[identityID] || identityID,
          coin.id,
          ownerKey,
          context,
        );
        assertAuthorizationContext(context);
      }

      if (needsRefresh) {
        await refreshLinkedIdentityWallet(coin.id, context);
        assertAuthorizationContext(context);
      }
    }
  }

  const listed = relationships.map(binding => ({
    grantID: binding.grantID,
    relationshipIndex: binding.relationshipIndex,
    storageID: binding.storageID,
    storageSystemID: binding.storageSystemID,
    approvalUnknown: binding.approvalUnknown,
    orphaned: binding.orphaned,
    appID: binding.appID,
    appSystemID: binding.appSystemID,
    delegateID: binding.delegateID,
    delegateSystemID: binding.delegateSystemID,
    ...(binding.recordProblem ? {recordProblem: binding.recordProblem} : {}),
  }));
  return withProblems(listed, problems);
};

const loadStorageControl = async (binding, context) => {
  const source = authorizationSource(binding.storageSystemID, context);
  const [current] = await Promise.all([
    loadIdentityRevision(source, {
      identityID: binding.storageID,
      systemID: binding.storageSystemID,
    }),
    checkStorageChain(source, binding.storageSystemID, context),
  ]);
  assertAuthorizationContext(context);

  const walletKeys = new Set(
    walletAuthorizationKeys(
      store.getState().authentication.activeAccount,
      !!source.coin.testnet,
    ).map(key => key.keyID),
  );
  const primaryaddresses = current.identity.primaryaddresses.filter(primary => {
    try {
      return walletKeys.has(normalizeIdentityKeyID(primary));
    } catch (_) {
      // Foreign identity authorities are removable too. Retain only direct
      // signing keys actually held by this wallet.
      return false;
    }
  });
  const signingKeyIDs = [
    ...new Set(
      primaryaddresses.map(primary => normalizeIdentityKeyID(primary)),
    ),
  ];

  // A repeated address contributes only one key toward the signing threshold.
  const threshold = current.identity.minimumsignatures;
  const controlled =
    current.status === 'active' &&
    current.blockheight > 0 &&
    (current.identity.flags & IDENTITY_FLAG_TOKENIZED_CONTROL.toNumber()) ===
      0 &&
    Number.isSafeInteger(threshold) &&
    threshold >= SINGLE_SIGNATURE &&
    signingKeyIDs.length >= threshold;

  return {current, primaryaddresses, signingKeyIDs, controlled, threshold};
};

// Why the network may refuse a removal this wallet can still attempt.
const storageRemovalWarning = control => {
  if (control.controlled || !control.signingKeyIDs.length) return undefined;
  const {current, signingKeyIDs, threshold} = control;
  if (current.status !== 'active' || !(current.blockheight > 0)) {
    return 'This identity is not currently active, so the network may reject the removal. If it does, use the identity’s revoke/recover controls to restore it.';
  }
  if (Number.isSafeInteger(threshold) && signingKeyIDs.length < threshold) {
    return `This wallet holds ${signingKeyIDs.length} of the ${threshold} signatures this identity currently requires, so the network may reject the removal. If it does, use the identity’s revoke/recover controls to restore it.`;
  }
  return 'This wallet may not be able to update this identity on its own, so the network may reject the removal. If it does, use the identity’s revoke/recover controls to restore it.';
};

/**
 * Inspect current chain state without opening keys or changing wallet links.
 *
 * `status` describes signing keys only. Removing app keys needs one wallet key
 * on the identity; the revocation and recovery identities play no part in it.
 * `adoptable` is the stricter answer needed before the identity is linked to
 * the wallet as the user's own: the wallet meets the signing threshold and
 * controls the whole revocation/recovery graph.
 */
export const inspectAuthorizationStorageAccess = async (binding, options) => {
  const context = captureAuthorizationContext(authorizationContext(options));
  const control = await loadStorageControl(binding, context);
  const {current, primaryaddresses, controlled} = control;

  // With no key on the identity this wallet cannot sign any update for it.
  if (!primaryaddresses.length) {
    return {
      status: STORAGE_ACCESS_STATE.NEEDS_RECOVERY,
      thresholdMet: false,
      adoptable: false,
    };
  }

  const removalWarning = storageRemovalWarning(control);
  const result = {thresholdMet: controlled};
  if (removalWarning) result.removalWarning = removalWarning;

  if (primaryaddresses.length !== current.identity.primaryaddresses.length) {
    return {...result, status: STORAGE_ACCESS_STATE.SHARED, adoptable: false};
  }

  // Only adoption depends on the authorities, so only a wallet-only identity
  // needs the graph walked. A failed read leaves it not adoptable.
  let authorityControlled = controlled;
  if (authorityControlled) {
    try {
      for (const identityID of new Set([
        current.identity.revocationauthority,
        current.identity.recoveryauthority,
      ])) {
        authorityControlled = await inspectIndependentIdentityControl(
          {identityID, systemID: binding.storageSystemID},
          {...context, requireAuthorityControl: true},
        );
        if (!authorityControlled) break;
      }
    } catch (error) {
      assertAuthorizationContext(context);
      if (isSessionChange(error)) throw error;
      authorityControlled = false;
    }
  }

  return {
    ...result,
    status: STORAGE_ACCESS_STATE.WALLET_ONLY,
    authorityControlled,
    adoptable: controlled && authorityControlled,
  };
};

// Stripping app keys changes only the primary addresses, which one retained
// wallet key signs for. Whether the wallet also controls the revocation and
// recovery identities, or meets the current threshold alone, is left to the
// network: an update it cannot accept costs nothing. Without any key on the
// identity there is nothing to retain and nothing to sign with.
const loadRemovableStorage = async (binding, context) => {
  const control = await loadStorageControl(binding, context);
  if (!control.primaryaddresses.length) {
    throw new Error(
      'This wallet holds none of this storage identity’s signing keys, so it cannot sign the removal. Use the identity’s revoke/recover controls to restore it.',
    );
  }

  return control;
};

// Linking an identity to the wallet as the user's own is not revocation. It
// keeps the complete check: the signing threshold and every identity in the
// revocation/recovery graph. Returns why the identity cannot be adopted, or
// nothing when it can. A failed read is thrown so it can be retried.
const storageAdoptionBlocker = async (binding, control, context) => {
  if (!control.controlled) {
    return 'Wallet signing keys cannot satisfy the current storage threshold. Use the identity’s revoke/recover controls to restore it.';
  }

  try {
    for (const identityID of new Set([
      control.current.identity.revocationauthority,
      control.current.identity.recoveryauthority,
    ])) {
      await assertIndependentIdentityControl(
        {identityID, systemID: binding.storageSystemID},
        {...context, requireAuthorityControl: true},
      );
    }
  } catch (error) {
    assertAuthorizationContext(context);
    if (isSessionChange(error) || !isIdentityControlError(error)) throw error;
    return (
      error.message ||
      'This wallet does not control the identity’s revocation and recovery identities.'
    );
  }

  return undefined;
};

// Remove every grant that depends on the selected storage. Other storage
// bindings stay available for cleanup after they lose their parent grant.
// A tolerant read is for removal only: it deletes exactly the bindings that
// name the selected storage, so a contradictory copy naming another identity
// survives, and it leaves alone a binding whose network cannot be resolved.
export const removedCredentialEntries = (
  view,
  targets,
  {tolerant = false} = {},
) => {
  const storage = new Set(targets.storage.map(storageIdentityID));
  const namesSelectedStorage = ({record}) => {
    let storageSystemID;
    try {
      storageSystemID = resolveAuthorizationStorageSystem(view, record);
    } catch (error) {
      if (!tolerant) throw error;
      return false;
    }
    return storage.has(storageIdentityID({...record.data, storageSystemID}));
  };
  const selected = view.storageBindings.filter(namesSelectedStorage);
  const relationships = new Set(
    selected.map(({record}) => relationshipID(record.data)),
  );

  return [
    ...view.grants.filter(({record}) =>
      targets.grantIDs.includes(record.data.grantID),
    ),
    ...(tolerant
      ? selected
      : view.storageBindings.filter(({record}) =>
          relationships.has(relationshipID(record.data)),
        )),
  ];
};

/** Preserve a surviving binding's network in the same update that deletes its grant. */
export const preserveInheritedStorageSystems = (view, removedEntries) => {
  const entries = new Set(removedEntries);
  const grantIDs = new Set(
    removedEntries
      .filter(({record}) => record instanceof AuthorizationCredential)
      .map(({record}) => record.data.grantID),
  );
  const records = new Map();

  for (const entry of view.storageBindings) {
    const {record} = entry;
    if (
      entries.has(entry) ||
      record.data.storageSystemID !== undefined ||
      !grantIDs.has(record.data.grantID)
    ) {
      continue;
    }

    const storageSystemID = resolveAuthorizationStorageSystem(view, record);
    if (storageSystemID === view.rootSystemID) continue;

    const replacement = new AuthorizationStorageBindingCredential({
      ...record.data,
      storageSystemID,
    });
    // Remove every ciphertext copy. One replacement with the explicit system
    // keeps this relationship discoverable after its grant disappears.
    entries.add(entry);
    records.set(JSON.stringify(replacement.toPayload()), replacement);
  }

  return {entries: [...entries], records: [...records.values()]};
};

/** Apply verified ownership locally through the existing encrypted write queue. */
const linkReclaimedStorage = async (reclaimed, context, beforeLink) => {
  const chains = new Set();

  await modifyServiceStoredDataForUser(
    async data => {
      assertAuthorizationContext(context);
      await beforeLink?.(data);

      let updated = data;
      for (const {binding, current} of reclaimed) {
        const {coin} = authorizationSource(binding.storageSystemID, context);
        chains.add(coin.id);
        updated = withLinkedVerusId(
          updated,
          binding.storageID,
          current.fullyqualifiedname ||
            current.identity.name ||
            binding.storageID,
          coin.id,
          {reclaimStorage: true},
        );
      }
      return updated;
    },
    VERUSID_SERVICE_ID,
    context.sessionScope.accountHash,
    context,
  );
  assertAuthorizationContext(context);

  for (const chain of chains) {
    await refreshLinkedIdentityWallet(chain, context);
    assertAuthorizationContext(context);
  }
};

// Only an expired, missing receipt can reopen a pending removal for fee review.
export const pendingRemovalReview = async (job, receiptKeys, context) => {
  let pending = false;

  for (const key of receiptKeys) {
    const receipt = job.transactions?.[key];
    const status =
      receipt &&
      await getAuthorizationTransactionStatus(receipt, context, {
        checkExpiry: true,
      });

    if (status === 'expired') {
      // Another review may have replaced this receipt during the chain read.
      const saved = await updateAuthorizationJob(
        job.id,
        current =>
          current.transactions?.[key]?.txid === receipt.txid &&
          current.status === AUTHORIZATION_STATUS.WAITING_FOR_REMOVAL
            ? {...current, status: AUTHORIZATION_STATUS.READY}
            : current,
        context,
      );
      return summarizeAuthorizationJob(saved);
    }

    if (status !== 'confirmed') pending = true;
  }

  return pending ? summarizeAuthorizationJob(job) : null;
};

// What a finished removal could not do. Empty when everything was cleaned up
// and every storage identity was linked to the wallet.
const removalReport = job => ({
  ...(job.skippedUsers?.length ? {skippedUsers: job.skippedUsers} : {}),
  ...(job.unverifiedUsers?.length ? {unverifiedUsers: job.unverifiedUsers} : {}),
  ...(job.storageNotLinked?.length
    ? {storageNotLinked: job.storageNotLinked}
    : {}),
});

/**
 * Reconcile every removal receipt without submitting new work.
 *
 * Confirmed key removal completes the job even when the wallet cannot adopt
 * the identity: it is then left unlinked and reported in `storageNotLinked`.
 */
export const reconcileStorageRemoval = async (job, options) => {
  const context = captureAuthorizationContext(options);
  if (job.status === AUTHORIZATION_STATUS.COMPLETE) {
    return {...summarizeAuthorizationJob(job), ...removalReport(job)};
  }

  const pending = await pendingRemovalReview(
    job,
    job.removalReceiptKeys || [MANAGEMENT_RECEIPT_KEY],
    context,
  );
  if (pending) return pending;

  const reclaimed = [];
  const storageNotLinked = [];
  for (const binding of job.targets.storage) {
    const control = await loadStorageControl(binding, context);
    const {current, primaryaddresses} = control;
    if (primaryaddresses.length !== current.identity.primaryaddresses.length) {
      throw new Error(
        'Non-wallet signing keys are still present in the storage identity. Review current app access before finishing.',
      );
    }

    // App keys are gone. Adoption is a separate, stricter decision.
    const reason = await storageAdoptionBlocker(binding, control, context);
    if (reason) {
      storageNotLinked.push({
        storageID: binding.storageID,
        storageSystemID: binding.storageSystemID,
        reason,
      });
    } else {
      reclaimed.push({binding, current});
    }
  }

  // Records the removal never included are not expected to be gone.
  const excluded = new Set((job.skippedUsers || []).map(userKey));
  const unverifiedUsers = [];
  invalidateAuthorizationCredentials();
  for (const user of job.targets.users) {
    if (excluded.has(userKey(user))) continue;

    let view;
    try {
      view = await loadAuthorizationCredentials(user, context, {
        tolerateUnreadable: true,
      });
    } catch (error) {
      assertAuthorizationContext(context);
      if (isSessionChange(error)) throw error;
      // The receipts above are confirmed. An owner that can no longer be read
      // must not leave the removal unfinished forever.
      unverifiedUsers.push({
        identityID: user.identityID,
        systemID: user.systemID,
        reason: error.message || 'Unable to read app access.',
      });
      continue;
    }

    if (removedCredentialEntries(view, job.targets, {tolerant: true}).length) {
      throw new Error(
        'App approval or storage-management records are still present. Refresh their confirmed state before finishing.',
      );
    }
  }

  // Relink only once the chain shows wallet-only signing keys on storage and
  // removal of the affected records from each user's identity.
  if (reclaimed.length) await linkReclaimedStorage(reclaimed, context);

  // Mark completion after the wallet refresh, so an interrupted local update
  // retries this bookkeeping without signing or broadcasting another removal.
  const saved = await updateAuthorizationJob(
    job.id,
    {
      status: AUTHORIZATION_STATUS.COMPLETE,
      ...(storageNotLinked.length ? {storageNotLinked} : {}),
      ...(unverifiedUsers.length ? {unverifiedUsers} : {}),
    },
    context,
  );
  return {...summarizeAuthorizationJob(saved), ...removalReport(saved)};
};

// Current portable maps and this profile's storage classification establish the
// selection. A journal can explain an old relationship, but never authorize it.
const selectedStorageIdentities = (user, storageIDs) => {
  if (!Array.isArray(storageIDs) || !storageIDs.length) {
    throw new Error('Select the storage identities to remove app access from.');
  }

  const storageByKey = new Map();
  for (const item of storageIDs) {
    const binding =
      typeof item === 'string'
        ? {storageID: item, storageSystemID: user.systemID}
        : {storageID: item.storageID, storageSystemID: item.storageSystemID};
    if (!binding.storageID || !binding.storageSystemID) {
      throw new Error('Select a storage identity and its system.');
    }
    storageByKey.set(storageIdentityID(binding), binding);
  }

  return [...storageByKey.values()].sort((a, b) =>
    storageIdentityID(a).localeCompare(storageIdentityID(b)),
  );
};

const prepareStorageRemoval = async (
  user,
  storage,
  options,
  context,
  requireLocalAssociation = false,
  pendingJob,
) => {
  const source = authorizationSource(user.systemID, context);
  const localCoin = systemID => {
    const {coin} = authorizationSource(systemID, context);
    if (!!coin.testnet !== !!source.coin.testnet) {
      throw new Error('Storage access must remain on the same network.');
    }
    return coin.id;
  };

  const data = await requestServiceStoredData(VERUSID_SERVICE_ID);
  assertAuthorizationContext(context);

  const owners = binding =>
    data.storage_ids?.[localCoin(binding.storageSystemID)]?.[binding.storageID]
      ?.userIdentityIDs || [];
  const usersByKey = new Map();
  const addUser = item => {
    localCoin(item.systemID);
    usersByKey.set(`${item.systemID}:${item.identityID}`, {
      identityID: item.identityID,
      systemID: item.systemID,
    });
  };

  // An interrupted cross-chain removal can outlive an owner’s portable record.
  // Include owners recorded in the existing job as well as current wallet links.
  [
    user,
    ...(options?.relatedUsers || []),
    ...(pendingJob?.targets.users || []),
  ].forEach(addUser);

  for (const binding of storage) {
    for (const owner of owners(binding)) {
      const [first, second] = owner.split(':');
      addUser(
        second
          ? {systemID: first, identityID: second}
          : {systemID: binding.storageSystemID, identityID: first},
      );
    }
  }

  const users = [...usersByKey.keys()]
    .sort()
    .map(key => usersByKey.get(key));

  // Storage on another chain can transfer before the donated owner identity.
  // Open the owner's credentials only after its transfer confirms.
  const unacquiredOwners = new Set();
  const partialJobs = options?.partialAuthorizationJobIds || [];
  const validatePartialOwners = async (stop = false) => {
    for (const id of partialJobs) {
      let job = await getAuthorizationJob(id, context);
      const owner = job.selectedIdentity;

      if (!owner || !usersByKey.has(`${owner.systemID}:${owner.identityID}`)) {
        throw new Error(
          'The saved storage owner differs from the selected wallet identity.',
        );
      }

      const relevant = storage.filter(binding =>
        owners(binding).includes(
          authorizationStorageOwnerKey(owner, binding.storageSystemID),
        ),
      );
      if (!relevant.length) continue;

      for (const binding of relevant) {
        const batch = job.authorizationPlan?.foreignStorageUpdates?.find(
          item => item.systemID === binding.storageSystemID,
        );
        const receipt =
          job.transactions?.[`storage-${binding.storageSystemID}`];

        if (
          !batch?.updates.some(item => item.identityID === binding.storageID) ||
          !job.managedStorageSystems?.includes(binding.storageSystemID) ||
          !receipt ||
          !(await confirmAuthorizationTransaction(receipt, context))
        ) {
          throw new Error(
            'Wait for the shared storage setup to confirm before reclaiming it.',
          );
        }
      }

      if (stop && job.status !== AUTHORIZATION_STATUS.CANCELLED) {
        // This runs only after fee consent or an explicit wallet reclaim.
        // Cancellation serializes with grant signing and its network handoff.
        const {cancelAuthorization} = require('./workflow');
        await cancelAuthorization(id, owner, context);
        job = await getAuthorizationJob(id, context);
      }

      const ownerID = `${owner.systemID}:${owner.identityID}`;
      const grantReceipt = job.transactions?.[GRANT_RECEIPT_KEY];
      const acquired =
        job.giftConfirmed ||
        (grantReceipt &&
          (await confirmAuthorizationTransaction(grantReceipt, context)));

      if (acquired && unacquiredOwners.has(ownerID)) {
        throw new Error(
          'Gift ownership changed. Refresh Connected Apps before removing access.',
        );
      }

      if (
        !acquired &&
        job.authorizationPlan?.giftIdentityIDs?.includes(owner.identityID)
      ) {
        unacquiredOwners.add(ownerID);
      }
    }
  };

  await validatePartialOwners();

  const credentialOwners = users.filter(
    owner => !unacquiredOwners.has(`${owner.systemID}:${owner.identityID}`),
  );
  const views = [];
  const skippedUsers = [];
  const recordProblems = [];
  for (const selectedUser of credentialOwners) {
    // Adding an identity to the wallet is adoption, so it keeps the strict
    // read of every owner.
    if (requireLocalAssociation) {
      const view = await loadAuthorizationCredentials(selectedUser, context);
      views.push({
        user: selectedUser,
        view,
        relationships: readStorageRelationships(view),
      });
      continue;
    }

    // Removal is best effort for each owner. One revoked, rotated or
    // unreadable identity must never stop app keys from being removed from
    // storage; only that owner's records are left in place and reported.
    try {
      const view = await loadAuthorizationCredentials(selectedUser, context, {
        tolerateUnreadable: true,
      });
      const relationships = readStorageRelationships(view, {tolerant: true});
      for (const problem of [
        ...relationships.problems,
        ...(view.unreadable || []).map(item => ({
          message: `A stored record could not be read. ${item.reason}`,
        })),
      ]) {
        recordProblems.push({
          identityID: selectedUser.identityID,
          systemID: selectedUser.systemID,
          message: problem.message,
        });
      }
      views.push({user: selectedUser, view, relationships});
    } catch (error) {
      assertAuthorizationContext(context);
      if (isSessionChange(error)) throw error;
      skippedUsers.push({
        identityID: selectedUser.identityID,
        systemID: selectedUser.systemID,
        reason: error.message || 'Unable to read app access.',
      });
    }
  }

  const relationships = views.flatMap(view => view.relationships);
  const selectedKeys = new Set(storage.map(storageIdentityID));
  const selected = relationships.filter(binding =>
    selectedKeys.has(storageIdentityID(binding)),
  );

  for (const binding of storage) {
    const key = storageIdentityID(binding);
    const recorded = selected.some(record => storageIdentityID(record) === key);
    const locallyAssociated = owners(binding).includes(
      authorizationStorageOwnerKey(user, binding.storageSystemID),
    );
    const submitted =
      pendingJob?.transactions?.[removalReceiptKey(user, binding.storageSystemID)];

    if (
      usersByKey.has(key) ||
      (!recorded && !locallyAssociated && !submitted) ||
      (requireLocalAssociation && !locallyAssociated)
    ) {
      throw new Error(
        'This storage identity is not associated with the selected identity in this wallet. Refresh Connected apps before trying again.',
      );
    }
  }

  const retainedRevisions = [];
  if (!requireLocalAssociation) {
    for (const binding of storage) {
      if (
        selected.some(
          record => storageIdentityID(record) === storageIdentityID(binding),
        )
      ) {
        continue;
      }

      const current = await loadIdentityRevision(
        authorizationSource(binding.storageSystemID, context),
        {identityID: binding.storageID, systemID: binding.storageSystemID},
      );
      retainedRevisions.push({
        ...binding,
        txid: current.txid,
        vout: current.vout,
      });
    }
  }

  const targets = {
    kind: STORAGE_REMOVAL_KIND,
    // Only owners whose records were read are part of the removal.
    users: views.map(view => view.user),
    grantIDs: [
      ...new Set(
        relationships
          .filter(binding => selectedKeys.has(storageIdentityID(binding)))
          .map(binding => binding.grantID),
      ),
    ].sort(),
    storage,
    // Without a grant ID, the storage revision distinguishes a fresh removal
    // from an earlier removal performed before new app keys were added.
    ...(retainedRevisions.length ? {retainedRevisions} : {}),
  };

  return {targets, views, validatePartialOwners, skippedUsers, recordProblems};
};

/** Add already reclaimed storage without creating or broadcasting a transaction. */
export const addAuthorizationStorageToWallet = async (
  user,
  {storageIDs},
  options,
) => {
  const context = captureAuthorizationContext(
    authorizationContext(options, user),
  );
  const {targets, views, validatePartialOwners} = await prepareStorageRemoval(
    user,
    selectedStorageIdentities(user, storageIDs),
    options,
    context,
    true,
  );

  for (const {view} of views) {
    if (removedCredentialEntries(view, targets).length) {
      throw new Error(
        'Storage-management records are still present. Remove app access to finish cleanup before adding this identity to your wallet.',
      );
    }
    await assertAuthorizationCredentialsCurrent(view, context);
  }

  const reclaimed = [];
  for (const binding of targets.storage) {
    const control = await loadStorageControl(binding, context);
    if (
      !control.controlled ||
      control.primaryaddresses.length !==
        control.current.identity.primaryaddresses.length
    ) {
      throw new Error(
        'Storage access changed. Refresh Connected apps and review its current access before adding it to your wallet.',
      );
    }

    // Prove usable keys, including the storage identity's own keys. Display
    // inspection and a saved job are insufficient to reclaim an identity.
    const current = await assertIndependentIdentityControl(
      {identityID: binding.storageID, systemID: binding.storageSystemID},
      {...context, requireAuthorityControl: true},
    );
    if (
      current.txid !== control.current.txid ||
      current.vout !== control.current.vout
    ) {
      throw new Error(
        'Storage access changed. Refresh Connected apps and review its current access before adding it to your wallet.',
      );
    }
    reclaimed.push({binding, current: control.current});
  }

  await validatePartialOwners(true);
  await linkReclaimedStorage(reclaimed, context, async data => {
    await validatePartialOwners();

    // The queued writer may have waited for an unlock. Recheck both the local
    // selection and the reviewed on-chain state immediately before linking.
    for (const {binding, current: reviewed} of reclaimed) {
      const source = authorizationSource(binding.storageSystemID, context);
      if (
        !data.storage_ids?.[source.coin.id]?.[
          binding.storageID
        ]?.userIdentityIDs?.includes(
          authorizationStorageOwnerKey(user, binding.storageSystemID),
        )
      ) {
        throw new Error(
          'This storage identity changed in this wallet. Refresh Connected apps before trying again.',
        );
      }

      const current = await loadIdentityRevision(source, {
        identityID: binding.storageID,
        systemID: binding.storageSystemID,
      });
      if (current.txid !== reviewed.txid || current.vout !== reviewed.vout) {
        throw new Error(
          'Storage access changed. Refresh Connected apps and review its current access before adding it to your wallet.',
        );
      }

      const {status, adoptable} = await inspectAuthorizationStorageAccess(
        binding,
        context,
      );
      if (status !== STORAGE_ACCESS_STATE.WALLET_ONLY || !adoptable) {
        throw new Error(
          'Storage ownership or recovery control changed. Refresh Connected apps and review the identity before adding it to your wallet.',
        );
      }
    }

    for (const {view} of views) {
      await assertAuthorizationCredentialsCurrent(view, context);
    }
  });

  return {pending: false};
};

// Describe a removal's outcome for the caller: which owners' records were
// left in place and which storage identities were not linked to the wallet.
const removalResult = (result, job, extra = {}) => {
  const skipped = new Map();
  for (const user of [
    ...(extra.skippedUsers || []),
    ...(job?.skippedUsers || []),
  ]) {
    if (!skipped.has(userKey(user))) skipped.set(userKey(user), user);
  }
  const report = {
    ...removalReport(job || {}),
    ...(skipped.size ? {skippedUsers: [...skipped.values()]} : {}),
    ...(extra.recordProblems?.length
      ? {recordProblems: extra.recordProblems}
      : {}),
  };
  const warnings = [
    ...(report.skippedUsers || []).map(
      user =>
        `App records for ${user.identityID} could not be cleaned up. ${user.reason}`,
    ),
    ...(report.unverifiedUsers || []).map(
      user =>
        `App records for ${user.identityID} could not be checked after removal. ${user.reason}`,
    ),
    ...(report.storageNotLinked || []).map(
      storage =>
        `App access was removed from ${storage.storageID}, but it was not linked to your wallet. ${storage.reason}`,
    ),
    ...(report.recordProblems || []).map(
      problem =>
        `Some app records for ${problem.identityID} could not be used. ${problem.message}`,
    ),
  ];

  return {
    ...result,
    ...report,
    ...(report.storageNotLinked ? {linked: false} : {}),
    ...(warnings.length ? {warnings} : {}),
  };
};

/**
 * Remove non-wallet primary keys from the selected storage and revoke affected approvals.
 *
 * Key removal needs one wallet key on the storage identity and nothing else.
 * Record cleanup is best effort for each owner. The result reports what could
 * not be done: `skippedUsers` (records left in place), `storageNotLinked`
 * (app keys removed but the identity was not adopted), `recordProblems`,
 * and `warnings` with the same information as display text.
 */
export const removeAuthorizationStorageAccess = async (
  user,
  {storageIDs},
  options,
) => {
  const context = captureAuthorizationContext(
    authorizationContext(options, user),
  );
  const storage = selectedStorageIdentities(user, storageIDs);
  const pending = await findPendingStorageRemoval(user, storage, context);

  if (
    pending &&
    pending.removalReceiptKeys.every(key => pending.transactions?.[key])
  ) {
    const reconciled = await reconcileStorageRemoval(pending, context);
    if (reconciled.status === AUTHORIZATION_STATUS.COMPLETE) {
      return removalResult({jobId: pending.id, pending: false}, reconciled);
    }
  }

  const {targets, views, validatePartialOwners, skippedUsers, recordProblems} =
    await prepareStorageRemoval(user, storage, options, context, false, pending);
  const created =
    pending ||
    (await createAuthorizationMaintenanceJob(user, targets, context));

  return withAuthorizationJob(created.id, context, async () => {
    let job = await getAuthorizationJob(created.id, context);
    if (job.status === AUTHORIZATION_STATUS.COMPLETE) {
      return removalResult({jobId: job.id, pending: false}, job, {
        skippedUsers,
        recordProblems,
      });
    }

    // Retrying a removal cannot extend the approved set of users or grants.
    const frozen = job.targets;
    if (
      targets.grantIDs.some(id => !frozen.grantIDs.includes(id)) ||
      targets.users.some(
        owner =>
          !frozen.users.some(
            saved =>
              saved.identityID === owner.identityID &&
              saved.systemID === owner.systemID,
          ),
      )
    ) {
      throw new Error(
        'The affected approvals changed during storage removal. Review the current app access.',
      );
    }

    // Each chain needs its own transaction and signing keys. Combine storage
    // key changes with any credential removals that belong on the same chain.
    const batches = new Map();
    const batchFor = systemID => {
      if (!batches.has(systemID)) {
        batches.set(systemID, {
          systemID,
          updates: [],
          signingKeyIDs: new Set(),
          signingIdentities: [],
          reviewed: [],
          credentialViews: [],
          rejectionNotes: [],
        });
      }
      return batches.get(systemID);
    };

    for (const binding of storage) {
      const control = await loadRemovableStorage(binding, context);
      const batch = batchFor(binding.storageSystemID);
      batch.reviewed.push({binding, current: control.current});
      control.signingKeyIDs.forEach(keyID => batch.signingKeyIDs.add(keyID));
      if (!batch.changeAddress) {
        batch.changeAddress = control.primaryaddresses[0];
      }

      if (
        control.primaryaddresses.length !==
        control.current.identity.primaryaddresses.length
      ) {
        // Only the primary addresses change, and every wallet key already on
        // the identity is retained. Its authorities, threshold, timelock and
        // flags are carried over from the reviewed revision untouched.
        batch.updates.push({
          identityID: binding.storageID,
          reviewedRevision: control.current,
          changes: {primaryaddresses: control.primaryaddresses},
        });
        const note = storageRemovalWarning(control);
        if (note) batch.rejectionNotes.push(note);
      }
    }

    // An owner whose update cannot be prepared keeps its records. The key
    // removal above is unaffected.
    const failedUsers = [];
    for (const {user: selectedUser, view} of views) {
      let prepared;
      try {
        const {entries, records} = preserveInheritedStorageSystems(
          view,
          removedCredentialEntries(view, frozen, {tolerant: true}),
        );
        if (!entries.length) continue;

        prepared = {
          removals: buildAuthorizationRemovals(entries),
          additions: records.length
            ? await encryptAuthorizationCredentials(
                selectedUser,
                records,
                context,
              )
            : {},
        };
      } catch (error) {
        assertAuthorizationContext(context);
        if (isSessionChange(error)) throw error;
        failedUsers.push({
          identityID: selectedUser.identityID,
          systemID: selectedUser.systemID,
          reason: error.message || 'Unable to prepare record removal.',
        });
        continue;
      }

      const {removals, additions} = prepared;
      const batch = batchFor(selectedUser.systemID);
      batch.credentialViews.push({user: selectedUser, view});
      batch.signingIdentities.push(selectedUser);
      batch.updates.push({
        identityID: selectedUser.identityID,
        reviewedRevision: view.identity,
        contentmultimap: {
          ...additions,
          [ContentMultiMapRemoveKey.vdxfid]: removals.map(removal => ({
            [ContentMultiMapRemoveKey.vdxfid]: removal.toJson(),
          })),
        },
      });
    }

    // Keep earlier receipts in the batch list. Their changes may already be
    // visible on chain and therefore absent from this review's updates.
    const batchKeys = [...batches.values()]
      .filter(batch => batch.updates.length)
      .map(batch => removalReceiptKey(user, batch.systemID));
    const receiptKeys = [
      ...new Set([...(job.removalReceiptKeys || []), ...batchKeys]),
    ];

    if (!receiptKeys.length) {
      if (failedUsers.length) {
        throw new Error(
          `App records could not be removed. ${failedUsers[0].reason}`,
        );
      }
      throw new Error(
        'App access has already been removed. Refresh Connected apps and choose Add to wallet.',
      );
    }

    // Reconciliation must not wait for records this removal leaves in place,
    // and a later status check still needs to say whose they are.
    const left = [...skippedUsers, ...failedUsers];
    if (left.length) {
      job = await updateAuthorizationJob(
        job.id,
        {
          skippedUsers: [
            ...(job.skippedUsers || []).filter(
              saved => !left.some(item => userKey(item) === userKey(saved)),
            ),
            ...left,
          ],
        },
        context,
      );
    }

    let receipt;
    for (const batch of batches.values()) {
      const receiptKey = removalReceiptKey(user, batch.systemID);
      if (!batch.updates.length && !job.transactions?.[receiptKey]) continue;

      const owner = batch.signingIdentities[0];
      try {
        receipt = await submitAuthorizationIdentityUpdate(
          job.id,
          {
            identityID:
              batch.systemID === user.systemID
                ? user.identityID
                : owner?.identityID || batch.updates[0]?.identityID,
            systemID: batch.systemID,
            updates: batch.updates,
            signingIdentities: batch.signingIdentities,
            signingKeyIDs: [...batch.signingKeyIDs],
            ...(batch.systemID !== user.systemID &&
            !owner &&
            batch.changeAddress
              ? {changeAddress: batch.changeAddress}
              : {}),
            receiptKey,
            jobChanges: {
              removalReceiptKeys: receiptKeys,
              status: AUTHORIZATION_STATUS.WAITING_FOR_REMOVAL,
            },
            feeType: 'removal',
            beforeSend: async () => {
              await validatePartialOwners(true);

              for (const {user: selectedUser, view} of batch.credentialViews) {
                await assertIndependentIdentityControl(selectedUser, context);
                await assertAuthorizationCredentialsCurrent(view, context);
              }

              // Never overwrite a concurrent change with reviewed content.
              for (const {binding, current: original} of batch.reviewed) {
                const {current} = await loadRemovableStorage(binding, context);
                if (
                  current.txid !== original.txid ||
                  current.vout !== original.vout
                ) {
                  throw new Error(
                    'Storage changed during review. Review its current signing keys before removing access.',
                  );
                }
              }
            },
          },
          context,
        );
      } catch (error) {
        assertAuthorizationContext(context);
        if (
          !batch.rejectionNotes.length ||
          isSessionChange(error) ||
          error.code === 'AUTHORIZATION_FEES_DECLINED'
        ) {
          throw error;
        }
        // The attempt was allowed although the wallet may not be able to sign
        // alone. Say why the network or signer refused it.
        throw Object.assign(
          new Error(
            `The removal was not accepted: ${
              error.message || 'the update was rejected.'
            } ${batch.rejectionNotes.join(' ')}`,
          ),
          {code: error.code, cause: error},
        );
      }
    }

    job = await updateAuthorizationJob(
      job.id,
      {
        removalReceiptKeys: receiptKeys,
        status: AUTHORIZATION_STATUS.WAITING_FOR_REMOVAL,
      },
      context,
    );
    const result = await reconcileStorageRemoval(job, context);

    return removalResult(
      {
        jobId: job.id,
        txid: receipt?.txid,
        pending: result.status !== AUTHORIZATION_STATUS.COMPLETE,
      },
      {...job, ...result},
      {skippedUsers, recordProblems},
    );
  });
};
