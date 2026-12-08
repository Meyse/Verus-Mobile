let mockData;
let mockState;
const mockDispatch = jest.fn();
const mockReconcile = jest.fn();
let mockQueue;

jest.mock('../../../store', () => ({
  getState: () => mockState,
  dispatch: mockDispatch,
}));
jest.mock('../../auth/authBox', () => ({
  requestServiceStoredData: async () => JSON.parse(JSON.stringify(mockData)),
}));
jest.mock('../../../actions/actions/services/dispatchers/services', () => ({
  modifyServiceStoredDataForUser: update => {
    const task = mockQueue.then(() => {
      mockData = JSON.parse(JSON.stringify(update(mockData)));
      return mockData;
    });
    mockQueue = task.catch(() => {});
    return task;
  },
}));
jest.mock('../../appAuthorization/workflow', () => ({
  reconcileAuthorizationJob: (...args) => mockReconcile(...args),
}));

const {
  createAuthorizationJob,
  findAuthorizationJob,
  getAuthorizationJob,
  updateAuthorizationJob,
  requestFromAuthorizationJob,
  captureAuthorizationContext,
  withAuthorizationJob,
  refreshAuthorizationJobs,
  createAuthorizationMaintenanceJob,
  discardIdleRemovalJob,
} = require('../../appAuthorization/jobs');
const {
  receiptMayBeLive,
  settleAuthorizationReview,
  withoutAuthorizationReceipt,
} = require('../../appAuthorization/submissionState');
const {
  authorizationNotifications,
} = require('../../appAuthorization/notifications');
const {createAppAuthorizationRequest} = require('verusid-ts-client');
const {
  BigNumber,
  I_ADDR_VERSION,
  SpendableKeyDetails,
  SaplingPaymentAddress,
  toBase58Check,
} = require('verus-typescript-primitives');
const address = marker =>
  toBase58Check(Buffer.alloc(20, marker), I_ADDR_VERSION);
const request = (app = 1, delegate = 2) => {
  const value = createAppAuthorizationRequest({
    appID: address(app),
    delegate: {identityID: address(delegate), systemID: address(3)},
    requestID: address(4),
    encryptResponseToAddress: new SaplingPaymentAddress({
      d: Buffer.alloc(11, 1),
      pkD: Buffer.alloc(32, 2),
    }),
    gift: new SpendableKeyDetails({
      data: Buffer.alloc(32, 19),
      seedFormat: SpendableKeyDetails.SEED_FORMAT_BIP39,
      encryptionFormat: SpendableKeyDetails.ENCRYPTION_FORMAT_NONE,
    }),
  });
  value.signature.signatureAsVch = Buffer.from('structural fixture signature');
  return value;
};

beforeEach(() => {
  mockData = {unrelated: {keep: true}};
  mockQueue = Promise.resolve();
  mockState = {
    authentication: {
      signedIn: true,
      activeAccount: {accountHash: 'alice', testnetOverrides: {}},
      sessionEpoch: 1,
    },
  };
  mockDispatch.mockClear();
  mockReconcile.mockReset().mockResolvedValue(undefined);
});

it('retains exact request and nested gift only in protected storage, with safe resumable notifications', async () => {
  const original = request();
  const job = await createAuthorizationJob(original);
  const restored = await getAuthorizationJob(job.id);
  expect(requestFromAuthorizationJob(restored).toBuffer()).toEqual(
    original.toBuffer(),
  );
  const summaries = mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs;
  expect(JSON.stringify(summaries)).not.toContain(
    original.toBuffer().toString('hex'),
  );
  expect(Object.keys(summaries[job.id])).not.toContain('requestHex');
  const notices = authorizationNotifications(summaries, 'alice');
  expect(notices).toHaveLength(1);
  const navigate = jest.fn();
  notices[0].onAction({navigation: {navigate}});
  expect(navigate).toHaveBeenCalledWith('DeepLink', {
    screen: 'AppAuthorizationRequestInfo',
    params: {jobId: job.id},
  });
  expect(authorizationNotifications(summaries, 'bob')).toEqual([]);
  expect(mockData.unrelated).toEqual({keep: true});
});

