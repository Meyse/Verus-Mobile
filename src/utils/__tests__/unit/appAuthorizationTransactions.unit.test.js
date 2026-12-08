let mockJob;
const mockState = {authentication: {activeAccount: {accountHash: 'alice'}}};
const mockScope = {sessionScope: {accountHash: 'alice'}};
const mockCreateUpdate = jest.fn();
const mockCreateBatch = jest.fn();
const mockGiftFunding = jest.fn();
const mockSpendable = jest.fn();
const mockSign = jest.fn();
const mockOpenKeys = jest.fn();
const mockRequestPrivateKey = jest.fn();
const mockWalletKeys = jest.fn();
const mockConfirmFees = jest.fn();
const mockVerifiedFees = jest.fn();
const mockIdentity = {clearContentMultiMap: jest.fn()};
const mockStorageBeforeBroadcast = jest.fn();
const mockDiscardRemoval = jest.fn();

jest.mock('../../../store', () => ({getState: () => mockState}));
jest.mock('../../appAuthorization/jobs', () => ({
  captureAuthorizationContext: options => options || mockScope,
  assertAuthorizationContext: jest.fn(),
  getAuthorizationJob: async () => mockJob,
  discardIdleRemovalJob: (...args) => mockDiscardRemoval(...args),
  updateAuthorizationJob: async (_id, update) => {
    mockJob =
      typeof update === 'function' ? update(mockJob) : {...mockJob, ...update};
    return mockJob;
  },
}));
jest.mock('../../api/channels/verusid/requests/getIdentity', () => ({
  getIdentity: async () => ({result: {blockheight: 10}}),
}));
jest.mock('../../api/channels/verusid/requests/updateIdentity', () => ({
  getUpdatableIdentity: async () => ({tx: 'old-id-tx', identity: mockIdentity}),
  createUpdateIdentityTxWithUtxos: (...args) => mockCreateUpdate(...args),
}));
jest.mock('../../api/channels/vrpc/requests/getAddressUtxos', () => ({
  getSpendableUtxos: (...args) => mockSpendable(...args),
}));
jest.mock('../../api/channels/vrpc/callCreators', () => ({
  getTransaction: jest.fn(),
  getBlock: jest.fn(),
}));
jest.mock('../../identityManagement/identityDefinition', () => ({
  buildModifiedIdentity: () => mockIdentity,
}));
jest.mock('../../identityUpdate/verifiedSubmission', () => ({
  captureIdentityUpdateContext: options => options,
  getIdentityUpdateLockContext: jest.fn(),
  submitReviewedIdentityUpdate: (...args) => mockSign(...args),
}));
jest.mock('../../spendableKey/durableBroadcast', () => ({
  broadcastPendingTransactions: jest.fn(),
  createPendingBroadcast: options => options,
}));
jest.mock('../../CoinData/CoinDirectory', () => ({
  CoinDirectory: {
    getBasicCoinObj: () => ({
      id: 'VRSC',
      system_id: 'chain',
      vrpc_endpoints: ['rpc'],
      bitgojs_network_key: 'verus',
    }),
  },
}));
jest.mock('../../vrpc/vrpcInterface', () => ({
  initEndpoint: jest.fn(),
  getVerusIdInterface: () => ({
    createUpdateIdentitiesTransaction: (...args) => mockCreateBatch(...args),
  }),
}));
jest.mock('../../auth/authBox', () => ({
  requestPrivKey: (...args) => mockRequestPrivateKey(...args),
}));
jest.mock('../../spendableKey/reviewFees', () => ({
  confirmVerifiedClaimFees: (...args) => mockConfirmFees(...args),
  verifiedClaimFees: (...args) => mockVerifiedFees(...args),
}));
jest.mock('../../appAuthorization/controls', () => ({
  walletAuthorizationKeys: (...args) => mockWalletKeys(...args),
  withIndependentIdentitySigningKeys: (...args) => mockOpenKeys(...args),
}));
jest.mock('../../appAuthorization/funding', () => ({
  authorizationFee: () => 10000,
  prepareAuthorizationGiftFunding: (...args) => mockGiftFunding(...args),
}));
jest.mock('../../appAuthorization/plan', () => ({
  assertStorageEmptyBeforeBroadcast: (...args) => mockStorageBeforeBroadcast(...args),
}));

const {address, ECPair, TransactionBuilder, networks} = require('@bitgo/utxo-lib');
const {normalizeIdentityKeyID} = require('verusid-ts-client');
const {
  confirmAuthorizationFees,
  submitAuthorizationIdentityUpdate,
} = require('../../appAuthorization/transactions');
const userKey = ECPair.fromPrivateKeyBuffer(
  Buffer.alloc(32, 1),
  networks.verus,
);
const storageKey = ECPair.fromPrivateKeyBuffer(
  Buffer.alloc(32, 2),
  networks.verus,
);
const authorityKey = ECPair.fromPrivateKeyBuffer(
  Buffer.alloc(32, 3),
  networks.verus,
);
const storageKeyID = normalizeIdentityKeyID(storageKey.getPublicKeyBuffer());
const tx = new TransactionBuilder(networks.verus);
tx.setVersion(4);
tx.setVersionGroupId(0x892f2085);
tx.setExpiryHeight(100);
tx.addInput(Buffer.alloc(32, 9), 0);
tx.addOutput(userKey.getAddress(), 10000);
const rawTx = tx.buildIncomplete().toHex();
const txid = tx.buildIncomplete().getId();
const user = {identityID: 'user', systemID: 'chain'};

// Keep real monetary scripts in the constructed result so this test exercises
// the same payer check used between the SDK builder and the fee review.
const fundingInput = (key, txid = 'funds') => ({
  txid,
  outputIndex: 0,
  address: key.getAddress(),
  script: address.toOutputScript(key.getAddress(), networks.verus).toString('hex'),
  satoshis: 20000,
});
const walletInput = fundingInput(userKey);
const donorInput = fundingInput(authorityKey, 'donor-funding');

