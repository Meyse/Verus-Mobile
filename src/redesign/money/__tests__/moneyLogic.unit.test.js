import BigNumber from 'bignumber.js';
import {
  BAR_COUNT,
  coinTransactions,
  explorerUrl,
  fiatText,
  flatSeries,
  fundedPlaces,
  historyState,
  isBridgedFromEthereum,
  moneyTotal,
  parseTransaction,
  pendingOf,
  placesOf,
  sampleSeries,
  txDateTime,
  txSides,
  txTime,
  txidText,
} from '../moneyLogic';

const bn = n => new BigNumber(n);

describe('Total Balance', () => {
  it('adds the priced assets and is $0.00 when no asset has a price (testnet)', () => {
    expect(moneyTotal([{fiat: bn(10.5)}, {fiat: null}, {fiat: bn(2)}]).toString()).toBe('12.5');
    const none = moneyTotal([{fiat: null, crypto: bn(415)}]);
    expect(fiatText('$', none)).toBe('$0.00');
    expect(fiatText('$', null)).toBe('$0.00');
    expect(fiatText('€', bn(1234.567))).toBe('€1,234.57');
  });
});

describe('places with funds', () => {
  const coin = {id: 'VRSCTEST', proto: 'vrsc'};
  const subWallets = [
    {id: 'SUBWALLET_vrpc.RAddr1234567890abcdef.iSys', channel: 'vrpc.RAddr1234567890abcdef.iSys', name: 'RAddr...cdef'},
    {id: 'PRIVATE_WALLET', channel: 'dlight_private', name: 'Private'},
    {id: 'SUBWALLET_vrpc.iIdAddr1234567890abcd.iSys', channel: 'vrpc.iIdAddr1234567890abcd.iSys', name: 'alice@'},
  ];

  it('names each place and counts only the ones with funds', () => {
    const balances = {
      [subWallets[0].id]: {total: '300', pending: '0'},
      [subWallets[1].id]: {total: '0', pending: '1.5'},
      [subWallets[2].id]: {total: '15'},
    };
    const places = placesOf({coin, subWallets, balances});
    expect(places.map(p => [p.kind, p.title, p.sub])).toEqual([
      ['transparent', 'Transparent', 'RAddr1…0abcdef'],
      ['private', 'Private', 'Private address'],
      ['verusid', 'alice@', 'iIdAdd…890abcd'],
    ]);
    expect(fundedPlaces(places).map(p => p.kind)).toEqual(['transparent', 'verusid']);
    expect(pendingOf(subWallets, balances).toString()).toBe('1.5');
  });

  it('has no place with funds at a zero or not yet loaded balance', () => {
    const places = placesOf({coin, subWallets, balances: {[subWallets[0].id]: {total: '0'}}});
    expect(fundedPlaces(places)).toHaveLength(0);
    expect(places.filter(p => p.known)).toHaveLength(1);
  });

  it('calls the main wallet of a non-Verus coin "Address" with its own address', () => {
    const [place] = placesOf({
      coin: {id: 'ETH', proto: 'eth'},
      subWallets: [{id: 'MAIN_WALLET', channel: 'eth', name: 'Main'}],
      balances: {MAIN_WALLET: {total: '0.1'}},
      mainAddress: '0x1234567890abcdef1234',
    });
    expect(place).toMatchObject({kind: 'address', title: 'Address', sub: '0x1234…def1234'});
  });
});

describe('bridged from Ethereum', () => {
  const veth = new Set(['iVeth']);
  it('marks vETH and the currencies of the vETH chain, not Verus itself', () => {
    expect(isBridgedFromEthereum({proto: 'vrsc', id: 'iVeth', currency_id: 'iVeth', system_id: 'iVrsc', mapped_to: 'ETH'}, veth)).toBe(true);
    expect(isBridgedFromEthereum({proto: 'vrsc', id: 'iUsdc', currency_id: 'iUsdc', system_id: 'iVeth', mapped_to: 'USDC'}, veth)).toBe(true);
    expect(isBridgedFromEthereum({proto: 'vrsc', id: 'VRSC', currency_id: 'iVrsc', system_id: 'iVrsc', mapped_to: '0xabc'}, veth)).toBe(false);
    expect(isBridgedFromEthereum({proto: 'erc20', id: 'USDC', system_id: 'iVeth', mapped_to: 'x'}, veth)).toBe(false);
  });
});

