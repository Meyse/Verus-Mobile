const mockEvents = [];
const mockBroadcast = jest.fn();
const mockBridge = jest.fn();
const mockGetRawTransaction = jest.fn();
const mockGetInfo = jest.fn();
const mockGetTxOut = jest.fn();
const mockGetBlockHash = jest.fn();
const mockStore = {
  assertCurrent: jest.fn(),
  save: jest.fn(),
  read: jest.fn(),
  clear: jest.fn(),
};
let mockSaved;
let mockPrivateKey;

jest.mock('../../auth/authBox', () => ({
  requestPrivKey: async () => {
    mockEvents.push('unlock');
    return mockPrivateKey;
  },
}));
jest.mock('../../../../env/index', () => ({REQUEST_TIMEOUT_MS: 1000}));
jest.mock('../../math', () => ({satsToCoins: n => n.dividedBy(100000000)}));
jest.mock('../../vrpc/vrpcInterface', () => ({
  getEndpoint: () => ({
    getRawTransaction: mockGetRawTransaction,
    getInfo: mockGetInfo,
    getTxOut: mockGetTxOut,
    getBlockHash: mockGetBlockHash,
  }),
}));
jest.mock('../../../store', () => ({}));
jest.mock('../../../actions/actions/services/dispatchers/services', () => ({}));
jest.mock('../../asyncStore/pendingPayments', () => ({
  ...jest.requireActual('../../asyncStore/pendingPayments'),
  withPendingPayment: (accountHash, walletKey, operation) =>
    operation(mockStore),
}));
jest.mock('../../api/channels/vrpc/requests/sendRawTransaction', () => ({
  sendRawTransaction: (...args) => mockBroadcast(...args),
}));
jest.mock('../../api/channels/vrpc/callCreators', () => ({
  sendCurrencyTransfer: (...args) =>
    require('../../api/channels/vrpc/requests/send').sendCurrencyTransfer(
      ...args,
    ),
}));
jest.mock('../../api/channels/erc20/callCreator', () => ({
  sendBridgeTransfer: (...args) => mockBridge(...args),
}));

const {
  sendConvertOrCrossChain,
} = require('../../api/routers/sendConvertOrCrossChain');
const {
  TransactionBuilder,
  Transaction,
  networks,
  ECPair,
  address,
} = require('@bitgo/utxo-lib');
const key = ECPair.fromPrivateKeyBuffer(Buffer.alloc(32, 7), networks.verus);
const script = address.toOutputScript(key.getAddress(), networks.verus);
const builder = new TransactionBuilder(networks.verus);
builder.setVersion(4);
builder.setVersionGroupId(0x892f2085);
builder.setExpiryHeight(150);
builder.addInput(Buffer.alloc(32, 9), 2, undefined, script);
builder.addOutput(key.getAddress(), 9000);

const coin = {id: 'VRSC'};
const user = {accountHash: 'alice'};
const channel = 'vrpc.address.system';
const params = {
  hex: builder.buildIncomplete().toHex(),
  inputs: [{script: script.toString('hex'), satoshis: 10000}],
  value: '0.00009',
  fee: '0.00001',
  feeCurr: 'VRSC',
  toAddress: key.getAddress(),
};

const submit = extra =>
  sendConvertOrCrossChain(coin, user, channel, {...params, ...extra});
const recover = confirm =>
  require('../../api/channels/vrpc/requests/send').resolvePendingVrpcPayment(
    user.accountHash,
    channel,
    confirm,
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockEvents.length = 0;
  mockSaved = null;
  mockPrivateKey = key.toWIF();

  // Keep the receipt across module reloads to exercise process restart.
  mockStore.save.mockImplementation(async receipt => {
    mockSaved = {...receipt};
  });
  mockStore.clear.mockImplementation(async () => {
    mockSaved = null;
  });
  mockStore.read.mockImplementation(async () => mockSaved);
  mockBroadcast.mockImplementation(async (systemId, rawTx) => {
    mockEvents.push('broadcast');
    return {result: Transaction.fromHex(rawTx, networks.verus).getId()};
  });
  mockGetRawTransaction.mockResolvedValue({error: {code: -5}});
  mockGetBlockHash.mockResolvedValue({result: '22'.repeat(32)});
  mockGetInfo.mockResolvedValue({
    result: {chainid: 'system', blocks: 120, longestchain: 120},
  });
});

it('checks delegation after opening the payment key and before any broadcast', async () => {
  const beforeSend = jest.fn(async () => {
    mockEvents.push('authorize');
  });
  await expect(submit({beforeSend})).resolves.toMatchObject({err: false});
  expect(mockEvents).toEqual(['unlock', 'authorize', 'broadcast']);
  const rawTx = mockBroadcast.mock.calls[0][1];
  expect(mockStore.save).not.toHaveBeenCalled();
  expect(beforeSend).toHaveBeenCalledWith({
    step: 'transfer',
    receipt: {
      systemId: 'system',
      txid: Transaction.fromHex(rawTx, networks.verus).getId(),
      rawTx,
    },
  });
});