beforeEach(() => {
  jest.clearAllMocks();
  mockJob = {
    id: 'job',
    selectedIdentity: user,
    expiryTime: Math.floor(Date.now() / 1000) + 60,
  };
  mockWalletKeys.mockReturnValue([
    {
      keyID: storageKeyID,
      coin: {id: 'VRSC', bitgojs_network_key: 'verus'},
      channel: 'vrpc',
    },
  ]);
  mockRequestPrivateKey.mockResolvedValue(storageKey.toWIF());
  mockOpenKeys.mockImplementation(async (identity, _context, callback) =>
    callback(identity.identityID === 'authority' ? authorityKey : userKey),
  );
  mockSpendable.mockResolvedValue([walletInput]);
  mockCreateUpdate.mockImplementation(async ({utxos, changeAaddr}) => ({
    hex: rawTx,
    utxos,
    fundingApproval: {
      identity: {txid: 'user-id', outputIndex: 0},
      changeAddress: changeAaddr,
      nativeFee: '10000',
    },
  }));
  mockCreateBatch.mockImplementation(async (_updates, changeAddress, inputs) => ({
    hex: rawTx,
    utxos: [
      {txid: 'user-id', outputIndex: 0},
      {txid: 'storage-id', outputIndex: 0},
      ...inputs,
    ],
    fundingApproval: {
      nativeFee: '10000',
      changeAddress,
      identities: [
        {identityAddress: 'user', txid: 'user-id', outputIndex: 0},
        {identityAddress: 'storage', txid: 'storage-id', outputIndex: 0},
      ],
    },
  }));
  mockConfirmFees.mockResolvedValue(true);
  mockGiftFunding.mockReturnValue({
    changeAddress: 'storage',
    nativeFee: '10000',
    allocatedAtomic: '10000',
    currencyTransferOutputs: [{address: 'user-reserve'}, {address: 'storage-funds'}],
    allocation: {
      currency: 'chain',
      reserve: {identityID: 'user', atomic: '2500', coins: '0.000025'},
      storage: [{identityID: 'storage', atomic: '7500', coins: '0.000075'}],
    },
  });
  mockVerifiedFees.mockReturnValue([
    {currency: 'chain', atomic: '10000', coins: '0.0001'},
  ]);
  require('../../appAuthorization/jobs')
    .assertAuthorizationContext.mockReset()
    .mockImplementation(context => context.assertActive?.());
  // The saved test transaction expires at height 100.
  require('../../identityUpdate/verifiedSubmission')
    .getIdentityUpdateLockContext.mockResolvedValue({nextBlockHeight: 50});
  mockSign.mockImplementation(async options => {
    await options.getKeys();
    await options.persistSignedTransaction({
      rawTx,
      txid,
      systemId: 'chain',
      inputs: options.built.utxos,
      fundingApproval: options.built.fundingApproval,
    });
    await options.beforeSend();
    await options.beforeBroadcast?.();
    options.assertCanBroadcast();
    return {txid};
  });
});

test('funds access removal from current wallet and selected identity addresses with distinct authority keys', async () => {
  const beforeSend = jest.fn(async () => {
    expect(mockJob.transactions.storage.broadcastAttempted).toBe(true);
  });
  const receipt = await submitAuthorizationIdentityUpdate('job', {
    identityID: 'storage',
    systemID: 'chain',
    receiptKey: 'storage',
    signingIdentity: user,
    signingIdentities: [{identityID: 'authority', systemID: 'chain'}],
    signingKeyIDs: [storageKeyID],
    beforeSend,
  });
  expect(mockSpendable).toHaveBeenCalledWith(
    'chain',
    'chain',
    expect.arrayContaining([
      'user',
      'storage',
      userKey.getAddress(),
      storageKey.getAddress(),
      authorityKey.getAddress(),
    ]),
  );
  expect(mockCreateUpdate).toHaveBeenCalledWith(
    expect.objectContaining({utxos: [walletInput], changeAaddr: userKey.getAddress()}),
  );
  expect(mockRequestPrivateKey).toHaveBeenCalledWith('VRSC', 'vrpc', mockScope);
  expect(mockConfirmFees).toHaveBeenCalled();
  expect(receipt).toMatchObject({
    txid,
    rawTx,
    status: 'submitted',
    broadcastAttempted: true,
  });
  expect(beforeSend).toHaveBeenCalledTimes(1);
});

test('persists the complete approval with its signed receipt after fee consent and before handoff', async () => {
  const plan = {updates: [{identityID: user.identityID}]};
  mockConfirmFees.mockImplementationOnce(async () => {
    expect(mockJob.authorizationPlan).toBeUndefined();
    expect(mockJob.transactions).toBeUndefined();
    return true;
  });
  const beforeSend = jest.fn(async () => {
    expect(mockJob).toMatchObject({
      approved: true,
      authorizationPlan: plan,
      transactions: {
        grant: {txid, status: 'prepared', broadcastAttempted: true},
      },
    });
  });

  await submitAuthorizationIdentityUpdate('job', {
    ...user,
    receiptKey: 'grant',
    jobChanges: {approved: true, authorizationPlan: plan},
    beforeSend,
  });

  expect(beforeSend).toHaveBeenCalledTimes(1);
  expect(mockJob.status).toBe('waiting_for_grant_confirmation');
  expect(mockJob.grantTransaction).toBeUndefined();
  expect(mockJob.transactions.grant.status).toBe('submitted');
});

