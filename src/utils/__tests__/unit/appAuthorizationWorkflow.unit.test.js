let mockData;
let mockState;
let mockView;
let mockGrant;
let mockDelegate;
let mockDelegator;
let mockResponseSigner;
let mockReviewedRevisions;
const mockVerify = jest.fn();
const mockProfile = jest.fn();
const mockConfirm = jest.fn();
const mockTransactionStatus = jest.fn();
const mockDeliver = jest.fn();
const mockEncrypt = jest.fn();
const mockSubmit = jest.fn();
const mockIndependent = jest.fn();
const mockFreshView = jest.fn();
const mockSignerEvidence = jest.fn();
const mockSigningKeys = jest.fn();
const mockRecheckGrant = jest.fn();
const mockLoadIdentity = jest.fn();
const mockLoadRevision = jest.fn();
const mockLoadCredentials = jest.fn();
const mockDeriveChannel = jest.fn();
const mockEncryptReply = jest.fn();
const mockNativeEncrypt = jest.fn();
jest.mock('../../api/channels/dlight/requests/encrypt', () => ({
  encryptData: (...args) => mockNativeEncrypt(...args),
}));
const mockPreparePlan = jest.fn();
const mockPlanCurrent = jest.fn();
const mockRecoverGift = jest.fn();
const mockProjectedEncrypt = jest.fn();
const mockRecordStorage = jest.fn(async job => job);
const mockLink = jest.fn();
const mockReadScope = jest.fn();
const mockStorageWrite = jest.fn();
jest.mock(
  '../../../actions/actions/services/dispatchers/verusid/verusid',
  () => ({
    linkVerusId: (...args) => mockLink(...args),
  }),
);

jest.mock('../../appAuthorization/plan', () => ({
  prepareAuthorizationPlan: (...args) => mockPreparePlan(...args),
  assertAuthorizationPlanCurrent: (...args) => mockPlanCurrent(...args),
  reconcileAuthorizationGift: (...args) => mockRecoverGift(...args),
  recordAuthorizationStorageIdentities: (...args) => mockRecordStorage(...args),
}));
jest.mock('../../deeplink/validator/appEncryptionAuthorization', () => ({
  assertPreparedAppEncryptionGrant: (...args) => mockRecheckGrant(...args),
}));
jest.mock('../../identityManagement/unlinkAfterUpdate', () => ({
  refreshLinkedIdentityWallet: jest.fn(),
}));

jest.mock('../../deeplink/handlers/appEncryptionRequestHandler', () => ({
  deriveEncryptedAppEncryptionResponse: (...args) => mockDeriveChannel(...args),
  buildEncryptedAppEncryptionResponseDetail: (request, descriptor) => {
    const {
      DataResponseOrdinalVDXFObject,
      DataResponseDetails,
    } = require('verus-typescript-primitives');
    return new DataResponseOrdinalVDXFObject({
      data: new DataResponseDetails({
        requestID: request.requestID,
        data: descriptor,
      }),
    });
  },
}));

jest.mock('../../../store', () => ({
  getState: () => mockState,
  dispatch: jest.fn(),
}));
jest.mock('../../auth/authBox', () => ({
  requestServiceStoredData: async () => JSON.parse(JSON.stringify(mockData)),
}));
jest.mock('../../../actions/actions/services/dispatchers/services', () => ({
  modifyServiceStoredDataForUser: async update => {
    const next = update(mockData);
    if (next !== mockData) mockStorageWrite(next);
    mockData = JSON.parse(JSON.stringify(next));
    return mockData;
  },
}));
jest.mock('verusid-ts-client', () => ({
  ...jest.requireActual('verusid-ts-client'),
  loadIdentityRevision: (...args) => mockLoadIdentity(...args),
  loadIdentityRevisionAtOutpoint: (...args) => mockLoadRevision(...args),
  assertAppDelegatorProfileSupportedV1: (...args) => mockProfile(...args),
  inspectAuthorizationSigners: (...args) => mockSignerEvidence(...args),
}));
jest.mock('../../appAuthorization/controls', () => ({
  withAuthorizationReadScope: (...args) => mockReadScope(...args),
  authorizationRelatedSource: (systemID, source) => ({...source, systemID}),
  authorizationSource: systemID => ({
    systemID,
    rootSystemID: require('verus-typescript-primitives').DEFAULT_VERUS_CHAINID,
    coin: {id: 'VRSC'},
    client: {
      verifyGenericRequest: (...args) => mockVerify(...args),
      getCurrentHeight: async () => 100,
      getSignatureInfo: async () => ({height: 50}),
    },
  }),
  assertIndependentIdentityControl: (...args) => mockIndependent(...args),
  assertAuthorizationStorageControl: jest.fn(),
  withIndependentIdentitySigningKeys: async (_user, _context, sign) => {
    mockSigningKeys(_user, _context);
    sign(
      require('@bitgo/utxo-lib').ECPair.fromPrivateKeyBuffer(
        Buffer.alloc(32, 1),
        require('@bitgo/utxo-lib').networks.verus,
      ),
    );
    return mockResponseSigner;
  },
}));
jest.mock('../../appAuthorization/credentials', () => ({
  loadAuthorizationCredentials: (...args) => mockLoadCredentials(...args),
  encryptAuthorizationCredentials: (...args) => mockEncrypt(...args),
  encryptProjectedAuthorizationCredentials: (...args) =>
    mockProjectedEncrypt(...args),
  invalidateAuthorizationCredentials: jest.fn(),
  assertAuthorizationCredentialsCurrent: (...args) => mockFreshView(...args),
  buildAuthorizationRemovals: jest.fn(() => []),
}));
jest.mock('../../appAuthorization/transactions', () => ({
  confirmAuthorizationTransaction: (...args) => mockConfirm(...args),
  getAuthorizationTransactionStatus: (...args) => mockTransactionStatus(...args),
  submitAuthorizationIdentityUpdate: (...args) => mockSubmit(...args),
}));
jest.mock(
  '../../deeplink/genericResponse/encryptGenericResponseDetails',
  () => ({
    encryptGenericResponseDetails: (...args) => mockEncryptReply(...args),
  }),
);
jest.mock('../../deeplink/genericResponse/deliverGenericResponse', () => ({
  deliverGenericResponse: (...args) => mockDeliver(...args),
  getGenericResponseUri: uris => uris?.[0] || null,
  isRedirectResponseUri: uri =>
    uri?.type?.eq?.(
      require('verus-typescript-primitives').ResponseURI.TYPE_REDIRECT,
    ) === true,
}));

const {
  createAppAuthorizationRequest,
  validateAppAuthorizationResponse,
} = require('verusid-ts-client');
const {
  I_ADDR_VERSION,
  toBase58Check,
  toIAddress,
  AuthorizationCredential,
  AuthorizationStorageBindingCredential,
  DEFAULT_VERUS_CHAINID,
  deriveAppAuthorizationGrantID,
  deriveAppAuthorizationStorageManifest,
  GenericResponse,
  ResponseURI,
  AppAuthorizationOutcome,
  SaplingPaymentAddress,
} = require('verus-typescript-primitives');
const {DLIGHT_PRIVATE} = require('../../constants/intervalConstants');
const {
  createAuthorizationJob,
  createAuthorizationMaintenanceJob,
  getAuthorizationJob,
  updateAuthorizationJob,
  captureAuthorizationContext,
  requestFromAuthorizationJob,
} = require('../../appAuthorization/jobs');
const {
  loadAuthorizationReview,
  approveAuthorization: approveReviewedAuthorization,
  reconcileAuthorizationJob,
  prepareAuthorizationResponse,
  loadPreparedAuthorizationResponse,
  deliverAuthorizationResponse,
  cancelAuthorization,
  revokeAuthorization,
  rebuildAuthorizationSubmission,
  checkAuthorizationProgress,
} = require('../../appAuthorization/workflow');
// Simulate the screen passing the revision captured by its last displayed
// review, rather than silently adopting whichever delegate is current later.
const approveAuthorization = (id, selection, options) =>
  approveReviewedAuthorization(
    id,
    {delegateRevision: mockReviewedRevisions.get(id), ...selection},
    options,
  );
const address = marker =>
  toBase58Check(Buffer.alloc(20, marker), I_ADDR_VERSION);
const user = {identityID: toIAddress('user', 'VRSC'), systemID: address(3)};
const recordEntry = record => ({
  record,
  ...(record instanceof AuthorizationCredential
    ? {
        identities: {
          appID: address(1),
          delegateID: address(2),
          delegate: mockDelegate,
          delegator: mockDelegator,
        },
      }
    : {}),
});
const receipt = () => ({
  txid: 'ab'.repeat(32),
  rawTx: 'aabb',
  systemId: user.systemID,
  broadcastAttempted: true,
  admittedAt: Date.now(),
  submittedAt: Date.now(),
  status: 'submitted',
});
const makeRequest = (options = {}) => {
  const request = createAppAuthorizationRequest({
    appID: address(1),
    delegate: {identityID: address(2), systemID: address(3)},
    requestID: address(4),
    encryptResponseToAddress: new SaplingPaymentAddress({
      d: Buffer.alloc(11, 1),
      pkD: Buffer.alloc(32, 2),
    }),
    expiryTime: new (require('bn.js'))(Math.floor(Date.now() / 1000) + 3600),
    ...options,
  });
  request.signature.signatureAsVch = Buffer.from('structural test fixture');
  return request;
};
const begin = async options => {
  const job = await createAuthorizationJob(makeRequest(options));
  const review = await loadAuthorizationReview(job.id);
  mockReviewedRevisions.set(job.id, review.delegateRevision);
  return job;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRecheckGrant.mockReset().mockImplementation(async (request, signer, context, grantID) => {
    const {assertAppEncryptionUser} = require('../../appAuthorization/channelScope');
    await assertAppEncryptionUser(request, signer, context, mockResponseSigner);
    return mockView.grants.find(entry => entry.record.data.grantID === grantID)?.record;
  });
  mockReviewedRevisions = new Map();
  mockReadScope
    .mockReset()
    .mockImplementation((context, operation) => operation(context));
  mockData = {};
  mockState = {
    authentication: {
      signedIn: true,
      activeAccount: {accountHash: 'alice', keys: {VRSC: {[DLIGHT_PRIVATE]: {}}}},
      sessionEpoch: 1,
    },
    settings: {
      generalWalletSettings: {enableExperimentalGenericRequests: true},
    },
  };
  mockDelegate = {
    txid: '11'.repeat(32),
    vout: 0,
    blockheight: 50,
    status: 'active',
    systemID: address(3),
    fullyqualifiedname: 'instance@',
    identity: {
      identityaddress: address(2),
      parent: address(3),
      minimumsignatures: 1,
      primaryaddresses: [
        require('@bitgo/utxo-lib')
          .ECPair.fromPrivateKeyBuffer(
            Buffer.alloc(32, 2),
            require('@bitgo/utxo-lib').networks.verus,
          )
          .getAddress(),
      ],
    },
  };
  mockDelegator = {
    ...mockDelegate,
    txid: '22'.repeat(32),
    fullyqualifiedname: 'app@',
    identity: {
      identityaddress: address(1),
      parent: address(3),
      version: 3,
      flags: 0,
      minimumsignatures: 1,
      primaryaddresses: [
        require('@bitgo/utxo-lib')
          .ECPair.fromPrivateKeyBuffer(
            Buffer.alloc(32, 2),
            require('@bitgo/utxo-lib').networks.verus,
          )
          .getAddress(),
      ],
    },
  };
  mockEncryptReply
    .mockReset()
    .mockImplementation(async ({response}) => response);
  mockVerify.mockResolvedValue(true);
  const originalDelegator = mockDelegator;
  mockLoadRevision.mockReset().mockResolvedValue(originalDelegator);
  mockLoadIdentity.mockReset().mockImplementation(async (_source, binding) =>
    binding.identityID === user.identityID ? mockResponseSigner :
    binding.identityID === mockDelegate.identity.identityaddress
      ? mockDelegate
      : {
          ...mockDelegate,
          identity: {
            ...mockDelegate.identity,
            identityaddress: binding.identityID,
          },
        },
  );
  mockSignerEvidence.mockReturnValue({valid: true});
  mockProfile.mockReset().mockImplementation(async () => mockDelegator);
  mockConfirm.mockResolvedValue(false);
  mockTransactionStatus.mockReset().mockImplementation(async (...args) =>
    (await mockConfirm(...args)) ? 'confirmed' : 'pending',
  );
  mockResponseSigner = {
    fullyqualifiedname: 'user@',
    txid: '44'.repeat(32),
    vout: 0,
    identity: {parent: address(3), systemid: user.systemID},
  };
  mockIndependent.mockResolvedValue(mockResponseSigner);
  mockDeliver.mockReset().mockResolvedValue(undefined);
  mockSigningKeys.mockReset();
  mockRecordStorage.mockReset().mockImplementation(async job => job);
  mockView = {records: [], grants: []};
  mockLoadCredentials.mockImplementation(async () => mockView);
  mockEncrypt.mockImplementation(async (_user, records) => {
    mockGrant = records[0];
    mockView = {
      records: records.map(recordEntry),
      grants: [recordEntry(records[0])],
    };
    return {[address(9)]: ['aa']};
  });
  mockPreparePlan.mockReset().mockImplementation(async (_job, selection) => {
    await mockIndependent(selection.selectedIdentity);
    return {
      updates: [
        {
          identityID: selection.selectedIdentity.identityID,
          reviewedRevision: mockResponseSigner,
        },
      ],
      projectedUser: {
        identityaddress: selection.selectedIdentity.identityID,
        parent: address(3),
      },
      storageBindings: [],
      signingIdentities: [selection.selectedIdentity],
      signingKeyIDs: [],
      reviewedIdentities: [],
      giftIdentityIDs: [],
    };
  });
  mockPlanCurrent.mockReset().mockImplementation(async job => {
    await mockIndependent(job.selectedIdentity);
  });
  mockRecoverGift.mockReset().mockResolvedValue(undefined);
  mockDeriveChannel.mockReset().mockResolvedValue({
    encryptedDescriptorJson: {
      version: 1,
      flags: 5,
      epk: '22'.repeat(32),
      objectdata: '33'.repeat(64),
    },
  });
  mockSubmit.mockImplementation(async (id, options, context) => {
    const saved = {...receipt(), systemId: options.systemID};
    await updateAuthorizationJob(
      id,
      current => ({
        ...current,
        ...options.jobChanges,
        transactions: {
          ...current.transactions,
          [options.receiptKey]: {...saved, status: 'prepared'},
        },
      }),
      context,
    );
    await options.beforeSend();
    await updateAuthorizationJob(
      id,
      current => ({
        ...current,
        transactions: {...current.transactions, [options.receiptKey]: saved},
        ...(options.receiptKey === 'grant'
          ? {grantConfirmed: false, status: 'waiting_for_grant_confirmation'}
          : options.receiptKey.startsWith('storage-')
          ? {status: 'waiting_for_storage_confirmation'}
          : {}),
      }),
      context,
    );
    return saved;
  });
});

