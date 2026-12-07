import {address, ECPair, networks, Transaction} from 'bitgo-utxo-lib';
import BigNumber from 'bignumber.js';
import {calculateMerkleRoot} from '../../crypto/verifyMerkle';
import {
  getParsedTransactionId,
  parseAndVerifyRawTransaction,
} from '../../api/channels/electrum/transactionId';

import {electrumRequest, getMerkleRoot, postElectrum} from '../../api/channels/electrum/callCreators';
import {requestPrivKey} from '../../auth/authBox';
import {sendRawTx, txPreflight} from '../../api/channels/electrum/requests/pushTx';
import {getUnspentFormatted} from '../../api/channels/electrum/requests/getUnspent';

jest.mock('../../api/channels/electrum/callCreators', () => ({
  electrumRequest: jest.fn(),
  postElectrum: jest.fn(),
  getMerkleRoot: jest.fn(),
  getBlockInfo: (...args) => jest.requireActual('../../api/channels/electrum/requests/getBlockInfo').getBlockInfo(...args),
}));

jest.mock('../../auth/authBox', () => ({requestPrivKey: jest.fn()}));
jest.mock('../../../actions/actionCreators', () => ({saveBlockHeader: jest.fn()}));
jest.mock('../../../actions/actions/services/dispatchers/services', () => ({
  modifyServiceStoredDataForUser: async change => change({}),
}));
jest.mock('../../../store/index', () => ({
  getState: () => ({
    headers: {headers: {}},
    authentication: {activeAccount: {accountHash: 'test-wallet'}},
  }),
}));

const LEGACY_RAW_TRANSACTION =
  '010000000100000000000000000000000000000000000000000000000000000000000000000000000000ffffffff0101000000000000000000000000';
const LEGACY_TXID =
  '72d2b8825e02af7880054fd61513dcfafaf2ac58c21fb7316107af103fafb211';

describe('Electrum transaction ID verification', () => {
  it('hashes a nonempty Merkle branch in the position reported for the transaction', () => {
    const left = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const right = '202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f';

    expect(calculateMerkleRoot(right, [left], 1, 25)).toEqual({
      root: 'acbeb35a6101ca45c44d286224eab1ab9948f0199eb12eba0623d8c30cf90610',
      index: 1,
      height: 25,
    });
  });

  it('verifies the transaction ID of a supported legacy transaction', () => {
    const transaction = parseAndVerifyRawTransaction(
      LEGACY_RAW_TRANSACTION,
      LEGACY_TXID,
      networks.ltc,
    );

    expect(getParsedTransactionId(transaction)).toBe(LEGACY_TXID);
    expect(transaction.outs[0].value).toBe(1);
  });

  it('rejects a transaction ID that does not match the legacy raw transaction', () => {
    expect(() =>
      parseAndVerifyRawTransaction(
        LEGACY_RAW_TRANSACTION,
        'f'.repeat(64),
        networks.ltc,
      ),
    ).toThrow('does not match its expected transaction ID');
  });
});

describe('Electrum input verification levels', () => {
  const coin = {id: 'LTC', electrum_endpoints: ['proof:50001:t', 'proof:50002:s', 'header:50001:t']};
  const user = {keys: {LTC: {electrum: {addresses: ['wallet']}}}};

  beforeEach(() => {
    jest.clearAllMocks();
    electrumRequest.mockResolvedValueOnce({
      result: [{tx_hash: LEGACY_TXID, tx_pos: 0, value: 1, height: 5}],
      blockHeight: 6,
    });
    electrumRequest.mockResolvedValueOnce({result: LEGACY_RAW_TRANSACTION});
  });

  it('hashes the raw previous transaction with cross-server checks disabled', async () => {
    const {utxoList} = await getUnspentFormatted(coin, user, false);
    expect(utxoList[0]).toMatchObject({verifiedTxid: true, verifiedValueSats: 1, verifiedMerkle: false});
    expect(electrumRequest).toHaveBeenCalledTimes(2);
    expect(getMerkleRoot).not.toHaveBeenCalled();
  });

  it('checks the Merkle proof against a header from a different host', async () => {
    getMerkleRoot.mockResolvedValue({
      result: {index: 1, height: 5, root: 'root'},
      electrumUsed: {ip: 'proof'},
    });
    electrumRequest.mockResolvedValueOnce({
      result: {merkle_root: 'root'},
      blockHeight: 6,
      electrumUsed: {ip: 'header'},
    });

    const {utxoList} = await getUnspentFormatted(coin, user, true);
    expect(utxoList[0]).toMatchObject({verifiedTxid: true, verifiedValueSats: 1, verifiedMerkle: true});
    expect(electrumRequest).toHaveBeenLastCalledWith(
      coin, 'getblockinfo', {height: 5}, ['proof:50001:t', 'proof:50002:s'],
    );
  });
});

it('signs the reviewed per-byte payment and sends change to the original wallet', async () => {
  // Exercise the real legacy builder and output decoder using local test keys.
  const network = networks.ltc;
  const wallet = ECPair.makeRandom({network, rng: size => Buffer.alloc(size, 1)});
  const recipient = ECPair.makeRandom({network, rng: size => Buffer.alloc(size, 2)}).getAddress();
  const source = wallet.getAddress();
  const coin = {id: 'LTC', decimals: 8, electrum_endpoints: ['offline']};
  const user = {accountHash: 'test-wallet', keys: {LTC: {electrum: {addresses: [source]}}}};
  const settings = {network, defaultFee: {feePerByte: 2}, verifyMerkle: false};

  const previous = new Transaction(network);
  previous.addInput(Buffer.alloc(32), 0);
  previous.addOutput(address.toOutputScript(source, network), 100000);
  const input = {tx_hash: getParsedTransactionId(previous), tx_pos: 0, value: 100000, height: 5};
  electrumRequest.mockImplementation((_, method) => Promise.resolve(
    method === 'listunspent' ? {result: [input], blockHeight: 6} : {result: previous.toHex()},
  ));
  requestPrivKey.mockResolvedValue(wallet.toWIF());
  postElectrum.mockImplementation((_, __, {rawtx}) => Promise.resolve({
    result: getParsedTransactionId(Transaction.fromHex(rawtx, network)),
  }));

  const {result: review} = await txPreflight(coin, user, recipient, BigNumber('0.0005'), settings, 'electrum');
  expect(requestPrivKey).not.toHaveBeenCalled();

  const {result} = await sendRawTx(coin, user, recipient, BigNumber(review.value), {...settings, ...review});
  const signed = Transaction.fromHex(postElectrum.mock.lastCall[2].rawtx, network);
  expect(signed.outs.map(output => output.value)).toEqual([50000, review.params.change]);
  expect(Buffer.from(signed.outs[1].script)).toEqual(Buffer.from(address.toOutputScript(source, network)));
  expect(result).toMatchObject({toAddress: recipient, fromAddress: source, value: review.value, fee: review.fee});
});