test('rejects a mismatched storage private key before preparing or signing', async () => {
  mockRequestPrivateKey.mockResolvedValue(authorityKey.toWIF());
  await expect(
    submitAuthorizationIdentityUpdate('job', {
      identityID: 'storage',
      systemID: 'chain',
      receiptKey: 'storage',
      signingIdentity: user,
      signingKeyIDs: [storageKeyID],
    }),
  ).rejects.toThrow('does not match');
  expect(mockCreateUpdate).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

test('does not sign or persist a transaction when verified fees are declined', async () => {
  mockConfirmFees.mockResolvedValue(false);
  await expect(
    submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant'}),
  ).rejects.toThrow('cancelled before signing');
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockJob.transactions).toBeUndefined();
});

test('shows only verified fees before signing through the screen callback', async () => {
  const confirmFees = jest.fn(async summary => {
    expect(mockSign).not.toHaveBeenCalled();
    expect(mockJob.transactions).toBeUndefined();
    expect(summary).toEqual({
      type: 'removal',
      identityID: 'user',
      systemID: 'chain',
      transactionCount: 1,
      fees: [
        {currency: 'chain', atomic: '10000', coins: '0.0001', ticker: 'VRSC'},
      ],
    });
    return true;
  });

  await submitAuthorizationIdentityUpdate(
    'job',
    {...user, receiptKey: 'grant'},
    {...mockScope, confirmFees},
  );
  expect(confirmFees).toHaveBeenCalledTimes(1);
  expect(mockVerifiedFees).toHaveBeenCalledTimes(1);
  expect(mockConfirmFees).not.toHaveBeenCalled();
  expect(mockSign).toHaveBeenCalledTimes(1);
});

test('gift splits funds between user and storage in one reviewed batch', async () => {
  const fundingUtxos = [donorInput];
  const sign = mockSign.getMockImplementation();
  mockSign.mockImplementationOnce(async options => {
    const signingKeys = await options.getKeys();
    expect(signingKeys[0]).toContain(userKey.toWIF());
    expect(signingKeys[2]).toEqual([authorityKey.toWIF()]);
    return sign(options);
  });
  const confirmFees = jest.fn(async summary => {
    expect(summary).toMatchObject({
      type: 'authorization',
      transactionCount: 1,
      paidFromGift: true,
      giftAllocation: mockGiftFunding().allocation,
    });
    expect(mockSign).not.toHaveBeenCalled();
    return true;
  });
  await submitAuthorizationIdentityUpdate(
    'job',
    {
      ...user,
      receiptKey: 'grant',
      updates: [{identityID: 'user'}, {identityID: 'storage'}],
      signingIdentities: [user],
      donorKeys: [authorityKey.toWIF()],
      fundingUtxos,
      giftFunding: {userIdentityID: 'user', storageIdentities: []},
      sweepFunding: true,
    },
    {...mockScope, confirmFees},
  );
  expect(mockCreateBatch).toHaveBeenCalledWith(
    [
      {
        identity: mockIdentity,
        rawIdentityTransaction: 'old-id-tx',
        identityTransactionHeight: 10,
      },
      {
        identity: mockIdentity,
        rawIdentityTransaction: 'old-id-tx',
        identityTransactionHeight: 10,
      },
    ],
    'storage',
    fundingUtxos,
    expect.objectContaining({
      useAllFundingInputs: true,
      nativeFee: '10000',
      currencyTransferOutputs: mockGiftFunding().currencyTransferOutputs,
    }),
  );
  expect(mockCreateUpdate).not.toHaveBeenCalled();
  expect(mockSpendable).not.toHaveBeenCalled();
  expect(mockOpenKeys).toHaveBeenCalledTimes(1);
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(mockJob.transactions.grant).toMatchObject({
    rawTx,
    txid,
    status: 'submitted',
    broadcastAttempted: true,
  });
});

test('combined storage and approval removal presents one removal fee review', async () => {
  const confirmFees = jest.fn(async summary => {
    expect(summary).toMatchObject({
      type: 'removal',
      transactionCount: 1,
    });
    expect(summary.paidFromGift).not.toBe(true);
    return true;
  });
  await submitAuthorizationIdentityUpdate(
    'job',
    {
      ...user,
      updates: [{identityID: 'storage'}, {identityID: 'user'}],
      signingIdentities: [user],
      signingKeyIDs: [normalizeIdentityKeyID(storageKey.getPublicKeyBuffer())],
      feeType: 'removal',
      receiptKey: 'storage-management',
    },
    {...mockScope, confirmFees},
  );
  expect(confirmFees).toHaveBeenCalledTimes(1);
  expect(mockCreateBatch).toHaveBeenCalledTimes(1);
  expect(mockSign).toHaveBeenCalledTimes(1);
  expect(mockJob.transactions['storage-management']).toMatchObject({
    rawTx,
    txid,
    status: 'submitted',
  });
});

test('retries evicted storage transactions with their original signed bytes and funding approval', async () => {
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {
    broadcastPendingTransactions,
  } = require('../../spendableKey/durableBroadcast');
  const saved = {
    rawTx,
    txid,
    systemId: 'chain',
    status: 'submitted',
    fundingApproval: {nativeFee: '10000'},
  };
  mockJob.transactions = {'storage-chain': saved};
  getTransaction.mockResolvedValue({error: {code: -5}});
  const beforeSend = jest.fn();
  await submitAuthorizationIdentityUpdate('job', {
    ...user,
    receiptKey: 'storage-chain',
    beforeSend,
  });
  expect(broadcastPendingTransactions).toHaveBeenCalledWith(
    expect.objectContaining({
      pendingBroadcast: expect.objectContaining({
        transactions: [{...saved, status: 'prepared'}],
      }),
      beforeSend: expect.any(Function),
      resumeSavedTransactions: true,
    }),
  );
  expect(mockOpenKeys).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

test('authorization retry reuses its saved bytes and never reconstructs or reopens donor keys', async () => {
  mockJob.transactions = {
    grant: {
      rawTx,
      txid,
      systemId: 'chain',
      status: 'prepared',
      broadcastAttempted: true,
      fundingApproval: {identities: [], changeAddress: 'storage'},
      inputs: [donorInput],
    },
  };
  require('../../api/channels/vrpc/callCreators').getTransaction.mockResolvedValue(
    {result: {confirmations: 0}},
  );
  const {
    broadcastPendingTransactions,
  } = require('../../spendableKey/durableBroadcast');
  broadcastPendingTransactions.mockImplementationOnce(async options => {
    expect(options.pendingBroadcast.transactions[0].rawTx).toBe(rawTx);
    await options.beforeSend();
  });
  const beforeSend = jest.fn();
  await submitAuthorizationIdentityUpdate('job', {
    ...user,
    receiptKey: 'grant',
    sweepFunding: true,
    donorKeys: [authorityKey.toWIF()],
    beforeSend,
  });
  expect(beforeSend).toHaveBeenCalledTimes(1);
  expect(mockCreateBatch).not.toHaveBeenCalled();
  expect(mockCreateUpdate).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockOpenKeys).not.toHaveBeenCalled();
});

test('declining the screen fee review leaves the unsigned job resumable', async () => {
  await expect(
    submitAuthorizationIdentityUpdate(
      'job',
      {...user, receiptKey: 'grant'},
      {...mockScope, confirmFees: async () => false},
    ),
  ).rejects.toMatchObject({code: 'AUTHORIZATION_FEES_DECLINED'});
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockJob.transactions).toBeUndefined();
});

test('unverified fees never reach the screen or the signer', async () => {
  const confirmFees = jest.fn();
  mockVerifiedFees.mockImplementationOnce(() => {
    throw new Error('The claim fee has not been verified.');
  });
  await expect(
    submitAuthorizationIdentityUpdate(
      'job',
      {...user, receiptKey: 'grant'},
      {...mockScope, confirmFees},
    ),
  ).rejects.toThrow('not been verified');
  expect(confirmFees).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

test('leaving the screen during fee review prevents signing', async () => {
  let active = true;
  const assertActive = () => {
    if (!active) throw new Error('Authorization screen closed');
  };
  await expect(
    submitAuthorizationIdentityUpdate(
      'job',
      {...user, receiptKey: 'grant'},
      {
        ...mockScope,
        assertActive,
        confirmFees: async () => {
          active = false;
          return true;
        },
      },
    ),
  ).rejects.toThrow('Authorization screen closed');
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockJob.transactions).toBeUndefined();
});

test('retry acknowledgement preserves the original admitted handoff time', async () => {
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {
    broadcastPendingTransactions,
  } = require('../../spendableKey/durableBroadcast');
  const admittedAt = 100;
  mockJob.transactions = {
    grant: {
      rawTx,
      txid,
      systemId: 'chain',
      broadcastAttempted: true,
      admittedAt,
      status: 'prepared',
      broadcastAttempted: true,
    },
  };
  getTransaction.mockResolvedValue({result: {confirmations: 0}});
  broadcastPendingTransactions.mockImplementationOnce(async options => {
    await options.persistPendingBroadcast({
      transactions: [
        {
          ...mockJob.transactions.grant,
          status: 'submitted',
          submittedAt: Date.now(),
        },
      ],
    });
  });
  const receipt = await submitAuthorizationIdentityUpdate('job', {
    ...user,
    receiptKey: 'grant',
  });
  expect(receipt.admittedAt).toBe(admittedAt);
  expect(receipt.submittedAt).toBeGreaterThan(admittedAt);
  expect(mockOpenKeys).not.toHaveBeenCalled();
  expect(mockCreateUpdate).not.toHaveBeenCalled();
});

test.each([1.5, '1', undefined])(
  'does not accept non-integer confirmation evidence: %s',
  async confirmations => {
    const {
      getTransaction,
      getBlock,
    } = require('../../api/channels/vrpc/callCreators');
    const {
      confirmAuthorizationTransaction,
    } = require('../../appAuthorization/transactions');
    getTransaction.mockResolvedValue({
      result: {confirmations, txid, hex: rawTx, blockhash: 'block'},
    });
    expect(
      await confirmAuthorizationTransaction({rawTx, txid, systemId: 'chain'}),
    ).toBe(false);
    expect(getBlock).not.toHaveBeenCalled();
  },
);

test('the fallback fee prompt includes both gift destinations and amounts', async () => {
  await confirmAuthorizationFees([], {
    paidFromGift: true,
    giftAllocation: mockGiftFunding().allocation,
  }, mockScope);

  expect(mockConfirmFees).toHaveBeenCalledWith(
    {transactions: []},
    expect.any(Function),
    expect.objectContaining({
      description: expect.stringContaining('0.000025 VRSC reserved at user'),
    }),
  );
  expect(mockConfirmFees.mock.calls[0][2].description)
    .toContain('0.000075 VRSC to storage');
});

test.each([
  {allocatedAtomic: '9999'},
  {allocatedAtomic: '10001'},
  {nativeFee: '10001'},
])('rejects a changed verified gift balance or fee before consent: %j', async changed => {
  mockGiftFunding.mockReturnValue({...mockGiftFunding(), ...changed});
  const confirmFees = jest.fn(async () => true);

  await expect(submitAuthorizationIdentityUpdate(
    'job',
    {
      ...user,
      updates: [{identityID: 'user'}, {identityID: 'storage'}],
      signingIdentities: [],
      donorKeys: [authorityKey.toWIF()],
      fundingUtxos: [donorInput],
      giftFunding: {userIdentityID: 'user', storageIdentities: []},
      sweepFunding: true,
      receiptKey: 'grant',
    },
    {...mockScope, confirmFees},
  )).rejects.toThrow('verified gift balance changed');

  expect(confirmFees).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockJob.transactions).toBeUndefined();
});

test('access-removal change returns to the transparent address paying the fee', async () => {
  // A second eligible address can have money too. Its funds stay untouched.
  mockSpendable.mockResolvedValue([walletInput, fundingInput(storageKey, 'other')]);
  await submitAuthorizationIdentityUpdate('job', {
    ...user, receiptKey: 'remove-grants', signingKeyIDs: [storageKeyID],
  });

  expect(mockCreateUpdate).toHaveBeenCalledWith(expect.objectContaining({
    changeAaddr: userKey.getAddress(),
    utxos: [walletInput],
  }));
  expect(mockSpendable).toHaveBeenCalledWith(
    'chain', 'chain', expect.arrayContaining([user.identityID]),
  );
});

test('spends a sufficient removal reserve and returns its change to that identity', async () => {
  const {nameAndParentAddrToIAddr} = require('verus-typescript-primitives');
  const {paymentOutput} = require('verusid-ts-client/lib/identity/registrationTransaction');
  const systemID = nameAndParentAddrToIAddr('VRSCTEST');
  const identityID = nameAndParentAddrToIAddr('fee-payer', systemID);
  const reserve = {
    ...walletInput,
    txid: 'reserve',
    address: identityID,
    script: paymentOutput(identityID, {[systemID]: '20000'}, systemID, 'change').scriptHex,
  };
  mockSpendable.mockResolvedValue([{...walletInput, satoshis: 100000}, reserve]);

  await submitAuthorizationIdentityUpdate('job', {systemID, identityID, receiptKey: 'removal'});

  expect(mockCreateUpdate).toHaveBeenCalledWith(expect.objectContaining({
    utxos: [reserve],
    changeAaddr: identityID,
  }));
});

test.each(['fresh', 'retained'])('rejects wallet inputs reported as donor funds (%s)', async kind => {
  const options = {
    ...user,
    updates: [{identityID: 'user'}],
    signingIdentities: [user],
    donorKeys: [authorityKey.toWIF()],
    fundingUtxos: [walletInput],
    giftFunding: {userIdentityID: 'user', storageIdentities: []},
    sweepFunding: true,
    receiptKey: 'grant',
  };

  if (kind === 'retained') {
    mockJob.transactions = {grant: {
      rawTx, txid, systemId: 'chain', status: 'prepared', broadcastAttempted: true,
      fundingApproval: {identities: [], changeAddress: 'storage'},
      inputs: [walletInput],
    }};
    require('../../api/channels/vrpc/callCreators').getTransaction.mockResolvedValue({error: {code: -5}});
    require('../../spendableKey/durableBroadcast').broadcastPendingTransactions
      .mockImplementationOnce(async ({beforeSend}) => beforeSend());
  }

  await expect(submitAuthorizationIdentityUpdate('job', options))
    .rejects.toThrow('Unexpected identity funds destination');
  expect(mockConfirmFees).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

test('rejects an active profile key reused as a donor address', async () => {
  await expect(submitAuthorizationIdentityUpdate('job', {
    ...user,
    updates: [{identityID: 'user'}],
    donorKeys: [storageKey.toWIF()],
    fundingUtxos: [fundingInput(storageKey)],
    giftFunding: {userIdentityID: 'user', storageIdentities: []},
    sweepFunding: true,
    receiptKey: 'grant',
  })).rejects.toThrow('wallet-owned address');
  expect(mockConfirmFees).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

test.each([true, false])('reviews fees before replacing an expired missing removal (approved=%s)', async approved => {
  const {getIdentityUpdateLockContext} = require('../../identityUpdate/verifiedSubmission');
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  // Use different bytes for the old receipt and the newly reviewed update.
  const expired = tx.buildIncomplete();
  expired.expiryHeight = 99;
  const previous = {
    rawTx: expired.toHex(), txid: expired.getId(), systemId: 'chain',
    status: 'submitted', admittedAt: 1,
  };
  mockJob.kind = 'removal';
  mockJob.transactions = {'remove-grants': previous};
  getIdentityUpdateLockContext.mockResolvedValue({nextBlockHeight: 100});
  getTransaction.mockResolvedValue({error: {code: -5}});
  mockConfirmFees.mockResolvedValue(approved);

  const submission = submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'remove-grants'});
  if (approved) {
    const receipt = await submission;
    expect(receipt.txid).toBe(txid);
    expect(receipt.admittedAt).toBeGreaterThan(previous.admittedAt);
    expect(mockJob.transactions[`expired-${previous.txid}`]).toEqual(previous);
  } else {
    await expect(submission).rejects.toMatchObject({code: 'AUTHORIZATION_FEES_DECLINED'});
    // The expired removal can never confirm and its replacement was declined:
    // nothing is kept, so no notification outlives the user's own decision.
    expect(mockJob.transactions).toEqual({});
    expect(mockDiscardRemoval).toHaveBeenCalledWith('job', expect.any(Object));
    expect(mockSign).not.toHaveBeenCalled();
  }
  expect(mockConfirmFees).toHaveBeenCalledTimes(1);
  expect(broadcastPendingTransactions).not.toHaveBeenCalled();
});

test.each(['fresh', 'retained'])('checks the signed deadline at the %s transaction handoff', async kind => {
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  const clock = jest.spyOn(Date, 'now');
  mockJob.storageBindings = [{storageID: 'storage', storageSystemID: 'chain'}];
  // The deadline may pass while checking for a last-minute storage deposit.
  mockStorageBeforeBroadcast.mockImplementationOnce(async () =>
    clock.mockReturnValue(mockJob.expiryTime * 1000),
  );
  try {
    if (kind === 'retained') {
      mockJob.transactions = {grant: {
        txid,
        rawTx,
        systemId: 'chain',
        status: 'prepared',
      broadcastAttempted: true,
        fundingApproval: {identities: [], changeAddress: userKey.getAddress()},
        inputs: [walletInput],
      }};
      getTransaction.mockResolvedValue({error: {code: -5}});
      broadcastPendingTransactions.mockImplementationOnce(async options => {
        await options.beforeSend();
        await options.beforeBroadcast();
        options.assertCanBroadcast();
      });
    }
    await expect(submitAuthorizationIdentityUpdate('job', {
      ...user, receiptKey: 'grant',
    })).rejects.toThrow('expired');
    expect(mockStorageBeforeBroadcast).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test.each([
  [100, undefined, 'missing'],
  [101, {result: {confirmations: 0}}, 'pending'],
])('does not replace a removal on inconclusive expiry or absence (%s)', async (height, later, expected) => {
  const {getAuthorizationTransactionStatus} = require('../../appAuthorization/transactions');
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {getIdentityUpdateLockContext} = require('../../identityUpdate/verifiedSubmission');
  getTransaction.mockResolvedValueOnce({error: {code: -5}});
  if (later) getTransaction.mockResolvedValueOnce(later);
  getIdentityUpdateLockContext.mockResolvedValue({nextBlockHeight: height});

  await expect(getAuthorizationTransactionStatus(
    {txid, rawTx, systemId: 'chain'}, mockScope, {checkExpiry: true},
  )).resolves.toBe(expected);
});

test('does not accept a mined transaction in a replaced active-chain block', async () => {
  const {
    getTransaction,
    getBlock,
  } = require('../../api/channels/vrpc/callCreators');
  const {
    confirmAuthorizationTransaction,
  } = require('../../appAuthorization/transactions');
  getTransaction.mockResolvedValue({
    result: {confirmations: 1, txid, hex: rawTx, blockhash: 'old-block'},
  });
  getBlock
    .mockResolvedValueOnce({
      result: {hash: 'old-block', height: 10, confirmations: 1, tx: [txid]},
    })
    .mockResolvedValueOnce({
      result: {hash: 'replacement-block', height: 10, confirmations: 1},
    });
  expect(
    await confirmAuthorizationTransaction({rawTx, txid, systemId: 'chain'}),
  ).toBe(false);
});

test('confirms a compact receipt by hashing fetched bytes and checking active-chain inclusion', async () => {
  const {getTransaction, getBlock} = require('../../api/channels/vrpc/callCreators');
  const {confirmAuthorizationTransaction} = require('../../appAuthorization/transactions');
  getTransaction.mockResolvedValue({
    result: {confirmations: 2, txid, hex: rawTx, blockhash: 'active-block'},
  });
  getBlock
    .mockResolvedValueOnce({
      result: {hash: 'active-block', height: 10, confirmations: 2, tx: [txid]},
    })
    .mockResolvedValueOnce({
      result: {hash: 'active-block', height: 10, confirmations: 2},
    });

  await expect(confirmAuthorizationTransaction({txid, systemId: 'chain'}))
    .resolves.toBe(true);
  expect(getBlock).toHaveBeenNthCalledWith(2, 'chain', '10', 1);
});

test('rejects RPC transaction bytes that do not hash to the retained transaction ID', async () => {
  const {getTransaction, getBlock} = require('../../api/channels/vrpc/callCreators');
  const {confirmAuthorizationTransaction} = require('../../appAuthorization/transactions');
  const claimedID = 'f'.repeat(64);
  getTransaction.mockResolvedValue({
    result: {confirmations: 1, txid: claimedID, hex: rawTx, blockhash: 'block'},
  });

  await expect(confirmAuthorizationTransaction({txid: claimedID, systemId: 'chain'}))
    .rejects.toThrow('does not match');
  expect(getBlock).not.toHaveBeenCalled();
});

test('does not rebuild or rebroadcast a compact completed transaction after lost confirmation', async () => {
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  mockJob.transactions = {grant: {txid, systemId: 'chain', status: 'submitted'}};
  getTransaction.mockResolvedValue({error: {code: -5}});

  await expect(submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant'}))
    .rejects.toThrow('no longer confirmed');
  expect(broadcastPendingTransactions).not.toHaveBeenCalled();
  expect(mockCreateUpdate).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

// --- Failed, rejected and rebuilt submissions -------------------------------

const approvedPlan = {updates: [{identityID: user.identityID}]};
const approval = {
  approved: true,
  selectedIdentity: user,
  grantID: 'grant-id',
  authorizationPlan: approvedPlan,
  expectedGrant: {grantID: 'grant-id'},
};
const submitGrant = (options = {}, context) =>
  submitAuthorizationIdentityUpdate(
    'job',
    {...user, receiptKey: 'grant', jobChanges: approval, ...options},
    context,
  );
// A second transaction that spends the same output as `rawTx`, or another one.
const otherTransaction = (input = Buffer.alloc(32, 9), expiry = 120) => {
  const builder = new TransactionBuilder(networks.verus);
  builder.setVersion(4);
  builder.setVersionGroupId(0x892f2085);
  builder.setExpiryHeight(expiry);
  builder.addInput(input, 0);
  builder.addOutput(userKey.getAddress(), 9000);
  const built = builder.buildIncomplete();
  return {rawTx: built.toHex(), txid: built.getId()};
};
const signAs = signed => async options => {
  await options.getKeys();
  await options.persistSignedTransaction({
    ...signed,
    systemId: 'chain',
    inputs: options.built.utxos,
    fundingApproval: options.built.fundingApproval,
  });
  await options.beforeSend();
  await options.beforeBroadcast?.();
  options.assertCanBroadcast();
  return {txid: signed.txid};
};
const unknownBroadcast = () =>
  Object.assign(new Error('Delivery of identity update is not confirmed.'), {
    code: 'BROADCAST_UNKNOWN',
    txid,
    submitted: true,
  });

beforeEach(() => {
  mockJob.status = 'received';
});

test.each([
  ['the reviewed plan no longer matching', async options => {
    await options.getKeys();
    await options.persistSignedTransaction({rawTx, txid, systemId: 'chain',
      inputs: options.built.utxos, fundingApproval: options.built.fundingApproval});
    // beforeSend records the attempt, then the caller's final check fails.
    await options.beforeSend();
  }, 'identity changed'],
  ['a deposit arriving on the shared storage', async options => {
    await options.getKeys();
    await options.persistSignedTransaction({rawTx, txid, systemId: 'chain',
      inputs: options.built.utxos, fundingApproval: options.built.fundingApproval});
    await options.beforeSend();
    await options.beforeBroadcast();
  }, 'has funds'],
  ['the final identity inspection failing', async options => {
    await options.getKeys();
    await options.persistSignedTransaction({rawTx, txid, systemId: 'chain',
      inputs: options.built.utxos, fundingApproval: options.built.fundingApproval});
    await options.beforeSend();
    throw Object.assign(new Error('An approved transaction input is no longer available.'), {
      code: 'REVIEW_CHANGED',
    });
  }, 'no longer available'],
])('a pre-broadcast failure (%s) discards the signed grant and returns the job to review', async (_label, sign, message) => {
  mockSign.mockImplementation(sign);
  mockJob.storageBindings = [{storageID: 'storage'}];
  mockStorageBeforeBroadcast.mockRejectedValue(new Error('storage has funds'));
  const beforeSend = message === 'identity changed'
    ? jest.fn().mockRejectedValue(new Error('An identity changed after review.'))
    : jest.fn();

  const failure = await submitGrant({beforeSend}).catch(error => error);
  expect(failure.message).toContain(message);
  expect(failure.authorizationReceiptDiscarded).toBe(true);

  // Nothing was handed off: no receipt, no frozen plan, and no waiting stage.
  expect(mockJob.transactions).toBeUndefined();
  expect(mockJob.authorizationPlan).toBeUndefined();
  expect(mockJob.approved).toBeUndefined();
  expect(mockJob.selectedIdentity).toBeUndefined();
  expect(mockJob.status).toBe('received');
  expect(mockJob.lastSubmissionError.message).toContain(message);
  expect(require('../../spendableKey/durableBroadcast').broadcastPendingTransactions)
    .not.toHaveBeenCalled();

  // The next approval builds and reviews a new transaction.
  mockSign.mockImplementation(signAs({rawTx, txid}));
  mockStorageBeforeBroadcast.mockResolvedValue(undefined);
  await submitGrant();
  expect(mockConfirmFees).toHaveBeenCalledTimes(2);
  expect(mockJob.status).toBe('waiting_for_grant_confirmation');
  expect(mockJob.lastSubmissionError).toBeUndefined();
});

test('a definite node rejection discards the grant, shows the node’s reason and returns to review', async () => {
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  mockSign.mockImplementation(async options => {
    await signAs({rawTx, txid})(options);
    throw unknownBroadcast();
  });
  // Asking again with the same bytes makes the node state its rejection.
  broadcastPendingTransactions.mockImplementationOnce(async options => {
    expect(options.pendingBroadcast.transactions[0]).toMatchObject({rawTx, txid});
    await options.beforeSend();
    options.assertCanBroadcast();
    throw Object.assign(new Error('16: bad-txns-inputs-spent'), {
      nodeRejected: true, submitted: true, txid, code: 'BROADCAST_UNKNOWN',
    });
  });

  const failure = await submitGrant().catch(error => error);
  expect(failure.message).toBe('16: bad-txns-inputs-spent');
  expect(failure.authorizationReceiptDiscarded).toBe(true);
  expect(mockJob.transactions).toBeUndefined();
  expect(mockJob.supersededTransactions).toBeUndefined();
  expect(mockJob.authorizationPlan).toBeUndefined();
  expect(mockJob.status).toBe('received');
  expect(mockJob.lastSubmissionError.message).toBe('16: bad-txns-inputs-spent');
});

test('an ambiguous handoff keeps the grant, waits for it and records why', async () => {
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  mockSign.mockImplementation(async options => {
    await signAs({rawTx, txid})(options);
    throw unknownBroadcast();
  });
  broadcastPendingTransactions.mockRejectedValueOnce(
    Object.assign(new Error('Transaction broadcast timed out.'), {
      submitted: true, txid, code: 'BROADCAST_UNKNOWN',
    }),
  );

  const failure = await submitGrant().catch(error => error);
  expect(failure.code).toBe('BROADCAST_UNKNOWN');
  expect(failure.authorizationReceiptDiscarded).toBeUndefined();
  expect(mockJob.transactions.grant).toMatchObject({
    txid, rawTx, status: 'prepared', broadcastAttempted: true,
  });
  expect(mockJob.transactions.grant.admittedAt).toEqual(expect.any(Number));
  expect(mockJob.authorizationPlan).toBe(approvedPlan);
  expect(mockJob.status).toBe('waiting_for_grant_confirmation');
  expect(mockJob.lastSubmissionError.message).toContain('not confirmed');
});

test('a lost acknowledgement is settled by looking the same bytes up again', async () => {
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  mockSign.mockImplementation(async options => {
    await signAs({rawTx, txid})(options);
    throw unknownBroadcast();
  });
  broadcastPendingTransactions.mockImplementationOnce(async options => {
    await options.persistPendingBroadcast({
      transactions: [{...options.pendingBroadcast.transactions[0], status: 'submitted'}],
    });
  });

  const receipt = await submitGrant();
  expect(receipt).toMatchObject({txid, status: 'submitted'});
  expect(mockJob.status).toBe('waiting_for_grant_confirmation');
  expect(mockCreateUpdate).toHaveBeenCalledTimes(1);
});

test('a grant signed but never handed off is rebuilt through fee review instead of resent', async () => {
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  const stale = otherTransaction();
  mockJob = {
    ...mockJob,
    ...approval,
    transactions: {grant: {...stale, systemId: 'chain', status: 'prepared'}},
  };

  const receipt = await submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant'});
  expect(broadcastPendingTransactions).not.toHaveBeenCalled();
  expect(mockConfirmFees).toHaveBeenCalledTimes(1);
  expect(receipt).toMatchObject({txid, status: 'submitted'});
  // Never-sent bytes are not worth tracking.
  expect(mockJob.supersededTransactions).toBeUndefined();
});

test('resuming resends a submitted grant the node lost, but never builds a replacement', async () => {
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {getIdentityUpdateLockContext} = require('../../identityUpdate/verifiedSubmission');
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  const saved = {
    rawTx, txid, systemId: 'chain', status: 'submitted', broadcastAttempted: true,
    fundingApproval: {identities: [], changeAddress: userKey.getAddress()},
    inputs: [walletInput],
  };
  mockJob = {...mockJob, ...approval, status: 'waiting_for_grant_confirmation', transactions: {grant: saved}};
  getTransaction.mockResolvedValue({error: {code: -5}});

  await submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', resendOnly: true});
  expect(broadcastPendingTransactions).toHaveBeenCalledTimes(1);
  expect(broadcastPendingTransactions.mock.calls[0][0].pendingBroadcast.transactions)
    .toEqual([{...saved, status: 'prepared'}]);
  expect(mockSign).not.toHaveBeenCalled();

  // Past its expiry height there is nothing to resend and nothing is built.
  broadcastPendingTransactions.mockClear();
  getIdentityUpdateLockContext.mockResolvedValue({nextBlockHeight: 101});
  await expect(
    submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', resendOnly: true}),
  ).resolves.toBe(mockJob.transactions.grant);
  expect(broadcastPendingTransactions).not.toHaveBeenCalled();
  expect(mockConfirmFees).not.toHaveBeenCalled();
  expect(mockSign).not.toHaveBeenCalled();
});

test('a node rejection while resending a lost grant returns it to review', async () => {
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');
  const {broadcastPendingTransactions} = require('../../spendableKey/durableBroadcast');
  mockJob = {
    ...mockJob, ...approval, status: 'waiting_for_grant_confirmation',
    transactions: {grant: {
      rawTx, txid, systemId: 'chain', status: 'submitted', broadcastAttempted: true,
      fundingApproval: {identities: [], changeAddress: userKey.getAddress()},
      inputs: [walletInput],
    }},
  };
  getTransaction.mockResolvedValue({error: {code: -5}});
  broadcastPendingTransactions.mockImplementationOnce(async options => {
    options.assertCanBroadcast();
    throw Object.assign(new Error('18: bad-txns-in-belowout'), {nodeRejected: true});
  });

  await expect(
    submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', resendOnly: true}),
  ).rejects.toThrow('bad-txns-in-belowout');
  expect(mockJob.transactions).toBeUndefined();
  expect(mockJob.status).toBe('received');
  expect(mockJob.lastSubmissionError.message).toContain('bad-txns-in-belowout');
});

describe('rebuilding a submitted transaction', () => {
  const waitingJob = (saved, extra = {}) => {
    mockJob = {
      ...mockJob, ...approval, status: 'waiting_for_grant_confirmation',
      transactions: {grant: {
        systemId: 'chain', status: 'submitted', broadcastAttempted: true, admittedAt: 5,
        ...saved,
      }},
      ...extra,
    };
    return mockJob.transactions.grant;
  };
  const {getTransaction} = require('../../api/channels/vrpc/callCreators');

  test('keeps the earlier transaction, which the rebuilt one must conflict with', async () => {
    // Both spend the same (identity) output, so at most one can confirm.
    const earlier = waitingJob(otherTransaction());
    getTransaction.mockResolvedValue({error: {code: -5}});

    const receipt = await submitAuthorizationIdentityUpdate('job', {
      ...user, receiptKey: 'grant', rebuild: true,
    });
    expect(mockConfirmFees).toHaveBeenCalledTimes(1);
    expect(receipt).toMatchObject({txid, status: 'submitted', broadcastAttempted: true});
    expect(receipt.admittedAt).toBeGreaterThan(earlier.admittedAt);
    expect(mockJob.supersededTransactions).toEqual([{receiptKey: 'grant', receipt: earlier}]);
    expect(mockJob.authorizationPlan).toBe(approvedPlan);
    expect(mockJob.status).toBe('waiting_for_grant_confirmation');
  });

  test('declining the rebuilt fee leaves the earlier transaction exactly as it was', async () => {
    const earlier = waitingJob(otherTransaction());
    getTransaction.mockResolvedValue({error: {code: -5}});
    mockConfirmFees.mockResolvedValue(false);

    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', rebuild: true}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_FEES_DECLINED'});
    expect(mockJob.transactions.grant).toEqual(earlier);
    expect(mockJob.supersededTransactions).toBeUndefined();
    expect(mockJob.status).toBe('waiting_for_grant_confirmation');
    expect(mockSign).not.toHaveBeenCalled();
  });

  test('a rebuild that fails before its own handoff goes back to waiting on the earlier transaction', async () => {
    const earlier = waitingJob(otherTransaction());
    getTransaction.mockResolvedValue({error: {code: -5}});
    mockSign.mockImplementation(async options => {
      await options.getKeys();
      await options.persistSignedTransaction({rawTx, txid, systemId: 'chain',
        inputs: options.built.utxos, fundingApproval: options.built.fundingApproval});
      await options.beforeSend();
    });

    await expect(
      submitAuthorizationIdentityUpdate('job', {
        ...user, receiptKey: 'grant', rebuild: true,
        beforeSend: async () => { throw new Error('The delegate authority changed.'); },
      }),
    ).rejects.toThrow('delegate authority changed');
    expect(mockJob.transactions.grant).toEqual(earlier);
    expect(mockJob.supersededTransactions).toBeUndefined();
    expect(mockJob.status).toBe('waiting_for_grant_confirmation');
    expect(mockJob.authorizationPlan).toBe(approvedPlan);
    expect(mockJob.lastSubmissionError.message).toContain('delegate authority changed');
  });

  test('refuses a rebuild that could confirm alongside its predecessor', async () => {
    // The earlier transaction spends a different output entirely.
    const earlier = waitingJob(otherTransaction(Buffer.alloc(32, 7)));
    getTransaction.mockResolvedValue({error: {code: -5}});

    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', rebuild: true}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_REBUILD_NOT_EXCLUSIVE'});
    expect(mockConfirmFees).not.toHaveBeenCalled();
    expect(mockSign).not.toHaveBeenCalled();
    expect(mockJob.transactions.grant).toEqual(earlier);
  });

  test('requires every earlier live transaction to conflict, not only the latest', async () => {
    const earlier = waitingJob(otherTransaction(), {
      supersededTransactions: [{
        receiptKey: 'grant',
        receipt: {
          ...otherTransaction(Buffer.alloc(32, 7), 130),
          systemId: 'chain', status: 'prepared', broadcastAttempted: true,
        },
      }],
    });
    getTransaction.mockResolvedValue({error: {code: -5}});

    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', rebuild: true}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_REBUILD_NOT_EXCLUSIVE'});
    expect(mockJob.transactions.grant).toEqual(earlier);
  });

  test('is unnecessary while the node still holds the earlier transaction', async () => {
    waitingJob({rawTx, txid});
    getTransaction.mockResolvedValue({result: {confirmations: 0}});

    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', rebuild: true}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_REBUILD_UNNEEDED'});
    expect(mockConfirmFees).not.toHaveBeenCalled();
  });

  test('stops once the list of transactions that may still confirm is full', async () => {
    const entry = marker => ({
      receiptKey: 'grant',
      receipt: {
        ...otherTransaction(Buffer.alloc(32, 9), 100 + marker),
        systemId: 'chain', status: 'prepared', broadcastAttempted: true,
      },
    });
    waitingJob(otherTransaction(), {supersededTransactions: [entry(1), entry(2), entry(3)]});
    getTransaction.mockResolvedValue({error: {code: -5}});

    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'grant', rebuild: true}),
    ).rejects.toThrow('Wait for them to expire');
    expect(mockConfirmFees).not.toHaveBeenCalled();
  });

  test('replaces an expired transaction without keeping it', async () => {
    const {getIdentityUpdateLockContext} = require('../../identityUpdate/verifiedSubmission');
    waitingJob(otherTransaction(Buffer.alloc(32, 7), 60), {
      status: 'waiting_for_storage_confirmation',
      transactions: {'storage-chain': {
        ...otherTransaction(Buffer.alloc(32, 7), 60),
        systemId: 'chain', status: 'submitted', broadcastAttempted: true,
      }},
    });
    getTransaction.mockResolvedValue({error: {code: -5}});
    getIdentityUpdateLockContext.mockResolvedValue({nextBlockHeight: 61});

    const receipt = await submitAuthorizationIdentityUpdate('job', {
      ...user, receiptKey: 'storage-chain',
    });
    // An expired transaction cannot confirm, so no conflict is required.
    expect(receipt).toMatchObject({txid, status: 'submitted'});
    expect(mockConfirmFees).toHaveBeenCalledTimes(1);
    expect(mockJob.supersededTransactions).toBeUndefined();
    expect(mockJob.status).toBe('waiting_for_storage_confirmation');
  });
});