it('writes typed self-encrypted grants and waits for confirmation before reporting success', async () => {
  const job = await begin();
  const result = await approveAuthorization(job.id, {
    selectedIdentity: user,
    storageBindings: [],
  });
  expect(
    requestFromAuthorizationJob(await getAuthorizationJob(job.id)).details,
  ).toHaveLength(3);
  expect(mockSubmit.mock.calls[0][1].updates).toHaveLength(1);
  expect(mockGrant).toBeInstanceOf(AuthorizationCredential);
  expect(mockGrant.data.delegateRevision).toEqual({
    txid: mockDelegate.txid,
    vout: 0,
  });
  expect(mockGrant.data.delegatorRevision).toEqual({
    txid: mockDelegator.txid,
    vout: 0,
  });
  expect(mockGrant.toCredential().scopes).toEqual({});
  expect(result.status).toBe('waiting_for_grant_confirmation');
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'Wait for',
  );
  expect(mockDeliver).not.toHaveBeenCalled();
});

it('approves a two-detail request on the delegate chain and verifies the app on its own chain', async () => {
  const appSystemID = address(16);
  mockDelegator.systemID = appSystemID;
  const job = await begin({
    delegatorSystemID: appSystemID,
    appEncryption: false,
  });
  const request = requestFromAuthorizationJob(job);
  expect(request.details).toHaveLength(2);
  expect((await loadAuthorizationReview(job.id)).appEncryption).toBeUndefined();
  await approveAuthorization(job.id, {selectedIdentity: user});
  expect(mockProfile).toHaveBeenCalledWith(
    expect.objectContaining({systemID: appSystemID}),
    {identityID: job.appId, systemID: appSystemID},
  );
  expect(mockGrant.getDelegateSystemID(DEFAULT_VERUS_CHAINID)).toBe(
    job.systemId,
  );
  expect(mockGrant.toPayload().sd).toBe(appSystemID);
  expect(mockGrant.data.grantID).toBe(
    deriveAppAuthorizationGrantID(
      user,
      {identityID: job.delegateId, systemID: job.systemId},
      job.appId,
      request.getRawDataSha256().toString('hex'),
      appSystemID,
    ),
  );
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const response = await loadPreparedAuthorizationResponse(job.id);
  expect(response.getDelegatorSystemID()).toBe(appSystemID);
  expect(response.requestHash).toEqual(request.getRawDataSha256(true));
  expect(
    validateAppAuthorizationResponse(response, request, user).outcome,
  ).toBe(AppAuthorizationOutcome.SUCCESS);
  expect(response.details).toHaveLength(1);
  expect(mockEncryptReply).toHaveBeenCalledTimes(1);
  expect(mockDeriveChannel).not.toHaveBeenCalled();
});

it('blocks a cross-system channel at grant review and when reopening an older response', async () => {
  const request = makeRequest({delegatorSystemID: address(16)});
  const job = await createAuthorizationJob(request);
  await expect(loadAuthorizationReview(job.id)).rejects.toThrow('on the same system');
  await expect(approveAuthorization(job.id, {selectedIdentity: user})).rejects.toThrow('on the same system');
  expect(mockSubmit).not.toHaveBeenCalled();

  await updateAuthorizationJob(job.id, {grantConfirmed: true, responseHex: 'aabb'});
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow('on the same system');
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow('on the same system');
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow('on the same system');
  expect(mockDeriveChannel).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it('rejects an imported response identity before submitting its grant', async () => {
  const job = await begin();
  mockResponseSigner.identity.systemid = address(16);
  await expect(approveAuthorization(job.id, {selectedIdentity: user})).rejects.toThrow('native');
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('verifies the selected user before exporting an older frozen channel', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  mockResponseSigner.identity.systemid = address(16);
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow('native');
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow('native');
  expect(mockDeliver).not.toHaveBeenCalled();
});

it.each([false, undefined])(
  'the merged client verifies the wallet’s encrypted wire response (appEncryption=%p)',
  async appEncryption => {
    const {ECPair, networks} = require('@bitgo/utxo-lib');
    const {VerusIdInterface} = jest.requireActual('verusid-ts-client');
    mockEncryptReply.mockImplementation(
      jest.requireActual(
        '../../deeplink/genericResponse/encryptGenericResponseDetails',
      ).encryptGenericResponseDetails,
    );
    // Only native Sapling and chain reads are substituted. The wallet wraps,
    // signs, stores and decodes the wire bytes that the client verifies.
    let wrapped;
    mockNativeEncrypt.mockImplementation(async (_recipient, hex) => {
      wrapped = Buffer.from(hex, 'hex');
      return {
        encryptedData: 'ab'.repeat(wrapped.length + 16),
        ephemeralPublicKey: 'ee'.repeat(32),
      };
    });

    const job = await begin({
      delegatorSystemID: appEncryption === false ? address(16) : undefined,
      appEncryption,
    });
    await approveAuthorization(job.id, {selectedIdentity: user});
    mockConfirm.mockResolvedValue(true);
    await prepareAuthorizationResponse(job.id);
    const response = await loadPreparedAuthorizationResponse(job.id);
    expect(response.detailsAreEncrypted()).toBe(true);
    expect(response.hasMultiDetails()).toBe(appEncryption !== false);
    const rpcClient = new VerusIdInterface(
      user.systemID,
      'https://unused.invalid',
    );
    rpcClient.interface.getIdentity = async () => ({
      result: {
        ...mockResponseSigner,
        status: 'active',
        blockheight: 50,
        identity: {
          ...mockResponseSigner.identity,
          identityaddress: user.identityID,
          version: 3,
          flags: 0,
          minimumsignatures: 1,
          primaryaddresses: [
            ECPair.fromPrivateKeyBuffer(
              Buffer.alloc(32, 1),
              networks.verus,
            ).getAddress(),
          ],
        },
      },
    });
    const request = requestFromAuthorizationJob(job);
    expect(
      await rpcClient.verifyAppAuthorizationResponse(
        response,
        request,
        user,
        response.createdAt.toNumber(),
        () => wrapped,
      ),
    ).toBe(true);
    request.signature.signatureAsVch = Buffer.from('re-signed request');
    expect(
      await rpcClient.verifyAppAuthorizationResponse(
        response,
        request,
        user,
        response.createdAt.toNumber(),
        () => wrapped,
      ),
    ).toBe(false);
  },
);

it('resumes remote storage before issuing the grant and reports each storage ID with its chain', async () => {
  const remoteSystemID = address(16);
  const storageID = address(8);
  const selection = {
    selectedIdentity: user,
    storageBindings: [user.systemID, remoteSystemID].map(storageSystemID => ({
      storageIdentity: storageID,
      storageSystemID,
      revocationIdentity: address(6),
      recoveryIdentity: address(7),
    })),
  };
  const prepare = mockPreparePlan.getMockImplementation();
  mockPreparePlan.mockImplementation(async (...args) => ({
    ...(await prepare(...args)),
    storageBindings: args[1].storageBindings,
    foreignStorageUpdates: [
      {systemID: remoteSystemID, updates: [{identityID: storageID}]},
    ],
  }));
  const job = await begin({appEncryption: false, requiresSharedStorage: true});
  let result = await approveAuthorization(job.id, selection);
  expect(result.status).toBe('waiting_for_storage_confirmation');
  await approveAuthorization(job.id, selection);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][1].systemID).toBe(remoteSystemID);
  expect(mockDeriveChannel).not.toHaveBeenCalled();

  mockConfirm.mockResolvedValue(true);
  result = await approveAuthorization(job.id, selection);
  expect(result.status).toBe('response_ready');
  expect(
    mockSubmit.mock.calls.map(([, options]) => options.receiptKey),
  ).toEqual([`storage-${remoteSystemID}`, 'grant']);
  expect(mockPreparePlan).toHaveBeenCalledTimes(1);
  await prepareAuthorizationResponse(job.id);
  const response = await loadPreparedAuthorizationResponse(job.id);
  const details = validateAppAuthorizationResponse(
    response,
    requestFromAuthorizationJob(job),
    user,
  );
  expect(
    details.storageIDs.map(entry => [
      entry.storageID.toIAddress(),
      entry.systemID?.toIAddress(),
    ]),
  ).toEqual([
    [storageID, undefined],
    [storageID, remoteSystemID],
  ]);
});

it('checks a no-storage user at selection and again at handoff without a duplicate setup read', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  expect(mockIndependent).toHaveBeenCalledTimes(2);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it.each([DEFAULT_VERUS_CHAINID, address(3)])(
  'writes compact systems while committing the effective chain %s',
  async systemID => {
    const selectedIdentity = {...user, systemID};
    mockDelegate.systemID = systemID;
    mockDelegator.systemID = systemID;
    const prepare = mockPreparePlan.getMockImplementation();
    mockPreparePlan.mockImplementation(async (...args) => ({
      ...(await prepare(...args)),
      storageBindings: [{
        storageID: address(8),
        revocationID: user.identityID,
        recoveryID: user.identityID,
      }],
    }));
    const job = await begin({
      delegate: {identityID: address(2), systemID},
      appEncryption: false,
      requiresSharedStorage: true,
    });

    await approveAuthorization(job.id, {
      selectedIdentity,
      storageBindings: [{
        storageIdentity: address(8),
        revocationIdentity: user.identityID,
        recoveryIdentity: user.identityID,
      }],
    });

    const [grant, binding] = mockEncrypt.mock.calls[0][1];
    expect(grant.getDelegateSystemID(DEFAULT_VERUS_CHAINID)).toBe(systemID);
    expect(grant.toPayload().s).toBe(
      systemID === DEFAULT_VERUS_CHAINID ? undefined : systemID,
    );
    expect(binding.toPayload()).not.toHaveProperty('s');
    expect(grant.data.storageManifestHash).toBe(
      deriveAppAuthorizationStorageManifest([binding], systemID),
    );
  },
);

it('rejects app key replacement during fee review without broadcasting the prepared grant', async () => {
  const job = await begin();
  mockPlanCurrent.mockImplementationOnce(async () => {
    mockDelegator = {
      ...mockDelegator,
      txid: '33'.repeat(32),
      identity: {
        ...mockDelegator.identity,
        primaryaddresses: [
          require('@bitgo/utxo-lib')
            .ECPair.fromPrivateKeyBuffer(
              Buffer.alloc(32, 3),
              require('@bitgo/utxo-lib').networks.verus,
            )
            .getAddress(),
        ],
      },
    };
  });

  await expect(
    approveAuthorization(job.id, {selectedIdentity: user}),
  ).rejects.toThrow('app signing authority changed');
  const saved = await getAuthorizationJob(job.id);
  expect(saved.transactions.grant.status).toBe('prepared');
  expect(saved.approvedDelegator.txid).not.toBe(mockDelegator.txid);
});

it('allows unrelated app updates without replacing the approved baseline', async () => {
  const job = await begin();
  const approved = mockDelegator;
  mockPlanCurrent.mockImplementationOnce(async () => {
    mockDelegator = {
      ...mockDelegator,
      txid: '33'.repeat(32),
      identity: {...mockDelegator.identity, privateaddress: 'updated'},
    };
  });

  await approveAuthorization(job.id, {selectedIdentity: user});
  const admitted = await getAuthorizationJob(job.id);
  expect(admitted.approvedDelegator.txid).toBe(approved.txid);
  expect(admitted.expectedGrant.dr[0]).toBe(approved.txid);
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const saved = await getAuthorizationJob(job.id);
  expect(saved.responseHex).toBeTruthy();
});

it('accepts the same approved outpoint confirmed at a different block height', async () => {
  const job = await begin();
  const approved = mockDelegator;
  mockPlanCurrent.mockImplementationOnce(async () => {
    mockDelegator = {...mockDelegator, blockheight: approved.blockheight + 1};
  });

  await approveAuthorization(job.id, {selectedIdentity: user});
  expect((await getAuthorizationJob(job.id)).expectedGrant.dr).toEqual([
    approved.txid,
    approved.vout,
  ]);
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);

  const saved = await getAuthorizationJob(job.id);
  expect(saved.responseHex).toBeTruthy();
  expect(mockLoadRevision).not.toHaveBeenCalled();
});

it('withholds the response when app authority changes after confirmation', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockSigningKeys.mockImplementationOnce(() => {
    mockDelegator = {
      ...mockDelegator,
      status: 'revoked',
      identity: {
        ...mockDelegator.identity,
        flags:
          require('verus-typescript-primitives').IDENTITY_FLAG_REVOKED.toNumber(),
      },
    };
  });

  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'app signing authority changed',
  );
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
});

