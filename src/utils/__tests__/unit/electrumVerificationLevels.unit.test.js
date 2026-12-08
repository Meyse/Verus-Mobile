import {address, ECPair, networks, Transaction} from 'bitgo-utxo-lib';
import BigNumber from 'bignumber.js';
import {getParsedTransactionId} from '../../api/channels/electrum/transactionId';
import {electrumRequest, getMerkleRoot, postElectrum} from '../../api/channels/electrum/callCreators';
import {requestPrivKey} from '../../auth/authBox';
import {sendRawTx, txPreflight} from '../../api/channels/electrum/requests/pushTx';

jest.mock('../../api/channels/electrum/callCreators', () => ({
  electrumRequest: jest.fn(),
  postElectrum: jest.fn(),
  getMerkleRoot: jest.fn(),
  getBlockInfo: (...args) => jest.requireActual('../../api/channels/electrum/requests/getBlockInfo').getBlockInfo(...args),
}));

jest.mock('../../auth/authBox', () => ({requestPrivKey: jest.fn()}));
jest.mock('../../../actions/actionCreators', () => ({saveBlockHeader: jest.fn()}));
jest.mock('../../../store/index', () => ({
  getState: () => ({headers: {headers: {}}}),
}));

// The real legacy builder and parser run against local keys. Only the
// Electrum transport is replaced.
const network = networks.ltc;
const wallet = ECPair.makeRandom({network, rng: size => Buffer.alloc(size, 1)});
const recipient = ECPair.makeRandom({network, rng: size => Buffer.alloc(size, 2)}).getAddress();
const source = wallet.getAddress();
const user = {keys: {LTC: {electrum: {addresses: [source]}}}};

const previous = new Transaction(network);
previous.addInput(Buffer.alloc(32), 0);
previous.addOutput(address.toOutputScript(source, network), 100000);
const PARENT_TXID = getParsedTransactionId(previous);

const PROOF = 'proof:50001:t';
const HEADER = 'header:50001:t';
const LOW = {verifyMerkle: false, verifyTxid: false};
const MID = {verifyMerkle: false, verifyTxid: true};
const HIGH = {verifyMerkle: true, verifyTxid: true};

const coinWith = endpoints => ({id: 'LTC', decimals: 8, fee: 10000, electrum_endpoints: endpoints});
const requests = method => electrumRequest.mock.calls.filter(call => call[1] === method);

let parentHex;
let headerFrom;
let warn;

const reviewAndSend = async (coin, level) => {
  const settings = {network, defaultFee: coin.fee, ...level};
  const {result: review} = await txPreflight(coin, user, recipient, BigNumber('0.0005'), settings, 'electrum');
  const sent = await sendRawTx(coin, user, recipient, BigNumber(review.value), {...settings, ...review});

  return {review, sent};
};