it('does not broadcast a payment when the last grant check fails', async () => {
  const result = await submit({
    beforeSend: async () => {
      throw new Error('Grant deleted');
    },
  });
  expect(result).toEqual({err: true, result: 'Grant deleted'});
  expect(mockBroadcast).not.toHaveBeenCalled();
});

it('forwards the same final guard to bridge approvals and transfers', async () => {
  const beforeSend = jest.fn();
  await sendConvertOrCrossChain(coin, {}, 'erc20.address', {
    transferparams: ['transfer'],
    approvalparams: ['approval'],
    gasprice: 1,
    beforeSend,
  });
  expect(mockBridge).toHaveBeenCalledWith(
    coin,
    ['transfer'],
    ['approval'],
    1,
    beforeSend,
  );
});

it('saves before relay and retains the local id after an unexpected reply', async () => {
  mockBroadcast.mockImplementationOnce(async (system, rawTx) => {
    expect(mockSaved).toMatchObject({systemId: system, rawTx});
    return {result: 'ab'.repeat(32)};
  });

  // Exercise the ordinary send path as well as the conversion router above.
  const {send} = require('../../api/channels/vrpc/requests/send');
  await expect(
    send(coin, user, params.toAddress, params.value, params, channel),
  ).rejects.toMatchObject({ambiguousBroadcast: true});

  const {rawTx, txid} = mockSaved;
  expect(Transaction.fromHex(rawTx, networks.verus).getId()).toBe(txid);
  expect(mockSaved.description).toContain(params.toAddress);
  expect(mockSaved.description).toContain('Fee: 0.00001 VRSC');

  // The next confirmation cannot replace this payment, even on a different review.
  expect((await submit({hex: 'different-review'})).err).toBe(true);
  expect(mockEvents).toEqual(['unlock']);

  jest.resetModules();
  const confirmRetry = jest.fn().mockResolvedValue(true);
  await expect(recover(confirmRetry)).resolves.toMatchObject({
    status: 'accepted',
  });
  expect(confirmRetry).toHaveBeenCalledWith(expect.objectContaining({txid}));
  expect(mockGetRawTransaction).toHaveBeenCalledWith(txid, 0);
  expect(mockBroadcast.mock.calls).toEqual([
    ['system', rawTx],
    ['system', rawTx],
  ]);
  expect(mockEvents).toEqual(['unlock', 'broadcast']);
  expect(mockSaved).toBeNull();
});