it('rejects a reorganized app baseline even when its current signing keys still match', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockDelegator = {...mockDelegator, txid: '33'.repeat(32)};
  mockLoadRevision.mockRejectedValue(
    new Error('Approved revision unavailable'),
  );
  mockConfirm.mockResolvedValue(true);

  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'Approved revision unavailable',
  );
  expect(mockLoadRevision).toHaveBeenCalledWith(
    expect.anything(),
    {identityID: address(1), systemID: user.systemID},
    {txid: '22'.repeat(32), vout: 0},
  );
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
});

it('binds review to current D after the concurrent signature verification finishes', async () => {
  const job = await begin();
  const signedDelegate = mockDelegate;
  mockLoadIdentity.mockImplementation(async (_source, binding, height) =>
    binding.identityID === mockDelegate.identity.identityaddress &&
    height != null
      ? signedDelegate
      : mockDelegate,
  );
  mockVerify.mockImplementationOnce(async () => {
    mockDelegate = {...mockDelegate, txid: '22'.repeat(32)};
    return true;
  });

  const review = await loadAuthorizationReview(job.id);
  expect(review.delegateRevision.txid).toBe(mockDelegate.txid);
  expect(mockSignerEvidence).toHaveBeenLastCalledWith(
    expect.anything(),
    signedDelegate,
    mockDelegate,
  );
});

it('refreshes an already confirmed grant once after opening response signing keys', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockLoadCredentials.mockClear();
  await prepareAuthorizationResponse(job.id);
  expect(mockLoadCredentials).toHaveBeenCalledTimes(1);
  expect(mockLoadCredentials.mock.invocationCallOrder[0]).toBeGreaterThan(
    mockSigningKeys.mock.invocationCallOrder[0],
  );
  expect((await getAuthorizationJob(job.id)).responseHex).toBeTruthy();
});

it('does not trust saved grant confirmation if the grant disappears during key access', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockSigningKeys.mockImplementationOnce(() => {
    mockView = {records: [], grants: []};
  });
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow('absent');
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
});

it('does not sign a response if the previously confirmed grant leaves the active chain', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockConfirm.mockResolvedValue(false);
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'Wait for',
  );
  const saved = await getAuthorizationJob(job.id);
  expect(saved.grantConfirmed).toBe(false);
  expect(saved.responseHex).toBeUndefined();
});

it.each([false, true])(
  'reports response destination availability without exposing the signed response: %s',
  async hasResponseDestination => {
    const job = await begin({
      ...(hasResponseDestination
        ? {
            responseURIs: [
              ResponseURI.fromUriString('https://example.com/response'),
            ],
          }
        : {}),
    });
    const review = await loadAuthorizationReview(job.id);
    expect(review.hasResponseDestination).toBe(hasResponseDestination);
    expect(review.responseHex).toBeUndefined();
    expect(
      (await cancelAuthorization(job.id, user)).hasResponseDestination,
    ).toBe(hasResponseDestination);
  },
);

it('exports only the exact frozen response without preparing or signing again', async () => {
  const job = await begin();
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow(
    'Prepare the authorization response first',
  );
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  const summary = await prepareAuthorizationResponse(job.id);
  const frozen = (await getAuthorizationJob(job.id)).responseHex;
  mockSigningKeys.mockClear();
  const response = await loadPreparedAuthorizationResponse(job.id);
  expect(response).toBeInstanceOf(GenericResponse);
  expect(response.toBuffer().toString('hex')).toBe(frozen);
  expect(summary.responseHex).toBeUndefined();
  expect(mockSigningKeys).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();

  response.requestHash = requestFromAuthorizationJob(job).getRawDataSha256();
  mockData.authorizationJobs.jobs[job.id].responseHex = response
    .toBuffer()
    .toString('hex');
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow(
    'saved response is invalid',
  );

  mockData.authorizationJobs.jobs[job.id].responseHex = frozen + '00';
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow(
    'saved response is invalid',
  );
});

it('rejects response export after a wallet switch or local cancellation', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const context = captureAuthorizationContext();
  mockState.authentication.sessionEpoch += 1;
  await expect(
    loadPreparedAuthorizationResponse(job.id, context),
  ).rejects.toMatchObject({code: 'SESSION_CHANGED'});

  await cancelAuthorization(job.id);
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow(
    'cancelled in this wallet',
  );
});

it.each([
  ['an existing identity without a gift', undefined, false],
  [
    'an existing identity alongside other gifts',
    {identityID: address(8), systemID: user.systemID},
    false,
  ],
  [
    'an existing identity on a different system from the gift',
    {...user, systemID: address(8)},
    false,
  ],
  ['the gifted response identity', user, true],
])(
  'requires full authority control only for %s when gifted',
  async (_label, gifted, requireAuthorityControl) => {
    const job = await begin();
    if (gifted) {
      await updateAuthorizationJob(job.id, {
        hasGift: true,
        giftConfirmed: true,
        giftDiscovery: {
          systems: [
            {
              systemId: gifted.systemID,
              identities: [{identityAddress: gifted.identityID}],
            },
          ],
        },
      });
    }

    await approveAuthorization(job.id, {selectedIdentity: user});
    mockIndependent.mockClear();
    mockConfirm.mockResolvedValue(true);
    await prepareAuthorizationResponse(job.id);

    expect(mockIndependent).toHaveBeenCalled();
    for (const [selected, context] of mockIndependent.mock.calls) {
      expect(selected).toEqual(user);
      expect(context.requireAuthorityControl).toBe(requireAuthorityControl);
    }
    expect(mockSigningKeys).toHaveBeenCalledWith(
      user,
      expect.objectContaining({requireAuthorityControl}),
    );
  },
);

it('completes after expiry only for a recorded timely submission and never rebuilds it', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  const later = jest
    .spyOn(Date, 'now')
    .mockReturnValue((job.expiryTime + 1) * 1000);
  try {
    const completed = await reconcileAuthorizationJob(job.id);
    expect(completed.status).toBe('response_ready');
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(mockFreshView).toHaveBeenCalled();
  } finally {
    later.mockRestore();
  }
});

it('links the confirmed nongift U and refreshes wallet cards only after its grant is verified', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  expect(mockRecordStorage).not.toHaveBeenCalled();
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  expect(mockRecordStorage).toHaveBeenCalledWith(
    expect.any(Object),
    expect.any(Object),
    [],
    [
      expect.objectContaining({
        fullyqualifiedname: 'user@',
        identity: expect.objectContaining({identityaddress: user.identityID}),
      }),
    ],
  );
  expect((await getAuthorizationJob(job.id)).userIdentityLinked).toBe(true);
  expect(
    require('../../identityManagement/unlinkAfterUpdate')
      .refreshLinkedIdentityWallet,
  ).toHaveBeenCalledWith('VRSC', expect.any(Object));
  await reconcileAuthorizationJob(job.id);
  expect(mockRecordStorage).toHaveBeenCalledTimes(1);
});

it('does not link U or persist grant confirmation when the final freshness check fails', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  const before = await getAuthorizationJob(job.id);
  mockConfirm.mockResolvedValue(true);
  mockReadScope.mockImplementationOnce(async (context, operation) => {
    await operation(context);
    throw new Error('Final identity evidence changed');
  });

  await expect(reconcileAuthorizationJob(job.id)).rejects.toThrow(
    'Final identity evidence changed',
  );
  expect(mockLink).not.toHaveBeenCalled();
  expect(mockRecordStorage).not.toHaveBeenCalled();
  expect(await getAuthorizationJob(job.id)).toEqual(before);
});

it('does not complete a removal when the final freshness check fails', async () => {
  const job = await createAuthorizationMaintenanceJob(user, {
    appID: address(1),
    delegateID: address(2),
    grantIDs: ['aa'.repeat(32)],
    users: [user],
    values: [],
  });
  await updateAuthorizationJob(job.id, {
    status: 'waiting_for_grant_confirmation',
    transactions: {'remove-grants': receipt()},
  });
  mockConfirm.mockResolvedValue(true);
  mockView = {records: [], grants: []};
  mockReadScope.mockImplementationOnce(async (context, operation) => {
    await operation(context);
    throw new Error('Final identity evidence changed');
  });

  await expect(reconcileAuthorizationJob(job.id)).rejects.toThrow(
    'Final identity evidence changed',
  );
  expect((await getAuthorizationJob(job.id)).status).toBe(
    'waiting_for_grant_confirmation',
  );
});

it('preserves inherited nonroot storage in the same transaction that revokes its instance', async () => {
  const nonrootUser = {...user, systemID: address(3)};
  const binding = new AuthorizationStorageBindingCredential({
    version: AuthorizationStorageBindingCredential.VERSION_CURRENT,
    grantID: '55'.repeat(32),
    relationshipIndex: 0,
    storageID: address(8),
  });
  const grant = new AuthorizationCredential({
    version: AuthorizationCredential.VERSION_CURRENT,
    flags: AuthorizationCredential.FLAG_CONTAINS_STORAGE_BINDINGS,
    grantID: binding.data.grantID,
    delegateSystemID: nonrootUser.systemID,
    delegatorSystemID: nonrootUser.systemID,
    delegateRevision: {txid: mockDelegate.txid, vout: mockDelegate.vout},
    delegatorRevision: {txid: mockDelegator.txid, vout: mockDelegator.vout},
    storageManifestHash: deriveAppAuthorizationStorageManifest(
      [binding],
      nonrootUser.systemID,
    ),
  });
  const entries = [grant, binding].map((record, index) => ({
    ...recordEntry(record),
    source: {outerKey: address(9), storedValue: Buffer.from([index])},
  }));
  const view = {
    rootSystemID: DEFAULT_VERUS_CHAINID,
    grants: [entries[0]],
    storageBindings: [entries[1]],
  };
  mockLoadCredentials.mockResolvedValue(view);

  await revokeAuthorization(nonrootUser, address(1), address(2));

  const replacements = mockEncrypt.mock.calls[0][1];
  expect(replacements).toHaveLength(1);
  expect(replacements[0].toPayload()).toEqual({
    ...binding.toPayload(),
    s: nonrootUser.systemID,
  });
  expect(binding.toPayload()).not.toHaveProperty('s');
  const {buildAuthorizationRemovals} = require('../../appAuthorization/credentials');
  expect(buildAuthorizationRemovals).toHaveBeenCalledWith(entries);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][1].updates[0].contentmultimap[address(9)])
    .toEqual(['aa']);
});

