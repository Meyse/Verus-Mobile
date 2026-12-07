import axios from 'axios';
import {networks, Transaction} from 'bitgo-utxo-lib';
import {URL} from 'url';
import store from '../../../../store/index';
import {getUnspentFormatted} from '../../../api/channels/electrum/callCreators';
import {getParsedTransactionId} from '../../../api/channels/electrum/transactionId';
import {
  gotten_blocks,
  gotten_utxos,
  merkle_roots,
  unspent_utxos,
} from '../../../../../__mocks__/react-native-fetch/mocked_results/blockchain_data';

jest.mock('axios', () => ({create: jest.fn(() => ({})), get: jest.fn()}));
jest.mock('../../../../actions/actionCreators', () => ({}));
jest.mock('../../../api/channels/electrum/proxyServers', () => ({
  httpsEnabled: true,
  proxyServers: ['proxy.example'],
}));
jest.mock('../../../../store/index', () => ({getState: jest.fn()}));

const coin = {
  id: 'VRSC',
  electrum_endpoints: ['proof.example:50001:t', 'header.example:50001:t'],
};
const wallet = {
  keys: {VRSC: {electrum: {addresses: ['RY7eX5Pm2vJV9SXh2CMC1higVYzLrUeukD']}}},
};
const recorded = unspent_utxos[0];

// Seed normal server discovery with known live endpoints. The transport still
// selects the Electrum host, constructs the request and parses each response.
beforeEach(() => {
  jest.clearAllMocks();
  const endpoints = ['proxy.example', ...coin.electrum_endpoints];
  store.getState.mockReturnValue({
    headers: {headers: {}},
    electrum: {
      goodServers: Object.fromEntries(endpoints.map(host => [
        host, {goodServer: host, testResult: {result: recorded.height + 1}},
      ])),
      badServers: {},
      serverVersions: Object.fromEntries(coin.electrum_endpoints.map(host => [host, 1])),
    },
  });
});

it('authenticates 1,500 outputs with one raw request per funding transaction', async () => {
  const parent = Transaction.fromHex(gotten_utxos[recorded.tx_hash], networks.vrsc);
  const output = parent.outs[recorded.tx_pos];
  const parents = new Map();
  const unspent = [];

  // Use distinct outpoints with a deliberately incorrect index value.
  parent.outs = Array(15).fill(output);
  for (let index = 0; index < 100; index++) {
    parent.locktime = index;
    const txid = getParsedTransactionId(parent);
    parents.set(txid, parent.toHex());

    parent.outs.forEach((_, vout) => {
      unspent.push({...recorded, tx_hash: txid, tx_pos: vout, value: 1});
    });
  }

  axios.get.mockImplementation(async url => {
    const {pathname, searchParams} = new URL(url);
    if (pathname === '/api/listunspent') return {data: {result: unspent}};
    if (pathname === '/api/gettransaction') {
      return {data: {result: parents.get(searchParams.get('txid'))}};
    }
    throw new Error('Unexpected request: ' + pathname);
  });

  const {utxoList} = await getUnspentFormatted(coin, wallet, false);
  expect(utxoList).toHaveLength(1500);
  expect(utxoList.every(utxo =>
    utxo.verifiedTxid &&
    !utxo.verifiedMerkle &&
    utxo.amountSats === output.value &&
    utxo.reportedValueSats === 1,
  )).toBe(true);
  expect(axios.get).toHaveBeenCalledTimes(parents.size + 1);
});

it('matches a recorded Merkle proof to a header served by a different host', async () => {
  const requests = [];
  axios.get.mockImplementation(async url => {
    const {pathname, searchParams} = new URL(url);
    requests.push([pathname, searchParams.get('ip')]);
    const txid = searchParams.get('txid');
    const height = searchParams.get('height');
    const replies = {
      '/api/listunspent': [recorded],
      '/api/gettransaction': gotten_utxos[txid],
      '/api/getmerkle': merkle_roots[txid + '-' + height],
      '/api/getblockinfo': gotten_blocks[height],
    };
    return {data: {result: replies[pathname]}};
  });

  const {utxoList} = await getUnspentFormatted(coin, wallet, true);
  expect(utxoList).toHaveLength(1);
  expect(utxoList[0]).toMatchObject({
    amountSats: recorded.value,
    verifiedTxid: true,
    verifiedMerkle: true,
    merkleRoot: gotten_blocks[recorded.height].merkle_root,
  });
  expect(requests.slice(-2)).toEqual([
    ['/api/getmerkle', 'proof.example'],
    ['/api/getblockinfo', 'header.example'],
  ]);
});