it('resumes identical signed copies and rejects a different signature for the same operation', async () => {
  const original = request();
  const [first, second] = await Promise.all([
    createAuthorizationJob(original),
    createAuthorizationJob(original),
  ]);
  expect(first.id).toBe(second.id);
  const copy = requestFromAuthorizationJob(first);
  copy.signature.signatureAsVch = Buffer.from('a different signature encoding');
  await expect(findAuthorizationJob(copy)).rejects.toThrow(
    'different signature',
  );
  await expect(createAuthorizationJob(copy)).rejects.toThrow(
    'different signature',
  );
  expect(Object.keys(mockData.authorizationJobs.jobs)).toHaveLength(1);
  expect((await getAuthorizationJob(first.id)).requestHex).toBe(
    original.toBuffer().toString('hex'),
  );
});

it('resumes an admitted operation after expiry without admitting a fresh expired one', async () => {
  const original = request();
  const job = await createAuthorizationJob(original);
  const now = jest
    .spyOn(Date, 'now')
    .mockReturnValue((job.expiryTime + 1) * 1000);
  try {
    expect((await findAuthorizationJob(original)).id).toBe(job.id);
    expect((await createAuthorizationJob(original)).id).toBe(job.id);
    const fresh = request();
    fresh.details[0].data.expiryTime = new BigNumber(1);
    await expect(createAuthorizationJob(fresh)).rejects.toThrow();
    expect(Object.keys(mockData.authorizationJobs.jobs)).toHaveLength(1);
  } finally {
    now.mockRestore();
  }
});

it('retains prepared responses and rejects request replacement or stale revisions', async () => {
  const job = await createAuthorizationJob(request());
  await updateAuthorizationJob(job.id, {
    responseHex: 'aabb',
    transactions: {grant: {rawTx: 'secret'}},
  });
  await expect(
    updateAuthorizationJob(job.id, {responseHex: 'ccdd'}),
  ).rejects.toThrow('cannot be changed');
  await expect(
    updateAuthorizationJob(job.id, {requestHex: '00'}),
  ).rejects.toThrow('cannot be replaced');
  await expect(
    updateAuthorizationJob(job.id, {revision: job.revision}),
  ).rejects.toThrow('changed');
  expect(JSON.stringify(mockDispatch.mock.calls)).not.toContain('secret');
});