it('revokes only the selected app instance across user identities in one transaction', async () => {
  const secondUser = {...user, identityID: address(6)};
  const entry = (grantID, appID, delegateID) => ({
    record: {
      data: {grantID},
      getDelegateSystemID: () => user.systemID,
      getDelegatorSystemID: () => user.systemID,
    },
    identities: {appID, delegateID},
    source: {outerKey: address(9), storedValue: Buffer.from(grantID, 'hex')},
  });
  const first = entry('11'.repeat(32), address(1), address(2));
  const second = entry('22'.repeat(32), address(1), address(2));
  const sibling = entry('33'.repeat(32), address(1), address(7));
  const otherApp = entry('44'.repeat(32), address(8), address(2));
  const firstView = {
    grants: [first, sibling, otherApp],
    storageBindings: [],
  };
  const secondView = {grants: [second], storageBindings: []};
  mockLoadCredentials.mockImplementation(async selected =>
    selected.identityID === user.identityID ? firstView : secondView,
  );

  const result = await revokeAuthorization(user, address(1), address(2), {
    relatedUsers: [secondUser, user, secondUser],
  });

  expect(result.pending).toBe(true);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  const options = mockSubmit.mock.calls[0][1];
  expect(options.updates.map(update => update.identityID).sort()).toEqual(
    [user.identityID, secondUser.identityID].sort(),
  );
  expect(options.signingIdentities).toHaveLength(2);
  expect(options.feeType).toBe('removal');
  const {
    buildAuthorizationRemovals,
  } = require('../../appAuthorization/credentials');
  expect(
    buildAuthorizationRemovals.mock.calls.map(([entries]) => entries),
  ).toEqual(expect.arrayContaining([[first], [second]]));
  expect(firstView.grants).toEqual([first, sibling, otherApp]);
  expect(firstView.storageBindings).toEqual([]);
  expect(secondView.storageBindings).toEqual([]);
  expect(mockLink).not.toHaveBeenCalled();
  expect(mockRecordStorage).not.toHaveBeenCalled();

  const job = await getAuthorizationJob(result.jobId);
  expect(job.targets.users).toHaveLength(2);
  expect(job.targets.grantIDs).toEqual(['11'.repeat(32), '22'.repeat(32)]);
  expect(job.status).toBe('waiting_for_removal_confirmation');
  mockConfirm.mockResolvedValue(true);
  mockLoadCredentials.mockImplementation(async selected =>
    selected.identityID === user.identityID
      ? {grants: [sibling, otherApp]}
      : secondView,
  );
  await expect(reconcileAuthorizationJob(result.jobId)).rejects.toThrow(
    'approval is still present',
  );
  mockLoadCredentials.mockImplementation(async selected =>
    selected.identityID === user.identityID
      ? {grants: [sibling, otherApp]}
      : {grants: []},
  );
  expect((await reconcileAuthorizationJob(result.jobId)).status).toBe(
    'complete',
  );
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it('does not sign or publish a response before the final freshness check succeeds', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockLink.mockClear();
  mockRecordStorage.mockClear();
  const {IdentitySignature} = require('@bitgo/utxo-lib');
  const sign = jest.spyOn(IdentitySignature.prototype, 'signHashOffline');
  mockReadScope.mockImplementationOnce(async (context, operation) => {
    await operation(context);
    throw new Error('Final identity evidence changed');
  });

  try {
    await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
      'Final identity evidence changed',
    );
    expect(mockSigningKeys).toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
    expect(mockLink).not.toHaveBeenCalled();
    expect(mockRecordStorage).not.toHaveBeenCalled();
    expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
  } finally {
    sign.mockRestore();
  }
});

it('exposes only an unambiguous requested user identity for selection defaults', async () => {
  const {
    RecipientConstraint,
    CompactIAddressObject,
  } = require('verus-typescript-primitives');
  const constraint = identityID =>
    new RecipientConstraint({
      type: RecipientConstraint.REQUIRED_ID,
      identity: CompactIAddressObject.fromAddress(identityID),
    });
  const explicit = await begin({
    recipientConstraints: [constraint(user.identityID)],
  });
  expect((await loadAuthorizationReview(explicit.id)).requestedUserID).toBe(
    user.identityID,
  );
  // Use a fresh logical request for the alternative list.
  const ambiguous = await begin({
    requestID: address(9),
    recipientConstraints: [constraint(user.identityID), constraint(address(8))],
  });
  expect(
    (await loadAuthorizationReview(ambiguous.id)).requestedUserID,
  ).toBeNull();
});

it('requires a fresh user review if D changes after the review screen', async () => {
  const job = await begin();
  const saved = await getAuthorizationJob(job.id);
  mockStorageWrite.mockClear();
  mockDelegate = {...mockDelegate, txid: '22'.repeat(32)};
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(
      approveAuthorization(job.id, {selectedIdentity: user}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_DELEGATE_CHANGED'});
  }
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockEncrypt).not.toHaveBeenCalled();
  expect(mockStorageWrite).not.toHaveBeenCalled();
  expect(await getAuthorizationJob(job.id)).toEqual(saved);

  const refreshed = await loadAuthorizationReview(job.id);
  mockReviewedRevisions.set(job.id, refreshed.delegateRevision);
  await approveAuthorization(job.id, {selectedIdentity: user});
  expect((await getAuthorizationJob(job.id)).approvedDelegate.txid).toBe(
    mockDelegate.txid,
  );
});

it('displays the verified delegate without persisting a review baseline', async () => {
  const job = await begin();
  const saved = await getAuthorizationJob(job.id);
  expect(mockStorageWrite).toHaveBeenCalledTimes(1);
  expect(saved.reviewedDelegate).toBeUndefined();
  mockStorageWrite.mockClear();

  const review = await loadAuthorizationReview(job.id);
  await loadAuthorizationReview(job.id);

  expect(review).toMatchObject({
    delegateName: 'instance@',
    delegateRevision: {txid: mockDelegate.txid, vout: 0, blockheight: 50},
  });
  expect(mockStorageWrite).not.toHaveBeenCalled();
  expect(await getAuthorizationJob(job.id)).toEqual(saved);
});

it.each([undefined, {}, {txid: '11'.repeat(32), vout: '0'}])(
  'requires a valid displayed revision for a fresh approval: %p',
  async delegateRevision => {
    const job = await begin();
    mockStorageWrite.mockClear();

    await expect(
      approveAuthorization(job.id, {selectedIdentity: user, delegateRevision}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_DELEGATE_CHANGED'});

    expect(mockStorageWrite).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  },
);

it('rechecks expiry and current delegate policy after encryption and before submission', async () => {
  const job = await begin();
  mockEncrypt.mockImplementation(async () => {
    mockVerify.mockResolvedValue(false);
    return {[address(9)]: ['aa']};
  });
  await expect(
    approveAuthorization(job.id, {selectedIdentity: user}),
  ).rejects.toThrow('no longer valid');
  expect((await getAuthorizationJob(job.id)).transactions.grant.status).toBe(
    'prepared',
  );
});

it('rejects substituted confirmed credentials and absent management before signing', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  mockGrant.data.flags = AuthorizationCredential.FLAG_CONTAINS_STORAGE_BINDINGS;
  mockGrant.data.storageManifestHash = '77'.repeat(32);
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'differ from',
  );
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
});

it.each(['appID', 'delegateID', 'unavailable'])(
  'withholds the response when resolved approval identities are %s',
  async problem => {
    const job = await begin();
    await approveAuthorization(job.id, {selectedIdentity: user});
    mockConfirm.mockResolvedValue(true);
    if (problem === 'unavailable') delete mockView.records[0].identities;
    else mockView.records[0].identities[problem] = address(8);

    await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
      'approved identity revisions could not be verified',
    );
    expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
  },
);

it('compacts before notifying the app and retains exactly the same signed response after a failed POST', async () => {
  const job = await begin({
    responseURIs: [
      ResponseURI.fromUriString(
        'https://example.com/response',
        ResponseURI.TYPE_POST,
      ),
    ],
  });
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  mockDeliver
    .mockImplementationOnce(async () => {
      const saved = await getAuthorizationJob(job.id);
      expect(saved.status).toBe('response_ready');
      expect(saved.responseHex).toBeTruthy();
      expect(saved.transactions.grant).not.toHaveProperty('rawTx');
      expect(saved).not.toHaveProperty('authorizationPlan');
      expect(saved).not.toHaveProperty('appEncryptionResponse');
      throw new Error('Offline');
    })
    .mockResolvedValueOnce(undefined);
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow('Offline');
  const failed = await getAuthorizationJob(job.id);
  const prepared = failed.responseHex;
  expect(prepared).toBeTruthy();
  expect(failed.status).toBe('response_ready');
  const confirmationReads = mockConfirm.mock.calls.length;
  await deliverAuthorizationResponse(job.id);
  const delivered = mockDeliver.mock.calls.map(([, response]) =>
    response.toBuffer().toString('hex'),
  );
  expect(delivered).toEqual([prepared, prepared]);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSigningKeys).toHaveBeenCalledTimes(1);
  expect(mockDeriveChannel).toHaveBeenCalledTimes(1);
  expect(mockConfirm).toHaveBeenCalledTimes(confirmationReads);
  const response = new GenericResponse();
  response.fromBuffer(Buffer.from(prepared, 'hex'));
  expect(response.signature.identityID.toIAddress()).toBe(user.identityID);
  expect((await getAuthorizationJob(job.id)).status).toBe('complete');
});

it('does not persist a plan when the user declines its prepared fee review', async () => {
  const job = await begin();
  const reviewed = await getAuthorizationJob(job.id);
  mockStorageWrite.mockClear();
  mockSubmit.mockImplementationOnce(async (_id, options) => {
    expect(options.jobChanges.authorizationPlan.updates).toHaveLength(1);
    expect(options.jobChanges.expectedGrant).toBeTruthy();
    expect(await getAuthorizationJob(job.id)).toEqual(reviewed);
    throw new Error('Authorization update cancelled before signing.');
  });

  await expect(
    approveAuthorization(job.id, {selectedIdentity: user}),
  ).rejects.toThrow('cancelled before signing');

  expect(mockStorageWrite).not.toHaveBeenCalled();
  expect(await getAuthorizationJob(job.id)).toEqual(reviewed);
});

it('does not rewrite an unchanged pending or confirmed authorization', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockStorageWrite.mockClear();
  const pending = await getAuthorizationJob(job.id);

  await reconcileAuthorizationJob(job.id);
  await reconcileAuthorizationJob(job.id);
  expect(mockStorageWrite).not.toHaveBeenCalled();
  expect((await getAuthorizationJob(job.id)).revision).toBe(pending.revision);

  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockStorageWrite.mockClear();
  const confirmed = await getAuthorizationJob(job.id);
  await reconcileAuthorizationJob(job.id);
  expect(mockStorageWrite).not.toHaveBeenCalled();
  expect((await getAuthorizationJob(job.id)).revision).toBe(confirmed.revision);
});