it('recovers a lost reply using exact network bytes without relaying the payment again', async () => {
  mockBroadcast.mockRejectedValueOnce(new Error('Connection closed'));
  await expect(submit()).rejects.toMatchObject({ambiguousBroadcast: true});

  const {rawTx, txid} = mockSaved;
  mockGetRawTransaction.mockResolvedValue({result: rawTx});
  const confirm = jest.fn();

  await expect(recover(confirm)).resolves.toMatchObject({
    status: 'accepted',
    receipt: {txid},
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(mockGetInfo).not.toHaveBeenCalled();
  expect(mockBroadcast).toHaveBeenCalledTimes(1);
});

it('retains the saved payment after a failed lookup and when the user declines exact replay', async () => {
  mockBroadcast.mockResolvedValueOnce({});
  await expect(submit()).rejects.toMatchObject({ambiguousBroadcast: true});

  const saved = mockSaved;
  const confirm = jest.fn().mockResolvedValue(false);
  mockGetRawTransaction.mockResolvedValueOnce({result: 'wrong-bytes'});

  await expect(recover(confirm)).rejects.toMatchObject({localTxid: saved.txid});
  expect(confirm).not.toHaveBeenCalled();
  await expect(recover(confirm)).resolves.toMatchObject({status: 'canceled'});
  expect(mockSaved).toEqual(saved);
  expect(mockBroadcast).toHaveBeenCalledTimes(1);
});

it('requires an unspent input from a synced node before clearing an expired payment', async () => {
  mockBroadcast.mockResolvedValueOnce({});
  await expect(submit()).rejects.toMatchObject({ambiguousBroadcast: true});
  const saved = mockSaved;

  mockGetInfo.mockResolvedValue({
    result: {chainid: 'system', blocks: 160, longestchain: 160},
  });
  mockGetTxOut.mockResolvedValueOnce({result: null});
  await expect(recover(jest.fn())).rejects.toMatchObject({
    localTxid: saved.txid,
  });
  expect(mockSaved).toEqual(saved);

  mockGetTxOut.mockResolvedValueOnce({
    result: {
      bestblock: '22'.repeat(32),
      scriptPubKey: {hex: script.toString('hex')},
    },
  });
  await expect(recover(jest.fn())).resolves.toMatchObject({status: 'expired'});
  expect(mockGetTxOut).toHaveBeenCalledWith('09'.repeat(32), 2, true);
  expect(mockSaved).toBeNull();
  expect(mockBroadcast).toHaveBeenCalledTimes(1);
});

it('stops before handoff if saving the signed transaction fails', async () => {
  mockStore.save.mockRejectedValueOnce(new Error('Storage unavailable'));
  await expect(submit()).resolves.toEqual({
    err: true,
    result: 'Storage unavailable',
  });
  expect(mockBroadcast).not.toHaveBeenCalled();
});

it('checks the same wallet again after the user approves an exact retry', async () => {
  mockBroadcast.mockRejectedValueOnce(new Error('Connection closed'));
  await expect(submit()).rejects.toMatchObject({ambiguousBroadcast: true});

  const saved = mockSaved;
  const approveAfterSwitchingWallet = async () => {
    mockStore.assertCurrent.mockImplementationOnce(() => {
      throw Object.assign(new Error('Changed wallet'), {
        code: 'SESSION_CHANGED',
      });
    });
    return true;
  };

  await expect(recover(approveAfterSwitchingWallet)).rejects.toMatchObject({
    code: 'SESSION_CHANGED',
  });
  expect(mockSaved).toEqual(saved);
  expect(mockBroadcast).toHaveBeenCalledTimes(1);
});

it('keeps an ambiguous delegated receipt exclusively with its grant', async () => {
  const authorize = jest.fn();
  mockBroadcast.mockRejectedValueOnce(new Error('Connection closed'));

  await expect(submit({beforeSend: authorize})).rejects.toMatchObject({
    ambiguousBroadcast: true,
  });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(mockStore.save).not.toHaveBeenCalled();
  await expect(recover(jest.fn())).resolves.toBeNull();
});

it.each([
  {code: -26, message: 'mandatory-script-verify-flag-failed'},
  {code: -25, message: 'Missing inputs'},
  {code: -22, message: 'TX decode failed'},
])('clears a definitive rejection on the first attempt only', async error => {
  mockBroadcast.mockResolvedValueOnce({error});
  await expect(submit()).resolves.toEqual({err: true, result: error.message});
  expect(mockSaved).toBeNull();

  // A later rejection still cannot tell us whether the original relay succeeded.
  mockBroadcast.mockRejectedValueOnce(new Error('Lost first response'));
  await expect(submit()).rejects.toMatchObject({ambiguousBroadcast: true});
  const saved = mockSaved;
  mockBroadcast.mockResolvedValueOnce({error});
  await expect(recover(async () => true)).rejects.toMatchObject({
    localTxid: saved.txid,
  });
  expect(mockSaved).toEqual(saved);
});

it.each([
  {error: {code: -26, message: 'Transaction already known'}},
  {error: {code: -26, message: 'duplicate'}},
  {error: {code: -25, message: 'Other error'}},
  {error: {code: -26, message: 'Rejected'}, result: 'conflicting result'},
])('retains the payment on an ambiguous error envelope', async response => {
  mockBroadcast.mockResolvedValueOnce(response);
  await expect(submit()).rejects.toMatchObject({ambiguousBroadcast: true});
  expect(mockSaved).toBeTruthy();
});

it('displays the reviewed conversion route and fees in the saved payment', async () => {
  mockBroadcast.mockRejectedValueOnce(new Error('Connection closed'));

  await expect(
    submit({
      names: new Map([
        ['source-currency', 'Source'],
        ['dest-currency', 'Dest'],
      ]),
      output: {
        currency: 'source-currency',
        satoshis: '9000',
        address: {getAddressString: () => params.toAddress},
        convertto: 'dest-currency',
      },
      validation: {fees: {'source-currency': '1000', 'dest-currency': '100'}},
    }),
  ).rejects.toMatchObject({ambiguousBroadcast: true});

  expect(mockSaved.description).toBe(
    [
      '0.00009 Source',
      `Destination: ${params.toAddress}`,
      'Convert to: Dest',
      'Fee: 0.00001 Source, 0.000001 Dest',
    ].join('\n'),
  );
});

it('reports accepted bytes despite a cleanup failure and fences a later wallet switch', async () => {
  mockStore.clear.mockRejectedValueOnce(new Error('Disk unavailable'));
  const accepted = await submit();
  const {txid, rawTx} = mockSaved;
  expect(accepted).toEqual({err: false, result: {txid}});

  // The saved payment can be checked again without a second relay. If the
  // account changes during cleanup, the new session must not receive its result.
  mockGetRawTransaction.mockResolvedValue({result: rawTx});
  mockStore.clear.mockImplementationOnce(async () => {
    mockStore.assertCurrent.mockImplementationOnce(() => {
      throw Object.assign(new Error('Changed wallet'), {
        code: 'SESSION_CHANGED',
      });
    });
    throw new Error('Storage session changed');
  });

  await expect(recover(jest.fn())).rejects.toMatchObject({
    code: 'SESSION_CHANGED',
  });
  expect(mockSaved.txid).toBe(txid);
  await expect(recover(jest.fn())).resolves.toMatchObject({status: 'accepted'});
  expect(mockBroadcast).toHaveBeenCalledTimes(1);
  expect(mockSaved).toBeNull();
});