it('atomically reserves each system and storage ID per delegator across concurrent approvals', async () => {
  const first = await createAuthorizationJob(request());
  const second = await createAuthorizationJob(request(5, 6));
  const anotherInstance = await createAuthorizationJob(request(1, 7));
  const storageID = address(8);
  const approve = (job, storageSystemID) => updateAuthorizationJob(job.id, {
    approved: true,
    transactions: {grant: {status: 'prepared'}},
    storageBindings: [{storageID, storageSystemID}],
  });
  const attempts = await Promise.allSettled([approve(first), approve(second)]);
  expect(attempts.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect(attempts[1].reason.message).toMatch(/reserved for another/);
  // A different instance from the winning delegator can use its storage.
  await expect(approve(anotherInstance)).resolves.toMatchObject({approved: true});
  // The same storage address on a second storage chain is independent.
  await expect(approve(second, address(9))).resolves.toMatchObject({approved: true});

  const afterCancellation = await createAuthorizationJob(request(10, 11));
  // An ambiguous broadcast still reserves S. Cancelling an unsent job releases it.
  await updateAuthorizationJob(first.id, {
    status: 'cancelled', transactions: {grant: {broadcastAttempted: true}},
  });
  await updateAuthorizationJob(anotherInstance.id, {status: 'cancelled'});
  await expect(approve(afterCancellation)).rejects.toThrow('reserved for another');
  await updateAuthorizationJob(first.id, {
    transactions: {grant: {status: 'expired', broadcastAttempted: true}},
  });
  await expect(approve(afterCancellation)).resolves.toMatchObject({approved: true});
});

it('preserves the revision and skips publishing an unchanged job', async () => {
  const job = await createAuthorizationJob(request());
  mockDispatch.mockClear();

  const repeated = await updateAuthorizationJob(job.id, {status: job.status});

  expect(repeated).toEqual(job);
  expect(mockDispatch).not.toHaveBeenCalled();
});

it('invalidates outstanding work on profile, session, or network changes', async () => {
  const job = await createAuthorizationJob(request());
  const context = captureAuthorizationContext();
  mockState.authentication.sessionEpoch++;
  await expect(getAuthorizationJob(job.id, context)).rejects.toMatchObject({
    code: 'SESSION_CHANGED',
  });
});

it('shares one operation lock across gift, grant and delivery work', async () => {
  const context = captureAuthorizationContext();
  let finish;
  const first = withAuthorizationJob(
    'job',
    context,
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  await expect(withAuthorizationJob('job', context, () => {})).rejects.toThrow(
    'already',
  );
  finish();
  await first;
  await expect(
    withAuthorizationJob('job', context, () => 'ready'),
  ).resolves.toBe('ready');
});

it.each(['cancelled', 'complete'])(
  'reconciles %s jobs until the single transaction gift is recovered',
  async status => {
    mockState.authentication.sessionEpoch = status === 'cancelled' ? 10 : 20;
    const job = await createAuthorizationJob(request());
    await updateAuthorizationJob(job.id, {
      status,
      authorizationPlan: {giftIdentityIDs: ['gifted-user']},
      transactions: {grant: {rawTx: 'protected authorization receipt'}},
    });
    await refreshAuthorizationJobs();
    expect(mockReconcile).toHaveBeenCalledWith(job.id, expect.any(Object));
    const summaries =
      mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs;
    expect(summaries[job.id].giftRecoveryPending).toBe(true);
    expect(authorizationNotifications(summaries, 'alice')).toHaveLength(1);
    expect(JSON.stringify(mockDispatch.mock.calls)).not.toContain(
      'protected authorization receipt',
    );
    await updateAuthorizationJob(job.id, {giftConfirmed: true});
    mockReconcile.mockClear();
    mockState.authentication.sessionEpoch++;
    await refreshAuthorizationJobs();
    expect(mockReconcile).not.toHaveBeenCalled();
    expect(
      authorizationNotifications(
        mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs,
        'alice',
      ),
    ).toEqual([]);
  },
);

it('reconciles cancelled nongift storage until its confirmed classification is saved', async () => {
  mockState.authentication.sessionEpoch = 40;
  const job = await createAuthorizationJob(request());
  await updateAuthorizationJob(job.id, {
    status: 'cancelled',
    hasGift: false,
    authorizationPlan: {giftIdentityIDs: []},
    transactions: {grant: {rawTx: 'protected receipt'}},
    storageBindings: [{storageID: 'shared storage'}],
  });
  await refreshAuthorizationJobs();
  expect(mockReconcile).toHaveBeenCalledWith(job.id, expect.any(Object));
  await updateAuthorizationJob(job.id, {storageIdentitiesManaged: true});
  mockReconcile.mockClear();
  mockState.authentication.sessionEpoch++;
  await refreshAuthorizationJobs();
  expect(mockReconcile).not.toHaveBeenCalled();
});

it('freezes the encrypted channel artifact without publishing it in summaries', async () => {
  const job = await createAuthorizationJob(request());
  const artifact = {
    user: 'bound-user',
    requestHash: 'bound-request',
    descriptor: {objectdata: 'protected-channel'},
  };
  await updateAuthorizationJob(job.id, {appEncryptionResponse: artifact});
  await expect(
    updateAuthorizationJob(job.id, {
      appEncryptionResponse: {...artifact, user: 'other-user'},
    }),
  ).rejects.toThrow('encryption result cannot be changed');
  await expect(
    updateAuthorizationJob(job.id, {appEncryptionResponse: null}),
  ).rejects.toThrow('encryption result cannot be changed');
  const summaries = mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs;
  expect(JSON.stringify(summaries)).not.toContain('protected-channel');
});

it('skips a prepared response during refresh while publishing its pending notification', async () => {
  mockState.authentication.sessionEpoch = 50;
  const job = await createAuthorizationJob(request());
  await updateAuthorizationJob(job.id, {
    status: 'response_ready',
    responseHex: 'aabb',
    giftConfirmed: true,
  });

  await refreshAuthorizationJobs();
  expect(mockReconcile).not.toHaveBeenCalled();
  const summaries = mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs;
  expect(authorizationNotifications(summaries, 'alice')).toHaveLength(1);
});

it('does not reconcile an actively edited job or throttle its next idle refresh', async () => {
  mockState.authentication.sessionEpoch = 60;
  const context = captureAuthorizationContext();
  const job = await createAuthorizationJob(request(), context);
  // Only a job with a transaction on the network needs a chain refresh.
  await updateAuthorizationJob(job.id, {
    status: 'waiting_for_grant_confirmation',
    transactions: {grant: {txid: 'aa', status: 'submitted'}},
  });
  await withAuthorizationJob(job.id, context, async () => {
    await refreshAuthorizationJobs(context);
    expect(mockReconcile).not.toHaveBeenCalled();
  });

  await refreshAuthorizationJobs(context);
  expect(mockReconcile).toHaveBeenCalledTimes(1);
  expect(mockReconcile).toHaveBeenCalledWith(job.id, expect.any(Object));
});

const completedJob = job => {
  const receipt = {
    systemId: job.systemId,
    txid: 'confirmed-transaction',
    status: 'submitted',
    broadcastAttempted: true,
    admittedAt: 1234,
    rawTx: 'bulky signed transaction',
    inputs: [{rawTransaction: 'bulky funding transaction'}],
    fundingApproval: {txHex: 'bulky unsigned transaction'},
  };
  return {
    ...job,
    status: 'complete',
    responseHex: 'aabb',
    grantConfirmed: true,
    giftConfirmed: true,
    userIdentityLinked: true,
    storageIdentitiesManaged: true,
    grantID: 'grant',
    storageBindings: [{storageID: 'shared storage'}],
    transactions: {grant: receipt},
    authorizationPlan: {updates: ['large identity snapshots']},
    giftDiscovery: {seed: 'donor secret'},
    expectedGrant: {g: 'grant'},
  };
};

it.each(['response_ready', 'complete'])(
  'deletes resolved recovery payloads in the %s write and retains replay and response state',
  async status => {
    const original = request();
    const job = await createAuthorizationJob(original);
    const completed = await updateAuthorizationJob(job.id, {
      ...completedJob(job),
      status,
      userIdentityLinked: undefined,
      storageIdentitiesManaged: undefined,
    });

    expect(completed.transactions.grant).toEqual({
      systemId: job.systemId,
      txid: 'confirmed-transaction',
      status: 'submitted',
      broadcastAttempted: true,
      admittedAt: 1234,
    });
    expect(completed.grantTransaction).toBeUndefined();
    expect(completed.authorizationPlan).toBeUndefined();
    expect(completed.giftDiscovery).toBeUndefined();
    expect(completed.requestHex).toBe(job.requestHex);
    expect(completed.responseHex).toBe('aabb');
    expect((await createAuthorizationJob(original)).status).toBe(status);
    expect(mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs[job.id])
      .toMatchObject({grantTxid: 'confirmed-transaction'});
  },
);

describe('refresh scheduling', () => {
  const waiting = {
    status: 'waiting_for_grant_confirmation',
    transactions: {grant: {txid: 'aa', status: 'submitted', broadcastAttempted: true}},
  };
  const refreshedIDs = () => mockReconcile.mock.calls.map(([id]) => id);

  it('checks the least recently refreshed jobs first so old jobs cannot starve newer ones', async () => {
    mockState.authentication.sessionEpoch = 70;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const jobs = [];
      for (let index = 0; index < 5; index++) {
        const job = await createAuthorizationJob(request(10 + index));
        await updateAuthorizationJob(job.id, waiting);
        jobs.push(job.id);
      }

      // Never-refreshed jobs first, oldest first among those.
      await refreshAuthorizationJobs();
      expect(refreshedIDs()).toEqual(jobs.slice(0, 3));

      // The three just checked are throttled; the remaining two get their turn.
      mockReconcile.mockClear();
      await refreshAuthorizationJobs();
      expect(refreshedIDs()).toEqual(jobs.slice(3));

      // With every job eligible again, the earlier-refreshed jobs lead even
      // though all five still wait. A sixth, never-refreshed job goes first.
      clock.mockReturnValue(1_000_000 + 30000);
      const late = await createAuthorizationJob(request(40));
      await updateAuthorizationJob(late.id, waiting);
      mockReconcile.mockClear();
      await refreshAuthorizationJobs();
      expect(refreshedIDs()).toEqual([late.id, jobs[0], jobs[1]]);

      // Under the old creation-order slice, jobs 2-4 would wait behind 0-1
      // for as long as those stayed pending.
      mockReconcile.mockClear();
      await refreshAuthorizationJobs();
      expect(refreshedIDs()).toEqual([jobs[2], jobs[3], jobs[4]]);
    } finally {
      clock.mockRestore();
    }
  });

  it('expires abandoned requests once, locally, and never spends a refresh slot on them', async () => {
    mockState.authentication.sessionEpoch = 71;
    const abandoned = [];
    for (let index = 0; index < 4; index++) {
      abandoned.push((await createAuthorizationJob(request(50 + index))).id);
    }
    const active = await createAuthorizationJob(request(60));
    await updateAuthorizationJob(active.id, waiting);

    // Unexpired requests under review have nothing on chain to check.
    await refreshAuthorizationJobs();
    expect(refreshedIDs()).toEqual([active.id]);

    const expiry = (await getAuthorizationJob(abandoned[0])).expiryTime;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(expiry * 1000 + 60000);
    try {
      mockReconcile.mockClear();
      await refreshAuthorizationJobs();
      for (const id of abandoned) {
        expect((await getAuthorizationJob(id)).status).toBe('expired');
      }
      // Marked without a network round-trip; the waiting job is still served.
      expect(refreshedIDs()).toEqual([active.id]);
      const revisions = await Promise.all(
        abandoned.map(async id => (await getAuthorizationJob(id)).revision),
      );

      clock.mockReturnValue(expiry * 1000 + 120000);
      mockReconcile.mockClear();
      await refreshAuthorizationJobs();
      expect(refreshedIDs()).toEqual([active.id]);
      expect(await Promise.all(
        abandoned.map(async id => (await getAuthorizationJob(id)).revision),
      )).toEqual(revisions);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ['an expired request whose storage transaction may still confirm', {
      status: 'expired',
      transactions: {'storage-remote': {txid: 'bb', status: 'submitted'}},
    }, true],
    ['a request back in review with a superseded transaction', {
      status: 'received',
      supersededTransactions: [{receiptKey: 'grant', receipt: {txid: 'cc', status: 'prepared', broadcastAttempted: true}}],
    }, true],
    ['a request holding a signed grant that was never handed off', {
      status: 'received',
      transactions: {grant: {txid: 'dd', status: 'prepared'}},
    }, true],
    ['a cancelled request with nothing broadcast', {status: 'cancelled'}, false],
    ['a cancelled request whose transactions all expired', {
      status: 'cancelled',
      authorizationPlan: {foreignStorageUpdates: []},
      storageBindings: [{storageID: 'storage'}],
      transactions: {grant: {txid: 'ee', status: 'expired'}},
    }, false],
    ['a cancelled request whose broadcast grant shares storage', {
      status: 'cancelled',
      authorizationPlan: {foreignStorageUpdates: []},
      storageBindings: [{storageID: 'storage'}],
      transactions: {grant: {txid: 'ff', status: 'submitted'}},
    }, true],
    ['an expired request with nothing broadcast', {status: 'expired'}, false],
  ])('reconciles %s only when something is on chain', async (_label, fields, expected) => {
    mockState.authentication.sessionEpoch = 72 + Math.floor(Math.random() * 1e6);
    const job = await createAuthorizationJob(request(70));
    await updateAuthorizationJob(job.id, fields);
    await refreshAuthorizationJobs();
    expect(refreshedIDs()).toEqual(expected ? [job.id] : []);
  });
});

describe('access removals with nothing on the network', () => {
  const user = {identityID: address(5), systemID: address(3)};
  const removals = () =>
    Object.values(mockData.authorizationJobs.jobs).filter(job => job.kind === 'removal');

  it('forgets a removal whose operation fails before any transaction is saved', async () => {
    const context = captureAuthorizationContext();
    const job = await createAuthorizationMaintenanceJob(user, {grantIDs: ['a']}, context);
    expect(authorizationNotifications(
      mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs, 'alice',
    )).toHaveLength(1);

    await expect(
      withAuthorizationJob(job.id, context, async () => {
        throw Object.assign(new Error('declined'), {code: 'AUTHORIZATION_FEES_DECLINED'});
      }),
    ).rejects.toThrow('declined');
    expect(removals()).toEqual([]);
    expect(authorizationNotifications(
      mockDispatch.mock.calls.at(-1)[0].payload.authorizationJobs, 'alice',
    )).toEqual([]);
  });

  it('keeps a removal that has a transaction, and every app request', async () => {
    const context = captureAuthorizationContext();
    const job = await createAuthorizationMaintenanceJob(user, {grantIDs: ['b']}, context);
    await updateAuthorizationJob(job.id, {
      status: 'waiting_for_removal_confirmation',
      transactions: {'remove-grants': {txid: 'aa', status: 'submitted'}},
    });
    await expect(
      withAuthorizationJob(job.id, context, async () => {
        throw new Error('Unable to verify chain state.');
      }),
    ).rejects.toThrow('chain state');
    expect(removals()).toHaveLength(1);
    await expect(discardIdleRemovalJob(job.id, context)).resolves.toBe(false);

    const authorization = await createAuthorizationJob(request(80), context);
    await expect(
      withAuthorizationJob(authorization.id, context, async () => {
        throw new Error('declined');
      }),
    ).rejects.toThrow('declined');
    await expect(discardIdleRemovalJob(authorization.id, context)).resolves.toBe(false);
    expect((await getAuthorizationJob(authorization.id)).status).toBe('gift_review');
  });

  it('clears a stale empty removal during refresh, but not one just created', async () => {
    mockState.authentication.sessionEpoch = 90;
    const job = await createAuthorizationMaintenanceJob(user, {grantIDs: ['c']});
    await refreshAuthorizationJobs();
    expect(removals()).toHaveLength(1);

    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120000);
    try {
      await refreshAuthorizationJobs();
    } finally {
      clock.mockRestore();
    }
    expect(removals()).toEqual([]);
    expect(mockReconcile).not.toHaveBeenCalled();
    await expect(getAuthorizationJob(job.id)).rejects.toThrow('not found');
  });
});

describe('submission state', () => {
  const approved = {
    id: 'job', status: 'waiting_for_grant_confirmation', expiryTime: Math.floor(Date.now() / 1000) + 600,
    approved: true, selectedIdentity: {identityID: 'user'}, grantID: 'g',
    authorizationPlan: {updates: []}, expectedGrant: {}, storageBindings: [{storageID: 's'}],
    giftDiscovery: {systems: []},
  };

  it('treats only attempted, unexpired receipts as possibly on the network', () => {
    expect(receiptMayBeLive(undefined)).toBe(false);
    expect(receiptMayBeLive({status: 'prepared'})).toBe(false);
    expect(receiptMayBeLive({status: 'prepared', broadcastAttempted: true})).toBe(true);
    expect(receiptMayBeLive({status: 'submitted'})).toBe(true);
    expect(receiptMayBeLive({status: 'expired', broadcastAttempted: true})).toBe(false);
  });

  it('discards the whole approval when nothing can reach the network', () => {
    const reset = withoutAuthorizationReceipt(
      {...approved, transactions: {grant: {txid: 'a', status: 'prepared'}}},
      'grant',
      new Error('rejected'),
    );
    expect(reset).toEqual({
      id: 'job', status: 'received', expiryTime: approved.expiryTime,
      giftDiscovery: {systems: []},
      lastSubmissionError: {receiptKey: 'grant', message: 'rejected', at: expect.any(Number)},
    });
    expect(settleAuthorizationReview({...approved, hasGift: true, transactions: {}}).status)
      .toBe('gift_review');
  });

  it('keeps the frozen plan while confirmed storage or an earlier transaction remains', () => {
    const storage = {txid: 's', status: 'submitted'};
    const kept = withoutAuthorizationReceipt(
      {
        ...approved,
        managedStorageSystems: ['remote'],
        transactions: {grant: {txid: 'a', status: 'prepared'}, 'storage-remote': storage},
      },
      'grant',
      'failed',
    );
    expect(kept).toMatchObject({
      approved: true,
      authorizationPlan: approved.authorizationPlan,
      status: 'waiting_for_storage_confirmation',
      transactions: {'storage-remote': storage},
    });

    const superseded = withoutAuthorizationReceipt(
      {
        ...approved,
        transactions: {grant: {txid: 'b', status: 'prepared'}},
        supersededTransactions: [{receiptKey: 'grant', receipt: {txid: 'a', status: 'submitted'}}],
      },
      'grant',
    );
    expect(superseded).toMatchObject({approved: true, status: 'received'});
    expect(superseded.lastSubmissionError).toBeUndefined();
  });

  it('never reopens a cancelled, completed or removal job', () => {
    for (const job of [
      {...approved, status: 'cancelled'},
      {...approved, status: 'complete'},
      {...approved, kind: 'removal', status: 'ready_for_authorization'},
      {...approved, status: 'response_ready', responseHex: 'aa'},
    ]) {
      expect(settleAuthorizationReview(job)).toBe(job);
    }
  });

  it('marks the request expired when no new submission is admitted any more', () => {
    expect(
      withoutAuthorizationReceipt(
        {...approved, expiryTime: 1, transactions: {grant: {txid: 'a', status: 'prepared'}}},
        'grant',
      ).status,
    ).toBe('expired');
  });
});