it('saves only the final response and compact receipts in the response preparation write', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockStorageWrite.mockClear();

  await prepareAuthorizationResponse(job.id);

  expect(mockStorageWrite).toHaveBeenCalledTimes(1);
  const saved = await getAuthorizationJob(job.id);
  expect(saved.status).toBe('response_ready');
  expect(saved.appEncryptionResponse).toBeUndefined();
  expect(saved.authorizationPlan).toBeUndefined();
  expect(saved.approvedDelegator).toEqual({txid: mockDelegator.txid, vout: mockDelegator.vout});
  expect(saved.expectedGrant).toBeUndefined();
  expect(saved.transactions.grant.rawTx).toBeUndefined();
  expect(saved.responseHex).toBeTruthy();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it('keeps the redirect ready until launch succeeds and retries the frozen response after failure', async () => {
  const job = await begin({
    responseURIs: [ResponseURI.fromUriString('https://example.com/response')],
  });
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const prepared = await getAuthorizationJob(job.id);
  mockDeliver.mockImplementationOnce(async () => {
    expect(await getAuthorizationJob(job.id)).toMatchObject({
      status: 'response_ready', responseHex: prepared.responseHex,
    });
    throw new Error('Could not open requester');
  });

  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow(
    'Could not open requester',
  );
  expect(await getAuthorizationJob(job.id)).toMatchObject({
    status: 'response_ready',
    responseHex: prepared.responseHex,
  });
  await deliverAuthorizationResponse(job.id);
  expect(await loadAuthorizationReview(job.id)).toMatchObject({
    status: 'complete',
    canRetryResponse: true,
  });
  expect(mockDeriveChannel).toHaveBeenCalledTimes(1);
});

it('reopens a completed removal without requesting deleted transaction payloads', async () => {
  const job = await createAuthorizationMaintenanceJob(user, {
    appID: address(1),
    delegateID: address(2),
    grantIDs: ['aa'.repeat(32)],
    users: [user],
    values: ['large removed credential'],
  });
  await updateAuthorizationJob(job.id, {
    status: 'complete',
    transactions: {'remove-grants': receipt()},
  });
  const saved = await getAuthorizationJob(job.id);
  expect(saved.transactions['remove-grants'].rawTx).toBeUndefined();
  expect(saved.targets.values).toBeUndefined();
  mockConfirm.mockClear();
  mockLoadCredentials.mockClear();

  await expect(reconcileAuthorizationJob(job.id)).resolves.toMatchObject({
    status: 'complete',
  });
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(mockLoadCredentials).not.toHaveBeenCalled();
});

it('reopens an expired unmined removal for review and retains its receipt', async () => {
  const job = await createAuthorizationMaintenanceJob(user, {users: [user], grantIDs: []});
  const saved = receipt();
  await updateAuthorizationJob(job.id, {
    status: 'waiting_for_removal_confirmation', transactions: {'remove-grants': saved},
  });
  mockTransactionStatus.mockResolvedValueOnce('expired');
  expect((await reconcileAuthorizationJob(job.id)).status).toBe('ready_for_authorization');
  expect((await getAuthorizationJob(job.id)).transactions['remove-grants']).toEqual(saved);
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('notifies with real SDK shared-storage response codecs and retries the exact confirmed grant response', async () => {
  const job = await begin({
    requiresSharedStorage: true,
    responseURIs: [ResponseURI.fromUriString('https://example.com/response')],
  });
  const request = requestFromAuthorizationJob(
    await getAuthorizationJob(job.id),
  );
  const grantID = deriveAppAuthorizationGrantID(
    user,
    {identityID: job.delegateId, systemID: job.systemId},
    job.appId,
    request.getRawDataSha256().toString('hex'),
  );
  const storage = {
    storageID: address(8),
    revocationID: address(6),
    recoveryID: address(7),
    userKeyID: '33'.repeat(20),
    appKeyIDs: ['44'.repeat(20)],
  };
  const management = [
    new AuthorizationStorageBindingCredential({
      version: AuthorizationStorageBindingCredential.VERSION_CURRENT,
      grantID,
      relationshipIndex: 0,
      storageSystemID: user.systemID,
      storageID: storage.storageID,
    }),
  ];
  const grant = new AuthorizationCredential({
    version: AuthorizationCredential.VERSION_CURRENT,
    flags: AuthorizationCredential.FLAG_CONTAINS_STORAGE_BINDINGS,
    grantID,
    delegateSystemID: job.systemId,
    delegateRevision: {
      txid: mockDelegate.txid,
      vout: mockDelegate.vout,
    },
    delegatorRevision: {
      txid: mockDelegator.txid,
      vout: mockDelegator.vout,
    },
    storageManifestHash: deriveAppAuthorizationStorageManifest(management),
  });
  mockView = {
    records: [grant, ...management].map(recordEntry),
    grants: [recordEntry(grant)],
  };
  // Model the real Notify app entry point: storage and the grant already exist
  // on-chain, and durable job data stores ordinary address strings.
  await updateAuthorizationJob(job.id, {
    approved: true,
    selectedIdentity: user,
    approvedDelegate: mockDelegate,
    approvedDelegator: mockDelegator,
    grantID,
    storageBindings: [storage],
    expectedGrant: grant.toPayload(),
    transactions: {grant: receipt()},
  });
  mockConfirm.mockResolvedValue(true);
  expect((await reconcileAuthorizationJob(job.id)).status).toBe(
    'response_ready',
  );

  await prepareAuthorizationResponse(job.id);
  const frozen = (await getAuthorizationJob(job.id)).responseHex;
  const bytes = Buffer.from(frozen, 'hex');
  const response = new GenericResponse();
  expect(response.fromBuffer(bytes)).toBe(bytes.length);
  expect(response.toBuffer()).toEqual(bytes);
  const details = validateAppAuthorizationResponse(response, request, {
    ...user,
    parentID: mockResponseSigner.identity.parent,
  });
  expect(details.outcome).toBe(AppAuthorizationOutcome.SUCCESS);
  expect(response.requestHash).toEqual(request.getRawDataSha256(true));
  expect(details.storageIDs.map(entry => entry.storageID.toIAddress())).toEqual(
    [storage.storageID],
  );
  expect(details.storageIDs[0].systemID).toBeUndefined();
  expect(response.signature.signatureAsVch.length).toBeGreaterThan(0);

  mockDeliver
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce(undefined);
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow('Offline');
  await deliverAuthorizationResponse(job.id);
  expect(
    mockDeliver.mock.calls.map(([, sent]) => sent.toBuffer().toString('hex')),
  ).toEqual([frozen, frozen]);
  expect(mockSigningKeys).toHaveBeenCalledTimes(1);
  expect(mockSubmit).not.toHaveBeenCalled();
  expect((await getAuthorizationJob(job.id)).responseHex).toBe(frozen);
  expect((await getAuthorizationJob(job.id)).status).toBe('complete');
});

it('blocks approval when the experimental gate is disabled', async () => {
  const job = await begin();
  mockState.settings.generalWalletSettings.enableExperimentalGenericRequests = false;
  await expect(
    approveAuthorization(job.id, {selectedIdentity: user}),
  ).rejects.toThrow('experimental');
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('binds approval to the exact delegate revision whose signatures were checked', async () => {
  const job = await begin();
  mockSignerEvidence.mockReturnValue({valid: false});
  await expect(
    approveAuthorization(job.id, {selectedIdentity: user}),
  ).rejects.toThrow('reviewed delegate revision');
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockEncrypt).not.toHaveBeenCalled();
});

it('does not reactivate a cancelled request when it is replayed', async () => {
  const job = await begin();
  await cancelAuthorization(job.id, user);
  await expect(
    approveAuthorization(job.id, {selectedIdentity: user}),
  ).rejects.toThrow('cancelled');
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockEncrypt).not.toHaveBeenCalled();
});

it.each([
  [
    'unusable response identity',
    job => {
      mockIndependent.mockRejectedValue(new Error('Identity signing failed'));
    },
  ],
  [
    'invalid request signature',
    job => {
      mockVerify.mockResolvedValue(false);
    },
  ],
  [
    'offline identities',
    job => {
      mockLoadIdentity.mockRejectedValue(new Error('Offline'));
    },
  ],
  [
    'malformed saved request',
    job => {
      mockData.authorizationJobs.jobs[job.id].requestHex = '00';
    },
  ],
  [
    'disabled experimental setting',
    job => {
      mockState.settings.generalWalletSettings.enableExperimentalGenericRequests = false;
    },
  ],
])(
  'cancels locally despite %s and reloads without request or identity checks',
  async (_label, fail) => {
    const job = await begin();
    jest.clearAllMocks();
    fail(job);

    const cancelled = await cancelAuthorization(job.id, user);
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      approvalMayRemain: false,
    });
    // Nothing is ever signed or sent to the app for a cancelled request.
    expect(cancelled.canNotifyCancellation).toBeUndefined();
    expect(cancelled.canRetryResponse).toBe(false);
    const saved = await getAuthorizationJob(job.id);
    expect(saved.outcome).toBeUndefined();
    expect(saved.responseHex).toBeUndefined();
    await expect(loadAuthorizationReview(job.id)).resolves.toMatchObject({
      status: 'cancelled',
      selectionsLocked: true,
    });
    expect((await getAuthorizationJob(job.id)).status).toBe('cancelled');
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockLoadIdentity).not.toHaveBeenCalled();
    expect(mockIndependent).not.toHaveBeenCalled();
    expect(mockSigningKeys).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
  },
);

it('never prepares, signs or delivers a response for a cancelled request', async () => {
  const job = await begin();
  await cancelAuthorization(job.id, user);
  jest.clearAllMocks();

  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'cancelled in this wallet',
  );
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow(
    'cancelled in this wallet',
  );
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow(
    'cancelled in this wallet',
  );

  const saved = await getAuthorizationJob(job.id);
  expect(saved.status).toBe('cancelled');
  expect(saved.responseHex).toBeUndefined();
  expect(saved.cancellationResponseSent).toBeUndefined();
  expect(mockIndependent).not.toHaveBeenCalled();
  expect(mockSigningKeys).not.toHaveBeenCalled();
  expect(mockEncryptReply).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
  await expect(loadAuthorizationReview(job.id)).resolves.toMatchObject({
    status: 'cancelled',
    canRetryResponse: false,
  });
});

it('preserves gift discovery and the submitted authorization transaction without exposing recovery material', async () => {
  const job = await begin();
  const retained = {
    hasGift: true,
    giftDiscovery: {systems: [], seed: 'SECRET-SEED'},
    authorizationPlan: {giftIdentityIDs: [user.identityID]},
    transactions: {grant: receipt()},
    storageBindings: [
      {
        storageID: address(7),
        revocationID: user.identityID,
        recoveryID: user.identityID,
      },
    ],
  };
  await updateAuthorizationJob(job.id, retained);
  const result = await cancelAuthorization(job.id);

  expect(result).toMatchObject({
    status: 'cancelled',
    giftRecoveryPending: true,
  });
  expect(result.canNotifyCancellation).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain('SECRET-SEED');
  expect(result.requestHex).toBeUndefined();
  expect(result.transactions).toBeUndefined();
  expect(await getAuthorizationJob(job.id)).toMatchObject(retained);
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockConfirm).not.toHaveBeenCalled();
});

it.each(['prepared', 'broadcast_unknown', 'submitted'])(
  'stops locally after a %s grant without claiming cancellation or replaying it',
  async status => {
    const job = await begin();
    const grant = {
      ...receipt(),
      status,
      broadcastAttempted: status !== 'prepared',
    };
    await updateAuthorizationJob(job.id, {
      selectedIdentity: user,
      transactions: {grant},
      status: 'waiting_for_grant_confirmation',
    });
    jest.clearAllMocks();

    const result = await cancelAuthorization(job.id, {
      ...user,
      identityID: address(9),
    });
    // A grant that was signed but never handed off cannot be sent after
    // cancellation, so it is dropped. One that may be on the network stays.
    const mayRemain = status !== 'prepared';
    expect(result).toMatchObject({
      status: 'cancelled',
      selectedIdentity: user,
      approvalMayRemain: mayRemain,
    });
    expect(result.canNotifyCancellation).toBeUndefined();
    const saved = await getAuthorizationJob(job.id);
    expect(saved.transactions.grant).toEqual(mayRemain ? grant : undefined);
    expect(saved.outcome).toBeUndefined();
    await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
      'cancelled in this wallet',
    );
    await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow(
      'cancelled in this wallet',
    );
    await expect(
      approveAuthorization(job.id, {selectedIdentity: user}),
    ).rejects.toThrow('cancelled');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockIndependent).not.toHaveBeenCalled();
    expect((await getAuthorizationJob(job.id)).status).toBe('cancelled');
  },
);

it('preserves a frozen success response when stopped locally and never delivers it afterward', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const before = await getAuthorizationJob(job.id);
  jest.clearAllMocks();

  await expect(cancelAuthorization(job.id)).resolves.toMatchObject({
    status: 'cancelled',
    approvalMayRemain: true,
  });
  expect((await getAuthorizationJob(job.id)).responseHex).toBe(
    before.responseHex,
  );
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow(
    'cancelled in this wallet',
  );
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it('cancels a locked grant and prevents its interrupted operation from submitting', async () => {
  const job = await begin();
  mockSubmit.mockImplementationOnce(async (_id, options) => {
    await cancelAuthorization(job.id, user);
    await options.beforeSend();
  });
  await expect(approveAuthorization(job.id, {selectedIdentity: user})).rejects.toMatchObject({
    code: 'SESSION_CHANGED',
  });
  expect(await getAuthorizationJob(job.id)).toMatchObject({status: 'cancelled'});
  expect((await getAuthorizationJob(job.id)).transactions).toBeUndefined();
});

it('retains profile and storage guards for local cancellation', async () => {
  const job = await begin();
  const context = captureAuthorizationContext();
  mockState.authentication.sessionEpoch += 1;
  await expect(
    cancelAuthorization(job.id, user, context),
  ).rejects.toMatchObject({
    code: 'SESSION_CHANGED',
  });
  expect(mockData.authorizationJobs.jobs[job.id].status).not.toBe('cancelled');

  mockData.authorizationJobs.version += 1;
  await expect(cancelAuthorization(job.id, user)).rejects.toThrow(
    'Unsupported',
  );
  expect(mockData.authorizationJobs.jobs[job.id].status).not.toBe('cancelled');
});

it('rejects conflicting effective copies even when the first grant copy matches', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  const conflict = new AuthorizationCredential({
    ...mockGrant.data,
    delegatorRevision: {
      ...mockGrant.data.delegatorRevision,
      txid: '99'.repeat(32),
    },
  });
  mockView.records.push({record: conflict});
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'differ from',
  );
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
});

