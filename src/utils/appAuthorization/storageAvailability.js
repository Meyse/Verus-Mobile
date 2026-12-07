import {loadIdentityRevision} from 'verusid-ts-client';

import store from '../../store';
import {DLIGHT_PRIVATE} from '../constants/intervalConstants';
import {CoinDirectory} from '../CoinData/CoinDirectory';
import {requestServiceStoredData} from '../auth/authBox';
import {VERUSID_SERVICE_ID} from '../constants/services';
import {authorizationSource} from './controls';
import {loadAuthorizationCredentials} from './credentials';
import {assertAuthorizationContext, readAuthorizationJobs} from './jobs';
import {authorizationStorageOwnerKey} from './reviewSelections';
import {readStorageRelationships} from './storageManagement';
import {
  isSameStorageApp,
  pendingStorageForOtherApps,
  storageBindingKey,
} from './storageExclusivity';

export const loadStorageOwnerView = async (
  user,
  context,
  otherLinkedUser = false,
) => {
  const source = authorizationSource(user.systemID, context);
  const current = await loadIdentityRevision(source, user);
  assertAuthorizationContext(context);

  const address = current.identity.privateaddress;
  if (!address) return null;

  if (otherLinkedUser) {
    // A linked identity may use another wallet's shielded address. Its
    // encrypted approvals cannot establish storage ownership for this profile.
    const shieldedKey =
      store.getState().authentication.activeAccount.keys?.[source.coin.id]?.[
        DLIGHT_PRIVATE
      ];

    if (
      !shieldedKey ||
      (shieldedKey.addresses?.length &&
        !shieldedKey.addresses.includes(address))
    ) {
      return null;
    }
  }

  return loadAuthorizationCredentials(user, context);
};

// Grants live on user identities. Scan linked users as well as local storage
// records so a restored wallet can recognize an existing app's storage.
export const loadUnavailableAppStorage = async (
  app,
  user,
  selectedView,
  context,
  data,
  grantsByStorage,
) => {
  const service = data || (await requestServiceStoredData(VERUSID_SERVICE_ID));
  assertAuthorizationContext(context);

  const source = authorizationSource(user.systemID, context);
  const jobs = service.authorizationJobs
    ? readAuthorizationJobs(service, context)
    : {};
  const unavailable = pendingStorageForOtherApps(jobs, app, context.network);
  const sameJobApp = job =>
    isSameStorageApp(app, job.appId, job.appSystemId || job.systemId);

  const users = new Map();
  const registry = new Map();
  const ownersByStorage = new Map();
  const ownJobs = Object.values(jobs).filter(
    job =>
      job.approved &&
      job.kind !== 'removal' &&
      job.network === context.network,
  );

  const keyOf = owner => `${owner.systemID}:${owner.identityID}`;
  const addOwner = (storage, ownerID) => {
    if (!ownersByStorage.has(storage)) {
      ownersByStorage.set(storage, new Set());
    }

    ownersByStorage.get(storage).add(ownerID);
  };

  // The registry can still contain storage on a chain with no linked users.
  for (const chain of new Set([
    ...Object.keys(service.linked_ids || {}),
    ...Object.keys(service.storage_ids || {}),
  ])) {
    const coin =
      chain === source.coin.id
        ? source.coin
        : CoinDirectory.getBasicCoinObj(chain);
    if (!!coin.testnet !== !!source.coin.testnet) continue;

    const systemID = chain === source.coin.id ? user.systemID : coin.system_id;
    const storage = service.storage_ids?.[chain] || {};

    for (const identityID of Object.keys(service.linked_ids?.[chain] || {})) {
      if (!storage[identityID]) {
        const owner = {systemID, identityID};
        users.set(keyOf(owner), owner);
      }
    }

    for (const [storageID, entry] of Object.entries(storage)) {
      const storage = storageBindingKey({storageID}, systemID);
      registry.set(storage, entry);

      for (const [ownerID, delegator] of Object.entries(
        entry.delegators || {},
      )) {
        addOwner(storage, ownerID);
        if (!isSameStorageApp(app, delegator.identityID, delegator.systemID)) {
          unavailable.add(storage);
        }
      }
    }
  }

  const inspectView = (owner, view) => {
    if (!view?.storageBindings.length) return;

    for (const binding of readStorageRelationships(view)) {
      const storage = storageBindingKey(binding, owner.systemID);
      const ownerID = authorizationStorageOwnerKey(
        owner,
        binding.storageSystemID,
      );
      addOwner(storage, ownerID);

      if (binding.appID) {
        if (!isSameStorageApp(app, binding.appID, binding.appSystemID)) {
          unavailable.add(storage);
        } else if (grantsByStorage) {
          // Only a manifest-backed credential can vouch for another instance's
          // keys. The local storage registry and saved jobs identify owners only.
          const grant = view.grants.find(
            entry => entry.record.data.grantID === binding.grantID,
          );
          if (grant?.identities?.delegate && grant.identities.delegator) {
            if (!grantsByStorage.has(storage)) {
              grantsByStorage.set(storage, new Set());
            }
            grantsByStorage.get(storage).add(grant.identities);
          }
        }
      } else {
        // A storage binding can outlive its grant. Use the saved authorization
        // jobs only when every match for this grant and user names the same app.
        const matches = ownJobs.filter(
          job =>
            job.grantID === binding.grantID &&
            job.selectedIdentity &&
            keyOf(job.selectedIdentity) === keyOf(owner) &&
            (!binding.appSystemID ||
              binding.appSystemID === (job.appSystemId || job.systemId)),
        );

        if (!matches.length || matches.some(job => !sameJobApp(job))) {
          unavailable.add(storage);
        }
      }
    }
  };

  inspectView(user, selectedView);
  users.delete(keyOf(user));

  // The selected user's view was supplied by the caller. Read each remaining
  // owner's credentials within the same revision-checked scope.
  for (const owner of users.values()) {
    inspectView(owner, await loadStorageOwnerView(owner, context, true));
  }

  // A foreign storage handoff can confirm before the main grant. Match its
  // receipt to the current local owner when the registry lacks an app identity.
  for (const job of ownJobs) {
    if (job.grantConfirmed || !job.selectedIdentity) continue;

    for (const batch of job.authorizationPlan?.foreignStorageUpdates || []) {
      if (
        !job.managedStorageSystems?.includes(batch.systemID) ||
        !job.transactions?.[`storage-${batch.systemID}`]
      ) {
        continue;
      }

      const ownerID = authorizationStorageOwnerKey(
        job.selectedIdentity,
        batch.systemID,
      );

      for (const update of batch.updates) {
        const storage = `${batch.systemID}:${update.identityID}`;
        const entry = registry.get(storage);

        if (
          !entry?.userIdentityIDs?.includes(ownerID) ||
          entry.delegators?.[ownerID]
        ) {
          continue;
        }

        addOwner(storage, ownerID);
        if (!sameJobApp(job)) unavailable.add(storage);
      }
    }
  }

  // Every recorded owner must be accounted for before storage can be reused.
  for (const [storage, entry] of registry) {
    const ownerIDs = entry.userIdentityIDs || [];
    const knownOwners = ownersByStorage.get(storage);
    if (!ownerIDs.length || ownerIDs.some(id => !knownOwners?.has(id))) {
      unavailable.add(storage);
    }
  }

  assertAuthorizationContext(context);
  return unavailable;
};