describe('access removals that never reach the network', () => {
  beforeEach(() => {
    mockJob = {id: 'job', kind: 'removal', selectedIdentity: user, status: 'ready_for_authorization'};
  });

  test('declining the removal fee leaves no job behind', async () => {
    mockConfirmFees.mockResolvedValue(false);
    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'remove-grants'}),
    ).rejects.toMatchObject({code: 'AUTHORIZATION_FEES_DECLINED'});
    expect(mockJob.transactions).toEqual({});
    expect(mockDiscardRemoval).toHaveBeenCalledWith('job', expect.any(Object));
    expect(mockSign).not.toHaveBeenCalled();
  });

  test('a pre-broadcast failure drops the signed removal', async () => {
    mockSign.mockImplementation(async options => {
      await options.getKeys();
      await options.persistSignedTransaction({rawTx, txid, systemId: 'chain',
        inputs: options.built.utxos, fundingApproval: options.built.fundingApproval});
      await options.beforeSend();
    });
    await expect(
      submitAuthorizationIdentityUpdate('job', {
        ...user, receiptKey: 'remove-grants',
        beforeSend: async () => { throw new Error('Credentials changed.'); },
      }),
    ).rejects.toThrow('Credentials changed.');
    expect(mockJob.transactions).toEqual({});
    expect(mockDiscardRemoval).toHaveBeenCalledTimes(1);
  });

  test('an ambiguous handoff keeps the removal for reconciliation', async () => {
    mockSign.mockImplementation(async options => {
      await signAs({rawTx, txid})(options);
      throw unknownBroadcast();
    });
    await expect(
      submitAuthorizationIdentityUpdate('job', {...user, receiptKey: 'remove-grants'}),
    ).rejects.toMatchObject({code: 'BROADCAST_UNKNOWN'});
    expect(mockJob.transactions['remove-grants']).toMatchObject({txid, broadcastAttempted: true});
    expect(mockDiscardRemoval).not.toHaveBeenCalled();
    expect(require('../../spendableKey/durableBroadcast').broadcastPendingTransactions)
      .not.toHaveBeenCalled();
  });
});
