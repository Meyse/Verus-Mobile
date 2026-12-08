import {AUTHORIZATION_STATUS} from './constants';

// The same address can exist on several chains. A binding with no explicit
// storage system inherits the system of its grant.
export const storageBindingKey = (binding, systemID) =>
  `${binding.storageSystemID || systemID}:${binding.storageID}`;

export const isSameStorageApp = (app, appID, appSystemID) =>
  app.appId === appID && (app.appSystemId || app.systemId) === appSystemID;

export const assertAvailableAppStorage = (bindings, systemID, unavailable) => {
  if (
    bindings.some(binding =>
      unavailable.has(storageBindingKey(binding, systemID)),
    )
  ) {
    throw new Error(
      'This storage identity is reserved for another or unidentified app. Choose a different storage identity or reclaim it in Connected apps.',
    );
  }
};

// Reserve storage during authorization until confirmed credentials or the wallet's
// managed storage records can establish which app uses it.
export const pendingStorageForOtherApps = (jobs, app, network) => {
  const unavailable = new Set();

  for (const job of Object.values(jobs)) {
    // Instances of the same app may share storage. Once a grant confirms or
    // storage is recorded, current ownership records govern reuse after reclaim.
    if (
      job.network !== network ||
      job.kind === 'removal' ||
      !job.approved ||
      job.grantConfirmed ||
      job.storageIdentitiesManaged ||
      isSameStorageApp(app, job.appId, job.appSystemId || job.systemId)
    ) {
      continue;
    }

    const closed =
      job.status === AUTHORIZATION_STATUS.CANCELLED ||
      job.status === AUTHORIZATION_STATUS.EXPIRED ||
      job.status === AUTHORIZATION_STATUS.COMPLETE ||
      job.responseHex != null ||
      Date.now() >= job.expiryTime * 1000;

    for (const binding of job.storageBindings || []) {
      const systemID = binding.storageSystemID || job.systemId;

      // A foreign batch can finish before the grant. Its wallet records take
      // over only for the identities actually updated by that batch.
      if (
        job.managedStorageSystems?.includes(systemID) &&
        job.authorizationPlan?.foreignStorageUpdates?.some(
          batch =>
            batch.systemID === systemID &&
            batch.updates.some(
              update => update.identityID === binding.storageID,
            ),
        )
      ) {
        continue;
      }

      // The grant transaction covers local storage. Foreign storage has a
      // separate update, so both receipts matter when checking for a handoff.
      const receipt =
        job.transactions?.[
          systemID === job.systemId ? 'grant' : `storage-${systemID}`
        ];
      const grant = job.transactions?.grant;

      // An open approval reserves its choices before broadcast. After closure,
      // an attempted send still counts if the acknowledgement was lost.
      // A receipt marked expired was verified missing past its last valid block.
      if (
        !closed ||
        [
          receipt,
          grant,
          // A rebuilt transaction leaves its predecessor able to confirm.
          ...(job.supersededTransactions || []).map(entry => entry.receipt),
        ].some(
          saved =>
            saved &&
            saved.status !== 'expired' &&
            (saved.broadcastAttempted ||
              saved.submitted ||
              saved.status === 'submitted'),
        )
      ) {
        unavailable.add(storageBindingKey(binding, job.systemId));
      }
    }
  }

  return unavailable;
};