describe('transactions', () => {
  it('reads the kinds of the old Overview: received, sent less fee, interest, fee', () => {
    expect(parseTransaction({type: 'received', amount: '1.5', confirmed: false, txid: 'a', timestamp: null})).toMatchObject({
      title: 'Received',
      sign: '+',
      pending: true,
    });
    const sent = parseTransaction({type: 'sent', amount: '20.0001', fee: '0.0001', address: 'bob@', txid: 'b', timestamp: 10});
    expect(sent).toMatchObject({title: 'Sent to bob@', sign: '−', pending: false});
    // The list title has the start of an address only: the row has no room for both ends.
    expect(parseTransaction({type: 'sent', amount: '1', address: 'RExamp1eBobQ5f7mnU9X4cPYRFR4cV8pL3sB', txid: 'b2'}).title).toBe('Sent to RExamp…');
    expect(sent.amount.toString()).toBe('20');
    expect(parseTransaction({type: 'self', amount: '-3', txid: 'c'})).toMatchObject({kind: 'interest', title: 'Interest', sign: '+'});
    // Electrum self-send: amount and fee are both the fee; the row shows the fee, not 0.
    const fee = parseTransaction({type: 'self', amount: '0.0001', fee: '0.0001', txid: 'd'});
    expect(fee).toMatchObject({title: 'Network fee', ticker: null});
    expect(fee.amount.toString()).toBe('0.0001');
    const gas = parseTransaction({type: 'self', amount: '0', fee: '0.002', feeCurr: 'ETH', txid: 'g'});
    expect(gas).toMatchObject({ticker: 'ETH'});
    expect(gas.amount.toString()).toBe('0.002');
    expect(parseTransaction({type: 'odd', amount: '??', txid: 'e'})).toMatchObject({title: 'Unknown transaction', sign: ''});
  });

  it('reads the details of each network: both sides, the fee, the message, the id, the status', () => {
    // Electrum payment with change: the pair [sent, received]. The change address is not a receiver.
    const pair = parseTransaction([
      {type: 'sent', amount: '10', fee: '0.0001', from: ['Rme'], to: ['Rbob', 'Rme'], txid: 'p', confirmed: true, timestamp: 5},
      {type: 'received', amount: '6.9999', from: ['Rme'], to: ['Rbob', 'Rme'], txid: 'p', confirmed: true},
    ]);
    expect(pair).toMatchObject({label: 'You sent', status: 'confirmed', from: ['Rme'], to: ['Rbob'], txid: 'p', memo: null});
    expect(pair.fee.toString()).toBe('0.0001');
    // Verus: one field with the receivers.
    expect(parseTransaction({type: 'sent', amount: '1', address: 'Ra & Rb', txid: 'v'})).toMatchObject({from: [], to: ['Ra', 'Rb'], status: null});
    // Ethereum: the sender is `src`; the fee is gas, in ETH.
    const eth = parseTransaction({type: 'received', amount: '2', src: '0xfrom', address: '0xme', fee: '0.001', feeCurr: 'ETH', confirmed: false, txid: 'e'});
    expect(eth).toMatchObject({from: ['0xfrom'], to: ['0xme'], feeTicker: 'ETH', status: 'pending'});
    // Private: the message; a network-fee row has no second fee line.
    expect(parseTransaction({type: 'received', amount: '1', memo: ' hi ', txid: 'z'}).memo).toBe(' hi ');
    expect(parseTransaction({type: 'self', amount: '0.0001', fee: '0.0001', txid: 'd'}).fee).toBeNull();
  });

  it('writes a transaction id given as decimal bytes in hex', () => {
    expect(txidText('18,52,171,0')).toBe('1234ab00');
    expect(txidText('1234ab00')).toBe('1234ab00');
    expect(txidText('18,x')).toBeNull();
    expect(txidText(null)).toBeNull();
  });

  it('names the own place for the side that the network does not give', () => {
    const place = {title: 'alice@'};
    expect(txSides({kind: 'sent', from: [], to: ['Rbob'], place})).toEqual({from: ['alice@'], to: ['Rbob'], own: 'from'});
    expect(txSides({kind: 'received', from: [], to: [], place})).toEqual({from: [], to: ['alice@'], own: 'to'});
    expect(txSides({kind: 'received', from: ['Rx'], to: ['Rme'], place})).toEqual({from: ['Rx'], to: ['Rme'], own: null});
    expect(txSides({kind: 'unknown', from: [], to: [], place: null})).toEqual({from: [], to: [], own: null});
    // Verus lists the change address with the receivers: not a receiver, unless it is the only one.
    const mine = {title: 'Transparent', address: 'Rme'};
    expect(txSides({kind: 'sent', from: [], to: ['iBob', 'Rme'], place: mine}).to).toEqual(['iBob']);
    expect(txSides({kind: 'sent', from: [], to: ['Rme'], place: mine}).to).toEqual(['Rme']);
    // coinTransactions gives each row the place of its list.
    const rows = coinTransactions([null, [{type: 'received', amount: '1', txid: 'a'}]], undefined, [{title: 'Transparent'}, place]);
    expect(rows[0].place).toBe(place);
  });

  it('links to the explorer of the chain, or to none', () => {
    const explorers = {VRSC: 'https://insight.verus.io', ETH: 'https://etherscan.io', X: 'https://x.example/'};
    expect(explorerUrl({id: 'VRSC', proto: 'vrsc'}, 'ab', explorers)).toBe('https://insight.verus.io/tx/ab');
    // A currency on Verus: the explorer of its chain.
    expect(explorerUrl({id: 'vUSDC', proto: 'vrsc'}, 'ab', explorers, 'VRSC')).toBe('https://insight.verus.io/tx/ab');
    // A token with no entry of its own: the explorer of its network.
    expect(explorerUrl({id: '0xtoken', proto: 'erc20', network: 'homestead'}, 'ab', explorers)).toBe('https://etherscan.io/tx/ab');
    expect(explorerUrl({id: 'X', proto: 'btc'}, 'ab', explorers)).toBe('https://x.example/tx/ab');
    expect(explorerUrl({id: 'NEW', proto: 'vrsc'}, 'ab', explorers)).toBeNull();
    expect(explorerUrl({id: 'VRSC', proto: 'vrsc'}, null, explorers)).toBeNull();
  });

  it('merges the sub-wallet lists newest first, pending on top, one row per address', () => {
    const tx = (txid, timestamp, type = 'received') => ({txid, timestamp, type, amount: '5'});
    // 'new' paid 5 to each of two own addresses: two rows, 10 in all.
    const rows = coinTransactions([[tx('old', 100), tx('new', 300)], null, [tx('new', 300), tx('mid', 200), tx('mem', null)]]);
    expect(rows.map(r => r.key.split(':')[1])).toEqual(['mem', 'new', 'new', 'mid', 'old']);
    expect(new Set(rows.map(r => r.key)).size).toBe(rows.length);
    expect(coinTransactions([[], null])).toEqual([]);
  });

  it('says "No transactions yet" only when every list loaded empty', () => {
    expect(historyState([[], []], [false, false])).toBe('empty');
    expect(historyState([[], null], [false, true])).toBe('error');
    expect(historyState([[], null], [false, false])).toBe('loading');
    expect(historyState([null, [{}]], [true, false])).toBe('rows');
  });

  it('writes the full date and time for the details', () => {
    expect(txDateTime(new Date(2026, 11, 2, 9, 5).getTime() / 1000)).toBe('2 Dec 2026, 09:05');
    expect(txDateTime(null)).toBeNull();
  });

  it('writes the time as the mockup does', () => {
    const now = new Date(2026, 11, 9, 23, 0);
    const at = d => d.getTime() / 1000;
    expect(txTime(at(new Date(2026, 11, 9, 10, 42)), now)).toBe('Today, 10:42');
    expect(txTime(at(new Date(2026, 11, 8, 9, 0)), now)).toBe('Yesterday');
    expect(txTime(at(new Date(2026, 10, 2, 9, 0)), now)).toBe('Mon, 2 Nov');
    expect(txTime(null, now)).toBeNull();
  });
});

describe('chart', () => {
  it('is flat with no scrub values unless the sample preview draws it', () => {
    const flat = flatSeries();
    expect(flat.values).toBeNull();
    expect(new Set(flat.heights).size).toBe(1);
    const sample = sampleSeries('1W', 185.27);
    expect(sample.heights).toHaveLength(BAR_COUNT);
    expect(sample.values[BAR_COUNT - 1]).toBeCloseTo(185.27);
  });
});