it('does not freeze a response signed with keys from an outdated user revision', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  await reconcileAuthorizationJob(job.id);
  mockIndependent.mockResolvedValue({
    ...mockResponseSigner,
    txid: '55'.repeat(32),
  });
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'response-signing identity changed',
  );
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
});

const beginCombinedCompletion = async (options = {}) => {
  const {
    AppEncryptionRequestDetails,
    SaplingPaymentAddress,
    CompactIAddressObject,
  } = require('verus-typescript-primitives');
  const recipient = new SaplingPaymentAddress({
    d: Buffer.alloc(11, 1),
    pkD: Buffer.alloc(32, 2),
  });
  const job = await begin({
    ...options,
    encryptResponseToAddress: recipient,
    appEncryption: new AppEncryptionRequestDetails({
      requestID: CompactIAddressObject.fromAddress(address(4)),
      encryptResponseToAddress: recipient,
    }),
  });
  const request = requestFromAuthorizationJob(
    await getAuthorizationJob(job.id),
  );
  const grantID = deriveAppAuthorizationGrantID(
    user,
    {identityID: job.delegateId, systemID: job.systemId},
    job.appId,
    request.getRawDataSha256().toString('hex'),
  );
  const grant = new AuthorizationCredential({
    version: AuthorizationCredential.VERSION_CURRENT,
    flags: AuthorizationCredential.FLAGS_NONE,
    grantID,
    delegateSystemID: job.systemId,
    delegateRevision: {
      txid: mockDelegate.txid,
      vout: mockDelegate.vout,
    },
    delegatorRevision: {
      txid: mockDelegator.txid,
      vout: mockDelegator.vout,
    },
  });
  mockView = {records: [recordEntry(grant)], grants: [recordEntry(grant)]};
  await updateAuthorizationJob(job.id, {
    approved: true,
    selectedIdentity: user,
    approvedDelegate: mockDelegate,
    approvedDelegator: mockDelegator,
    grantID,
    storageBindings: [],
    expectedGrant: grant.toPayload(),
    transactions: {grant: receipt()},
  });
  mockDeriveChannel.mockReset().mockResolvedValue({
    encryptedDescriptorJson: {
      version: 1,
      flags: 5,
      epk: '22'.repeat(32),
      objectdata: '33'.repeat(64),
    },
  });
  return {job, request};
};

it('withholds the bundled channel until the authorization transaction confirms', async () => {
  const {job} = await beginCombinedCompletion();
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow(
    'Wait for',
  );
  expect(mockDeriveChannel).not.toHaveBeenCalled();
  expect(
    (await getAuthorizationJob(job.id)).appEncryptionResponse,
  ).toBeUndefined();
});

it('returns both results and reuses the exact signed combined response after a failed callback', async () => {
  const {job, request} = await beginCombinedCompletion();
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const saved = await getAuthorizationJob(job.id);
  const response = new GenericResponse();
  response.fromBuffer(Buffer.from(saved.responseHex, 'hex'));
  expect(response.details).toHaveLength(2);
  expect(
    validateAppAuthorizationResponse(response, request, {
      ...user,
      parentID: address(3),
    }).outcome,
  ).toBe(AppAuthorizationOutcome.SUCCESS);
  expect(response.details[1].data.data.hasEncryptedData()).toBe(true);
  expect(saved.appEncryptionResponse).toBeUndefined();
  mockDeliver
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce(undefined);
  await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow('Offline');
  await deliverAuthorizationResponse(job.id);
  expect(mockDeriveChannel).toHaveBeenCalledTimes(1);
  expect(
    mockDeliver.mock.calls.map(([, reply]) => reply.toBuffer().toString('hex')),
  ).toEqual([saved.responseHex, saved.responseHex]);
});

it.each(['callback', 'manual export'])(
  'withholds a frozen channel when its grant is revoked before %s',
  async destination => {
    const responseURIs = destination === 'callback'
      ? [ResponseURI.fromUriString('https://example.com/response')]
      : [];
    const {job, request} = await beginCombinedCompletion({responseURIs});
    mockConfirm.mockResolvedValue(true);
    await prepareAuthorizationResponse(job.id);
    const saved = await getAuthorizationJob(job.id);

    // Compaction keeps the original grant ID after discarding the signing plan.
    expect(saved.authorizationPlan).toBeUndefined();
    mockRecheckGrant.mockRejectedValue(new Error('The grant was revoked.'));
    const exportResponse = jest.fn();
    await expect(deliverAuthorizationResponse(job.id, {}, exportResponse))
      .rejects.toThrow('revoked');
    await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow('revoked');

    const [checkedRequest, signer, , grantID] = mockRecheckGrant.mock.calls[0];
    expect(checkedRequest.toBuffer()).toEqual(request.toBuffer());
    expect(signer).toMatchObject(user);
    expect(grantID).toBe(saved.grantID);
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(exportResponse).not.toHaveBeenCalled();
    expect((await getAuthorizationJob(job.id)).status).toBe('response_ready');
  },
);

it('matches a frozen channel to the reviewed grant and supports older compacted jobs', async () => {
  const {job} = await beginCombinedCompletion();
  mockConfirm.mockResolvedValue(true);
  await prepareAuthorizationResponse(job.id);
  const saved = await getAuthorizationJob(job.id);
  const original = mockView.grants[0].record;
  const revised = new AuthorizationCredential({
    ...original.data,
    delegatorRevision: {txid: '77'.repeat(32), vout: 0},
  });

  mockRecheckGrant.mockResolvedValueOnce(revised);
  await expect(loadPreparedAuthorizationResponse(job.id)).rejects.toThrow('active grant differs');

  // Earlier versions discarded the delegator outpoint after signing.
  await updateAuthorizationJob(job.id, {approvedDelegator: undefined});
  const response = await loadPreparedAuthorizationResponse(job.id);
  expect(response.toBuffer().toString('hex')).toBe(saved.responseHex);
});

it('does not release a bundled response if the grant disappears during channel derivation', async () => {
  const {job} = await beginCombinedCompletion();
  mockConfirm.mockResolvedValue(true);
  mockDeriveChannel.mockImplementationOnce(async () => {
    mockView = {records: [], grants: []};
    return {
      encryptedDescriptorJson: {
        version: 1,
        flags: 5,
        epk: '22'.repeat(32),
        objectdata: '33'.repeat(64),
      },
    };
  });
  await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow('absent');
  expect((await getAuthorizationJob(job.id)).responseHex).toBeUndefined();
  expect(mockDeliver).not.toHaveBeenCalled();
});

const beginApprovalWithStorage = async (gift = false) => {
  const {
    AppEncryptionRequestDetails,
    SaplingPaymentAddress,
    CompactIAddressObject,
  } = require('verus-typescript-primitives');
  const recipient = new SaplingPaymentAddress({
    d: Buffer.alloc(11, 1),
    pkD: Buffer.alloc(32, 2),
  });
  const job = await begin({
    encryptResponseToAddress: recipient,
    appEncryption: new AppEncryptionRequestDetails({
      requestID: CompactIAddressObject.fromAddress(address(4)),
      encryptResponseToAddress: recipient,
    }),
  });
  const storage = {
    storageID: address(7),
    revocationID: user.identityID,
    recoveryID: user.identityID,
  };
  const plan = {
    updates: [
      {identityID: user.identityID, reviewedRevision: mockResponseSigner},
      {identityID: storage.storageID, changes: {minimumsignatures: 1}},
    ],
    projectedUser: {
      identityaddress: user.identityID,
      parent: address(3),
      privateaddress: 'future-wallet-private',
    },
    storageBindings: [
      {...storage, userKeyID: '11'.repeat(20), appKeyIDs: ['22'.repeat(20)]},
    ],
    signingIdentities: gift ? [] : [user],
    signingKeyIDs: ['11'.repeat(20)],
    reviewedIdentities: [],
    giftIdentityIDs: gift ? [user.identityID, storage.storageID] : [],
    ...(gift
      ? {
          ownerWalletBinding: {},
          fundingUtxos: [{txid: 'donor-funds', outputIndex: 0}],
          changeAddress: 'wallet-change',
        }
      : {}),
  };
  if (gift)
    await updateAuthorizationJob(job.id, {
      hasGift: true,
      giftDiscovery: {
        systems: [
          {
            systemId: user.systemID,
            claimWif: 'DONOR-TEST-KEY',
            identities: [
              {identityAddress: user.identityID},
              {identityAddress: storage.storageID},
            ],
          },
        ],
      },
    });
  mockPreparePlan.mockReset().mockResolvedValue(plan);
  mockPlanCurrent.mockReset().mockResolvedValue(undefined);
  mockProjectedEncrypt
    .mockReset()
    .mockImplementation((selected, records) => mockEncrypt(selected, records));
  mockRecoverGift
    .mockReset()
    .mockImplementation((saved, context) =>
      updateAuthorizationJob(
        saved.id,
        {giftConfirmed: true, unresolvedGiftIdentities: []},
        context,
      ),
    );
  return {
    job,
    plan,
    selection: {
      selectedIdentity: user,
      storageBindings: [
        {
          storageIdentity: storage.storageID,
          revocationIdentity: storage.revocationID,
          recoveryIdentity: storage.recoveryID,
        },
      ],
    },
  };
};

it('classifies a nongift S confirmed after local cancellation without reactivating or resubmitting', async () => {
  const {job, selection} = await beginApprovalWithStorage();
  await approveAuthorization(job.id, selection);
  await cancelAuthorization(job.id);
  mockConfirm.mockResolvedValue(true);
  mockRecordStorage.mockImplementation(async saved => ({
    ...saved,
    storageIdentitiesManaged: true,
  }));
  const result = await reconcileAuthorizationJob(job.id);
  expect(result.status).toBe('cancelled');
  expect((await getAuthorizationJob(job.id)).storageIdentitiesManaged).toBe(
    true,
  );
  expect(mockRecordStorage).toHaveBeenCalledTimes(1);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockLink).not.toHaveBeenCalled();
  expect(mockSigningKeys).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
  mockIndependent.mockRejectedValue(new Error('Offline'));
  expect((await loadAuthorizationReview(job.id)).status).toBe('cancelled');
});

it.each([false, true])(
  'retries wallet-card refresh before committing identity completion markers (cancelled=%s)',
  async cancelled => {
    const {job, selection} = await beginApprovalWithStorage();
    await approveAuthorization(job.id, selection);
    if (cancelled) await cancelAuthorization(job.id);
    mockConfirm.mockResolvedValue(true);
    mockRecordStorage.mockImplementation(async saved => ({
      ...saved,
      storageIdentitiesManaged: true,
    }));
    const {
      refreshLinkedIdentityWallet,
    } = require('../../identityManagement/unlinkAfterUpdate');
    refreshLinkedIdentityWallet.mockRejectedValueOnce(
      new Error('Card refresh failed'),
    );
    await expect(reconcileAuthorizationJob(job.id)).rejects.toThrow(
      'Card refresh failed',
    );
    const interrupted = await getAuthorizationJob(job.id);
    expect(interrupted.storageIdentitiesManaged).not.toBe(true);
    expect(interrupted.userIdentityLinked).not.toBe(true);
    const result = await reconcileAuthorizationJob(job.id);
    expect(result.status).toBe(cancelled ? 'cancelled' : 'response_ready');
    expect((await getAuthorizationJob(job.id)).storageIdentitiesManaged).toBe(
      true,
    );
    expect(refreshLinkedIdentityWallet).toHaveBeenCalledTimes(2);
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  },
);