beforeEach(() => {
  jest.clearAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});

  parentHex = previous.toHex();
  // By default every host answers with the header the proof expects.
  headerFrom = toSkip => ({
    result: {merkle_root: 'root'},
    blockHeight: 6,
    electrumUsed: {ip: toSkip ? 'header' : 'proof'},
  });

  electrumRequest.mockImplementation(async (coin, method, params, toSkip) => {
    if (method === 'listunspent') {
      return {result: [{tx_hash: PARENT_TXID, tx_pos: 0, value: 100000, height: 5}], blockHeight: 6};
    }
    if (method === 'gettransaction') return {result: parentHex};
    if (method === 'getblockinfo') return headerFrom(toSkip);

    throw new Error(`Unexpected Electrum request ${method}`);
  });
  getMerkleRoot.mockResolvedValue({
    result: {index: 1, height: 5, root: 'root'},
    electrumUsed: {ip: 'proof'},
  });
  requestPrivKey.mockResolvedValue(wallet.toWIF());
  postElectrum.mockImplementation((_, __, {rawtx}) => Promise.resolve({
    result: getParsedTransactionId(Transaction.fromHex(rawtx, network)),
  }));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Electrum UTXO verification levels', () => {
  it('low: skips previous transactions and still builds and sends', async () => {
    const {review, sent} = await reviewAndSend(coinWith([PROOF, HEADER]), LOW);

    expect(requests('gettransaction')).toHaveLength(0);
    expect(requests('getblockinfo')).toHaveLength(0);
    expect(getMerkleRoot).not.toHaveBeenCalled();
    expect(review.params.inputs[0]).toMatchObject({verifiedTxid: false, verifiedMerkle: false, value: 100000});
    expect(postElectrum).toHaveBeenCalledTimes(1);
    expect(sent.result).toMatchObject({toAddress: recipient, value: '0.0005', fee: '0.0001', utxoCrossChecked: false});

    const signed = Transaction.fromHex(postElectrum.mock.lastCall[2].rawtx, network);
    expect(signed.outs.map(output => output.value)).toEqual([50000, 40000]);
  });

  it('mid: checks every input against its hashed previous transaction using one server', async () => {
    const {review, sent} = await reviewAndSend(coinWith([PROOF]), MID);

    // Once for the review and once when the payment is rebuilt for signing.
    expect(requests('gettransaction')).toHaveLength(2);
    expect(requests('getblockinfo')).toHaveLength(0);
    expect(getMerkleRoot).not.toHaveBeenCalled();
    expect(review.params.inputs[0]).toMatchObject({verifiedTxid: true, verifiedValueSats: 100000, verifiedMerkle: false});
    expect(sent.result).toMatchObject({value: '0.0005', utxoCrossChecked: false});
  });

  it('mid: fails when the previous transaction does not hash to the listed txid', async () => {
    const other = new Transaction(network);
    other.addInput(Buffer.alloc(32), 1);
    other.addOutput(address.toOutputScript(source, network), 100000);
    parentHex = other.toHex();
    const coin = coinWith([PROOF]);

    await expect(
      txPreflight(coin, user, recipient, BigNumber('0.0005'), {network, defaultFee: coin.fee, ...MID}, 'electrum'),
    ).rejects.toThrow('does not match its expected transaction ID');
    expect(postElectrum).not.toHaveBeenCalled();
  });

  it('high: cross-checks the Merkle proof against a header from a second host', async () => {
    const coin = coinWith([PROOF, 'proof:50002:s', HEADER]);
    const {review, sent} = await reviewAndSend(coin, HIGH);

    expect(requests('gettransaction')).toHaveLength(2);
    for (const call of requests('getblockinfo')) {
      expect(call).toEqual([coin, 'getblockinfo', expect.objectContaining({height: 5}), [PROOF, 'proof:50002:s']]);
    }
    expect(review.params.inputs[0]).toMatchObject({verifiedTxid: true, verifiedMerkle: true});
    expect(review.params).toMatchObject({utxoVerified: true, utxoCrossCheckDegraded: false});
    expect(sent.result).toMatchObject({value: '0.0005', utxoCrossChecked: true});
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['only one host is configured', [PROOF]],
    ['the second host cannot be reached', [PROOF, HEADER]],
  ])('high: still sends with single-server verification when %s', async (_, endpoints) => {
    headerFrom = toSkip => {
      if (toSkip) throw new Error('No valid server found out of options provided');
      return {result: {merkle_root: 'root'}, blockHeight: 6, electrumUsed: {ip: 'proof'}};
    };

    const {review, sent} = await reviewAndSend(coinWith(endpoints), HIGH);

    // The inputs are hash-verified, but nothing claims a cross-check happened.
    expect(review.params.inputs[0]).toMatchObject({
      verifiedTxid: true,
      verifiedValueSats: 100000,
      verifiedMerkle: false,
      merkleSingleServer: true,
    });
    expect(review.params).toMatchObject({utxoVerified: false, utxoCrossCheckDegraded: true});
    expect(postElectrum).toHaveBeenCalledTimes(1);
    expect(sent.result).toMatchObject({value: '0.0005', utxoCrossChecked: false});
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('single electrum server'));
  });

  it('high: fails when the second host returns a conflicting header', async () => {
    headerFrom = toSkip => ({
      result: {merkle_root: toSkip ? 'conflicting-root' : 'root'},
      blockHeight: 6,
      electrumUsed: {ip: toSkip ? 'header' : 'proof'},
    });
    const coin = coinWith([PROOF, HEADER]);
    const settings = {network, defaultFee: coin.fee, ...HIGH};

    const review = await txPreflight(coin, user, recipient, BigNumber('0.0005'), settings, 'electrum');
    expect(review.err).toBe(true);
    expect(review.result).toContain('No spendable funds found');

    await expect(sendRawTx(coin, user, recipient, BigNumber('0.0005'), {
      ...settings, toAddress: recipient, fromAddress: source, value: '0.0005', fee: '0.0001',
    })).rejects.toThrow('No spendable funds found');

    // The conflicting answer is never replaced by the proof server's own header.
    expect(requests('getblockinfo').every(call => call[3] != null)).toBe(true);
    expect(requestPrivKey).not.toHaveBeenCalled();
    expect(postElectrum).not.toHaveBeenCalled();
  });

  it('high: fails when the only reachable server contradicts its own proof', async () => {
    headerFrom = () => ({result: {merkle_root: 'other-root'}, blockHeight: 6, electrumUsed: {ip: 'proof'}});
    const coin = coinWith([PROOF]);

    const review = await txPreflight(
      coin, user, recipient, BigNumber('0.0005'), {network, defaultFee: coin.fee, ...HIGH}, 'electrum',
    );

    expect(review.err).toBe(true);
    expect(postElectrum).not.toHaveBeenCalled();
  });
});