it('preserves cancellation that arrives during a confirmed wallet-card refresh', async () => {
  const job = await begin();
  await approveAuthorization(job.id, {selectedIdentity: user});
  mockConfirm.mockResolvedValue(true);
  require('../../identityManagement/unlinkAfterUpdate').refreshLinkedIdentityWallet.mockImplementationOnce(
    () => cancelAuthorization(job.id),
  );
  expect((await reconcileAuthorizationJob(job.id)).status).toBe('cancelled');
  expect((await getAuthorizationJob(job.id)).status).toBe('cancelled');
  expect(mockSigningKeys).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it('approves gifted U/S and the encrypted grant as one batch without a separate claim', async () => {
  const {job, plan, selection} = await beginApprovalWithStorage(true);
  const result = await approveAuthorization(job.id, selection);
  expect(result.status).toBe('waiting_for_grant_confirmation');
  expect(mockProjectedEncrypt).toHaveBeenCalledWith(
    user,
    expect.arrayContaining([expect.any(AuthorizationCredential)]),
    plan.projectedUser,
    expect.any(Object),
  );
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  const options = mockSubmit.mock.calls[0][1];
  expect(options).toMatchObject({
    updates: [
      {identityID: user.identityID, contentmultimap: {[address(9)]: ['aa']}},
      {identityID: address(7)},
    ],
    donorKeys: ['DONOR-TEST-KEY'],
    sweepFunding: true,
    receiptKey: 'grant',
  });
  expect(mockIndependent).not.toHaveBeenCalled();
  expect(mockPlanCurrent).toHaveBeenCalledTimes(1);
  expect(mockRecoverGift).not.toHaveBeenCalled();
  const saved = await getAuthorizationJob(job.id);
  expect(saved.giftConfirmed).not.toBe(true);
  expect(mockGrant.data.storageManifestHash).toBeDefined();
  expect(saved.expectedGrant).toEqual(mockGrant.toPayload());
});

it('requires the current profile’s Z seed before submitting a grant', async () => {
  const {job, selection} = await beginApprovalWithStorage();
  mockState.authentication.activeAccount.keys = {};

  await expect(approveAuthorization(job.id, selection)).rejects.toThrow('No Z');
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('batches existing U grant and S changes using ordinary wallet credentials', async () => {
  const {job, selection} = await beginApprovalWithStorage();
  await approveAuthorization(job.id, selection);
  expect(mockProjectedEncrypt).not.toHaveBeenCalled();
  expect(mockEncrypt).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][1]).toMatchObject({
    signingIdentities: [user],
    donorKeys: [],
    sweepFunding: false,
  });
});

it('retries a prepared authorization receipt without rebuilding the gift or its encrypted grant', async () => {
  const {job, selection} = await beginApprovalWithStorage(true);
  await approveAuthorization(job.id, selection);
  const saved = await getAuthorizationJob(job.id);
  await updateAuthorizationJob(job.id, {
    transactions: {grant: {...saved.transactions.grant, status: 'prepared'}},
  });

  // The saved ciphertext alone cannot authorize a retry without a Z seed.
  const {activeAccount} = mockState.authentication;
  const keys = activeAccount.keys;
  activeAccount.keys = {};
  await expect(approveAuthorization(job.id, selection)).rejects.toThrow('No Z');
  expect(mockSubmit).toHaveBeenCalledTimes(1);

  activeAccount.keys = keys;
  await approveAuthorization(job.id, {
    selectedIdentity: {identityID: address(8), systemID: user.systemID},
  });
  expect(mockPreparePlan).toHaveBeenCalledTimes(1);
  expect(mockProjectedEncrypt).toHaveBeenCalledTimes(1);
  expect(mockSubmit).toHaveBeenCalledTimes(2);
  expect(mockSubmit.mock.calls[1][1]).toMatchObject({
    donorKeys: ['DONOR-TEST-KEY'],
    sweepFunding: true,
  });
  expect(mockSubmit.mock.calls[1][1].updates).toBeUndefined();
  expect((await getAuthorizationJob(job.id)).selectedIdentity).toEqual(user);
});

it.each(['cancelled', 'expired'])(
  'refuses fresh handoff after %s while retaining the unsigned review',
  async reason => {
    const {job, selection} = await beginApprovalWithStorage(true);
    let clock;
    mockSubmit.mockImplementationOnce(async (id, options, context) => {
      if (reason === 'cancelled')
        await updateAuthorizationJob(
          id,
          {status: 'cancelled', outcome: AppAuthorizationOutcome.REJECTED},
          context,
        );
      else
        clock = jest
          .spyOn(Date, 'now')
          .mockReturnValue(job.expiryTime * 1000 + 1000);
      await options.beforeSend();
    });
    try {
      await expect(approveAuthorization(job.id, selection)).rejects.toThrow();
      expect((await getAuthorizationJob(job.id)).transactions).toBeUndefined();
      expect(mockRecoverGift).not.toHaveBeenCalled();
    } finally {
      clock?.mockRestore();
    }
  },
);

it('recovers confirmed gifts after cancellation without sending an approval response', async () => {
  const {job, selection} = await beginApprovalWithStorage(true);
  await approveAuthorization(job.id, selection);
  await cancelAuthorization(job.id, user);
  mockConfirm.mockResolvedValue(true);
  const result = await reconcileAuthorizationJob(job.id);
  expect(result.status).toBe('cancelled');
  expect(mockRecoverGift).toHaveBeenCalledTimes(1);
  expect((await getAuthorizationJob(job.id)).giftConfirmed).toBe(true);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockDeriveChannel).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it('stops gift recovery after an expired cancelled grant is verified missing', async () => {
  const {job, selection} = await beginApprovalWithStorage(true);
  await approveAuthorization(job.id, selection);
  await cancelAuthorization(job.id, user);
  mockTransactionStatus.mockResolvedValueOnce('expired');
  expect(await reconcileAuthorizationJob(job.id)).toMatchObject({
    status: 'cancelled', giftRecoveryPending: false,
  });
  expect((await getAuthorizationJob(job.id)).transactions.grant.status).toBe('expired');
  expect(mockRecoverGift).not.toHaveBeenCalled();
});

// --- Failed, expired and rebuilt submissions --------------------------------

describe('returning a failed or expired submission to review', () => {
  const statusByTxid = statuses =>
    mockTransactionStatus.mockImplementation(
      async saved => statuses[saved.txid] || 'missing',
    );
  const approveGrant = async () => {
    const job = await begin();
    await approveAuthorization(job.id, {selectedIdentity: user});
    return job;
  };

  it('never waits on a grant that was signed but not handed off', async () => {
    const job = await approveGrant();
    const saved = await getAuthorizationJob(job.id);
    // The wallet stopped between saving the signed bytes and the handoff.
    await updateAuthorizationJob(job.id, {
      status: 'received',
      transactions: {
        grant: {...saved.transactions.grant, status: 'prepared', broadcastAttempted: false},
      },
    });
    mockTransactionStatus.mockClear();

    const result = await reconcileAuthorizationJob(job.id);
    expect(result.status).toBe('received');
    // Its absence from the network is known locally, without asking a node.
    expect(mockTransactionStatus).not.toHaveBeenCalled();
    const reset = await getAuthorizationJob(job.id);
    expect(reset.transactions).toBeUndefined();
    expect(reset.authorizationPlan).toBeUndefined();
    expect(reset.approved).toBeUndefined();
    expect(reset.lastSubmissionError.message).toContain('never sent');

    const review = await loadAuthorizationReview(job.id);
    expect(review).toMatchObject({
      status: 'received',
      selectionsLocked: false,
      canRebuildSubmission: false,
    });
    expect(review.submissionError).toContain('never sent');

    // Approving again recomputes the plan and reviews a new transaction.
    mockReviewedRevisions.set(job.id, review.delegateRevision);
    await approveAuthorization(job.id, {selectedIdentity: user});
    expect(mockSubmit).toHaveBeenCalledTimes(2);
    expect(mockSubmit.mock.calls[1][1].updates).toHaveLength(1);
    expect(mockSubmit.mock.calls[1][1].resendOnly).toBeUndefined();
  });

  it('waits on a grant whose handoff outcome is unknown and offers a rebuild', async () => {
    const job = await approveGrant();
    const saved = await getAuthorizationJob(job.id);
    await updateAuthorizationJob(job.id, {
      status: 'received',
      transactions: {grant: {...saved.transactions.grant, status: 'prepared'}},
    });
    statusByTxid({});

    expect((await reconcileAuthorizationJob(job.id)).status).toBe(
      'waiting_for_grant_confirmation',
    );
    await expect(loadAuthorizationReview(job.id)).resolves.toMatchObject({
      status: 'waiting_for_grant_confirmation',
      selectionsLocked: true,
      canRebuildSubmission: true,
    });
    expect((await getAuthorizationJob(job.id)).transactions.grant.txid).toBe(
      saved.transactions.grant.txid,
    );
  });

  it('returns an expired grant to review automatically and never resends its bytes', async () => {
    const job = await approveGrant();
    const before = await getAuthorizationJob(job.id);
    expect(before.status).toBe('waiting_for_grant_confirmation');
    statusByTxid({[before.transactions.grant.txid]: 'expired'});
    mockSubmit.mockClear();

    expect((await reconcileAuthorizationJob(job.id)).status).toBe('received');
    expect(mockTransactionStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({txid: before.transactions.grant.txid}),
      expect.any(Object),
      {checkExpiry: true},
    );
    const reset = await getAuthorizationJob(job.id);
    expect(reset.transactions).toBeUndefined();
    expect(reset.authorizationPlan).toBeUndefined();
    expect(reset.lastSubmissionError.message).toContain('expired before it confirmed');
    expect(mockSubmit).not.toHaveBeenCalled();
    await expect(loadAuthorizationReview(job.id)).resolves.toMatchObject({
      selectionsLocked: false,
      submissionError: expect.stringContaining('expired'),
    });
  });

  it('marks the request expired instead when its signed deadline has also passed', async () => {
    const job = await approveGrant();
    const before = await getAuthorizationJob(job.id);
    statusByTxid({[before.transactions.grant.txid]: 'expired'});
    const clock = jest
      .spyOn(Date, 'now')
      .mockReturnValue(job.expiryTime * 1000 + 1000);
    try {
      expect((await reconcileAuthorizationJob(job.id)).status).toBe('expired');
    } finally {
      clock.mockRestore();
    }
    expect((await getAuthorizationJob(job.id)).transactions).toBeUndefined();
  });

  it('resends a submitted grant the node no longer knows on an explicit progress check', async () => {
    const job = await approveGrant();
    statusByTxid({});
    mockSubmit.mockClear();
    mockSubmit.mockImplementationOnce(async (_id, options) => {
      // Only the exact saved bytes: no plan, no new fee review.
      expect(options).toMatchObject({receiptKey: 'grant', resendOnly: true});
      expect(options.updates).toBeUndefined();
      expect(options.rebuild).toBeUndefined();
    });

    await expect(checkAuthorizationProgress(job.id)).resolves.toMatchObject({
      status: 'waiting_for_grant_confirmation',
    });
    expect(mockSubmit).toHaveBeenCalledTimes(1);

    // Background reconciliation alone never hands anything to the network.
    mockSubmit.mockClear();
    await reconcileAuthorizationJob(job.id);
    expect(mockSubmit).not.toHaveBeenCalled();

    // After the signed deadline the saved transaction is only reconciled.
    const clock = jest
      .spyOn(Date, 'now')
      .mockReturnValue(job.expiryTime * 1000 + 1000);
    try {
      await checkAuthorizationProgress(job.id);
    } finally {
      clock.mockRestore();
    }
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  describe('after a rebuild', () => {
    const earlierTxid = 'ab'.repeat(32);
    const rebuiltTxid = 'cd'.repeat(32);
    // Model the durable writer: the replaced transaction is kept as superseded
    // in the same write that records the rebuilt one.
    const rebuild = async job => {
      statusByTxid({});
      mockSubmit.mockClear();
      mockSubmit.mockImplementationOnce(async (id, options, context) => {
        expect(options).toMatchObject({receiptKey: 'grant', rebuild: true});
        // The frozen plan is rebuilt, so both spend the same identity output.
        expect(options.updates).toHaveLength(1);
        await options.beforeSend();
        await updateAuthorizationJob(
          id,
          current => ({
            ...current,
            supersededTransactions: [
              {receiptKey: 'grant', receipt: current.transactions.grant},
            ],
            transactions: {
              ...current.transactions,
              grant: {...receipt(), txid: rebuiltTxid, rawTx: 'ccdd'},
            },
            status: 'waiting_for_grant_confirmation',
          }),
          context,
        );
      });
      const result = await rebuildAuthorizationSubmission(job.id);
      expect(mockSubmit).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('waiting_for_grant_confirmation');
      const saved = await getAuthorizationJob(job.id);
      expect(saved.transactions.grant.txid).toBe(rebuiltTxid);
      expect(saved.supersededTransactions.map(entry => entry.receipt.txid)).toEqual([
        earlierTxid,
      ]);
      return saved;
    };

    it('completes when the rebuilt transaction confirms and forgets the expired predecessor', async () => {
      const job = await approveGrant();
      await rebuild(job);

      statusByTxid({[rebuiltTxid]: 'confirmed', [earlierTxid]: 'expired'});
      expect((await reconcileAuthorizationJob(job.id)).status).toBe('response_ready');
      const saved = await getAuthorizationJob(job.id);
      expect(saved.transactions.grant.txid).toBe(rebuiltTxid);
      expect(saved.supersededTransactions).toBeUndefined();
      expect(saved.grantConfirmed).toBe(true);
    });

    it('completes when the earlier transaction confirms instead, after the same content checks', async () => {
      const job = await approveGrant();
      await rebuild(job);
      mockLoadCredentials.mockClear();

      statusByTxid({[earlierTxid]: 'confirmed'});
      expect((await reconcileAuthorizationJob(job.id)).status).toBe('response_ready');
      const saved = await getAuthorizationJob(job.id);
      // The winner becomes the job's receipt; its conflicting sibling is dropped.
      expect(saved.transactions.grant).toMatchObject({
        txid: earlierTxid,
        status: 'submitted',
        broadcastAttempted: true,
      });
      expect(saved.supersededTransactions).toBeUndefined();
      expect(saved.grantConfirmed).toBe(true);
      // The confirmed grant was verified against the approved arrangement.
      expect(mockLoadCredentials).toHaveBeenCalled();

      mockConfirm.mockResolvedValue(true);
      mockTransactionStatus.mockImplementation(async () => 'confirmed');
      await prepareAuthorizationResponse(job.id);
      expect((await getAuthorizationJob(job.id)).responseHex).toBeTruthy();
    });

    it('does not report success for an earlier transaction whose grant differs from the approval', async () => {
      const job = await approveGrant();
      await rebuild(job);
      statusByTxid({[earlierTxid]: 'confirmed'});
      mockView = {...mockView, records: [], grants: []};

      await expect(reconcileAuthorizationJob(job.id)).rejects.toThrow(
        'absent from the effective credential view',
      );
      const saved = await getAuthorizationJob(job.id);
      expect(saved.status).not.toBe('response_ready');
      expect(saved.grantConfirmed).not.toBe(true);
    });

    it('returns to review once every transaction has expired', async () => {
      const job = await approveGrant();
      await rebuild(job);

      statusByTxid({[earlierTxid]: 'expired', [rebuiltTxid]: 'expired'});
      expect((await reconcileAuthorizationJob(job.id)).status).toBe('received');
      const saved = await getAuthorizationJob(job.id);
      expect(saved.transactions).toBeUndefined();
      expect(saved.supersededTransactions).toBeUndefined();
      expect(saved.authorizationPlan).toBeUndefined();
    });

    it('keeps the frozen plan while an earlier transaction could still confirm', async () => {
      const job = await approveGrant();
      await rebuild(job);

      // Only the rebuilt transaction has expired so far.
      statusByTxid({[rebuiltTxid]: 'expired'});
      await reconcileAuthorizationJob(job.id);
      const saved = await getAuthorizationJob(job.id);
      expect(saved.transactions.grant).toBeUndefined();
      expect(saved.supersededTransactions).toHaveLength(1);
      expect(saved.authorizationPlan).toBeDefined();
      await expect(loadAuthorizationReview(job.id)).resolves.toMatchObject({
        selectionsLocked: true,
      });

      statusByTxid({[earlierTxid]: 'confirmed'});
      expect((await reconcileAuthorizationJob(job.id)).status).toBe('response_ready');
    });

    it('is refused after the signed deadline and for a stopped request', async () => {
      const job = await approveGrant();
      statusByTxid({});
      mockSubmit.mockClear();
      const clock = jest
        .spyOn(Date, 'now')
        .mockReturnValue(job.expiryTime * 1000 + 1000);
      try {
        await rebuildAuthorizationSubmission(job.id).catch(() => {});
      } finally {
        clock.mockRestore();
      }
      expect(mockSubmit).not.toHaveBeenCalled();

      await cancelAuthorization(job.id);
      await expect(rebuildAuthorizationSubmission(job.id)).rejects.toThrow('cancelled');
      expect(mockSubmit).not.toHaveBeenCalled();
    });
  });
});

describe('local-only cancellation', () => {
  const offline = () => {
    mockLoadIdentity.mockRejectedValue(new Error('Offline'));
    mockVerify.mockRejectedValue(new Error('Offline'));
    mockTransactionStatus.mockRejectedValue(new Error('Offline'));
    mockConfirm.mockRejectedValue(new Error('Offline'));
    mockIndependent.mockRejectedValue(new Error('Offline'));
  };
  const expectNothingSent = () => {
    expect(mockTransactionStatus).not.toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockLoadIdentity).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockIndependent).not.toHaveBeenCalled();
    expect(mockSigningKeys).not.toHaveBeenCalled();
    expect(mockEncryptReply).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
  };

  it.each([
    ['received', {}],
    ['gift_review', {hasGift: true}],
    ['ready_for_authorization', {}],
    ['expired', {}],
    [
      'waiting_for_storage_confirmation',
      {approved: true, transactions: {[`storage-${address(8)}`]: receipt()}},
    ],
    [
      'waiting_for_grant_confirmation',
      {approved: true, selectedIdentity: user, transactions: {grant: receipt()}},
    ],
    [
      'response_ready',
      {
        approved: true,
        selectedIdentity: user,
        grantConfirmed: true,
        transactions: {grant: receipt()},
      },
    ],
  ])('cancels a %s job at once, offline, without signing or sending anything', async (status, fields) => {
    const job = await begin();
    await updateAuthorizationJob(job.id, {...fields, status});
    jest.clearAllMocks();
    offline();

    const result = await cancelAuthorization(job.id, user);
    expect(result.status).toBe('cancelled');
    const saved = await getAuthorizationJob(job.id);
    expect(saved.status).toBe('cancelled');
    expect(saved.outcome).toBeUndefined();
    expect(saved.responseHex).toBeUndefined();
    // A transaction already handed to the network stays for reconciliation.
    expect(saved.transactions).toEqual(fields.transactions);
    expectNothingSent();

    // Cancelling again changes nothing and still needs no network.
    await expect(cancelAuthorization(job.id)).resolves.toMatchObject({status: 'cancelled'});
    expectNothingSent();
    await expect(
      approveAuthorization(job.id, {selectedIdentity: user}),
    ).rejects.toThrow('cancelled');
  });

  it('leaves a completed request complete', async () => {
    const job = await begin();
    await updateAuthorizationJob(job.id, {status: 'complete', responseHex: 'aabb'});
    await cancelAuthorization(job.id);
    expect((await getAuthorizationJob(job.id)).status).toBe('complete');
  });

  it('releases a cancelled job from notifications and from other apps’ storage reservations', async () => {
    const {authorizationNotifications} = require('../../appAuthorization/notifications');
    const {pendingStorageForOtherApps} = require('../../appAuthorization/storageExclusivity');
    const storage = {storageID: address(7), revocationID: user.identityID, recoveryID: user.identityID};
    const job = await begin();
    // Signed and reserved, but the wallet stopped before any handoff.
    await updateAuthorizationJob(job.id, {
      approved: true,
      selectedIdentity: user,
      storageBindings: [storage],
      transactions: {
        grant: {...receipt(), status: 'prepared', broadcastAttempted: false},
      },
    });
    const otherApp = {appId: address(9), appSystemId: job.systemId};
    const jobs = () => mockData.authorizationJobs.jobs;
    const network = (await getAuthorizationJob(job.id)).network;
    expect(pendingStorageForOtherApps(jobs(), otherApp, network).size).toBe(1);
    expect(authorizationNotifications(
      {[job.id]: require('../../appAuthorization/jobs').summarizeAuthorizationJob(jobs()[job.id])},
      'alice',
    )).toHaveLength(1);

    await cancelAuthorization(job.id);
    const saved = await getAuthorizationJob(job.id);
    expect(saved.transactions).toEqual({});
    expect(pendingStorageForOtherApps(jobs(), otherApp, network).size).toBe(0);
    expect(authorizationNotifications(
      {[job.id]: require('../../appAuthorization/jobs').summarizeAuthorizationJob(saved)},
      'alice',
    )).toHaveLength(0);
  });

  it('still records what a later-confirming grant gave the wallet, and sends no response', async () => {
    const storage = {
      storageID: address(7),
      revocationID: user.identityID,
      recoveryID: user.identityID,
    };
    const job = await begin();
    const earlier = {...receipt(), txid: 'ee'.repeat(32), status: 'prepared'};
    await updateAuthorizationJob(job.id, {
      approved: true,
      selectedIdentity: user,
      grantID: 'ab'.repeat(32),
      approvedDelegate: mockDelegate,
      approvedDelegator: mockDelegator,
      storageBindings: [storage],
      authorizationPlan: {giftIdentityIDs: [], foreignStorageUpdates: [], updates: []},
      status: 'waiting_for_grant_confirmation',
      transactions: {grant: receipt()},
      // A rebuild left an earlier transaction that can also still confirm.
      supersededTransactions: [{receiptKey: 'grant', receipt: earlier}],
    });
    await cancelAuthorization(job.id);
    jest.clearAllMocks();

    // The earlier transaction is the one that confirms after cancellation.
    mockTransactionStatus.mockImplementation(async saved =>
      saved.txid === earlier.txid ? 'confirmed' : 'missing',
    );
    mockRecordStorage.mockImplementation(async current => ({
      ...current,
      storageIdentitiesManaged: true,
    }));
    const result = await reconcileAuthorizationJob(job.id);
    expect(result.status).toBe('cancelled');
    const saved = await getAuthorizationJob(job.id);
    expect(saved.status).toBe('cancelled');
    expect(saved.transactions.grant.txid).toBe(earlier.txid);
    expect(saved.supersededTransactions).toBeUndefined();
    // The storage it now shares is recorded so Connected apps can remove it.
    expect(mockRecordStorage).toHaveBeenCalledTimes(1);
    expect(saved.storageIdentitiesManaged).toBe(true);

    await expect(prepareAuthorizationResponse(job.id)).rejects.toThrow('cancelled in this wallet');
    await expect(deliverAuthorizationResponse(job.id)).rejects.toThrow('cancelled in this wallet');
    expect(saved.responseHex).toBeUndefined();
    expect(mockSigningKeys).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  describe('for access removals', () => {
    const targets = {
      appID: address(1), delegateID: address(2), grantIDs: ['aa'.repeat(32)], users: [user],
    };

    it('forgets a removal that has no transaction, on cancel or on reconciliation', async () => {
      let job = await createAuthorizationMaintenanceJob(user, targets);
      await cancelAuthorization(job.id, null);
      await expect(getAuthorizationJob(job.id)).rejects.toThrow('not found');

      // A removal signed but never handed off is equally empty.
      job = await createAuthorizationMaintenanceJob(user, targets);
      await updateAuthorizationJob(job.id, {
        status: 'waiting_for_removal_confirmation',
        transactions: {
          'remove-grants': {...receipt(), status: 'prepared', broadcastAttempted: false},
        },
      });
      mockTransactionStatus.mockClear();
      await expect(reconcileAuthorizationJob(job.id)).resolves.toMatchObject({discarded: true});
      await expect(getAuthorizationJob(job.id)).rejects.toThrow('not found');
      expect(mockTransactionStatus).not.toHaveBeenCalled();
    });

    it('stops tracking a submitted removal locally but still follows it to expiry', async () => {
      const job = await createAuthorizationMaintenanceJob(user, targets);
      await updateAuthorizationJob(job.id, {
        status: 'waiting_for_removal_confirmation',
        transactions: {'remove-grants': receipt()},
      });
      jest.clearAllMocks();

      await expect(cancelAuthorization(job.id, null)).resolves.toMatchObject({
        status: 'cancelled',
        kind: 'removal',
      });
      expect(mockTransactionStatus).not.toHaveBeenCalled();
      expect(mockSubmit).not.toHaveBeenCalled();
      expect((await getAuthorizationJob(job.id)).transactions['remove-grants']).toBeDefined();

      // Once it can no longer confirm, nothing of the removal is kept.
      mockTransactionStatus.mockResolvedValue('expired');
      await reconcileAuthorizationJob(job.id);
      await expect(getAuthorizationJob(job.id)).rejects.toThrow('not found');
    });

    it('discards the job when revoking fails before any handoff', async () => {
      mockLoadCredentials.mockResolvedValue({
        grants: [{
          record: {
            data: {grantID: '11'.repeat(32)},
            getDelegateSystemID: () => user.systemID,
            getDelegatorSystemID: () => user.systemID,
          },
          identities: {appID: address(1), delegateID: address(2)},
          source: {outerKey: address(9), storedValue: Buffer.from('11'.repeat(32), 'hex')},
        }],
        storageBindings: [],
      });
      mockSubmit.mockRejectedValueOnce(
        Object.assign(new Error('Authorization update cancelled before signing.'), {
          code: 'AUTHORIZATION_FEES_DECLINED',
        }),
      );
      await expect(
        revokeAuthorization(user, address(1), address(2)),
      ).rejects.toMatchObject({code: 'AUTHORIZATION_FEES_DECLINED'});
      expect(
        Object.values(mockData.authorizationJobs.jobs).filter(job => job.kind === 'removal'),
      ).toEqual([]);
    });
  });
});
