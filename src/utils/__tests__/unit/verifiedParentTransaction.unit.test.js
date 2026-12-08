// Real scripts and transactions: RPC responses are the only mocked boundary.
import {ECPair, Transaction, TransactionBuilder, address, crypto as bcrypto, networks} from '@bitgo/utxo-lib';
import {VerusIdInterface} from 'verusid-ts-client';
import {BigNumber as BN, DEST_PKH, EVALS, KeyID, SmartTransactionScript, TransferDestination,
  TxDestination, fromBase58Check, nameAndParentAddrToIAddr} from 'verus-typescript-primitives';
import {decodeVerifiedTransaction, readIdentityFunds} from '../../identityManagement/identityFunds';
import {getFundingPrevouts, getVerifiedFundingUtxos} from '../../api/channels/vrpc/requests/getAddressUtxos';
import {hashTransactionId, readShieldedParentTransaction} from '../../vrpc/verifiedParentTransaction';
import VrpcProvider from '../../vrpc/vrpcInterface';

jest.mock('../../vrpc/vrpcInterface', () => ({
  __esModule: true,
  default: {getEndpoint: jest.fn()},
}));

const SYSTEM = nameAndParentAddrToIAddr('VRSCTEST');
const TOKEN = nameAndParentAddrToIAddr('token', SYSTEM);
const KEY = ECPair.fromPrivateKeyBuffer(Buffer.alloc(32, 31), networks.verus);
const SOURCE = KEY.getAddress();
const OTHER = ECPair.fromPrivateKeyBuffer(Buffer.alloc(32, 32), networks.verus).getAddress();
const UNVERIFIED = 'Unable to verify funding transaction.';
const MISMATCH = 'Funding transaction does not match its output.';

const p2pkh = (owner = SOURCE) => address.toOutputScript(owner, networks.verus);
const smart = (currencies, owner = SOURCE) => Transaction.fromHex(
  VerusIdInterface.createUnfundedCurrencyTransferTransaction(SYSTEM, [{
    currencies,
    address: new TransferDestination({type: DEST_PKH, destinationBytes: fromBase58Check(owner).hash}),
  }], 120),
  networks.verus,
).outs[0];
const edit = (output, mutate) => {
  const parsed = new SmartTransactionScript();
  parsed.fromBuffer(output.script);
  mutate(parsed);
  return {...output, script: parsed.toBuffer()};
};
const stakeguard = () => edit({...smart({[TOKEN]: '50'}), value: 70000}, parsed => {
  parsed.paramsOptCC.evalCode = new BN(EVALS.EVAL_STAKEGUARD);
});
const shared = () => edit(smart({[TOKEN]: '50'}), parsed => {
  parsed.paramsOptCC.n = new BN(2);
  parsed.paramsOptCC.destinations.push(new TxDestination(new KeyID(fromBase58Check(OTHER).hash)));
});

const transparent = outputs => {
  const builder = new TransactionBuilder(networks.verus);
  builder.setVersion(4);
  builder.setVersionGroupId(0x892f2085);
  builder.setExpiryHeight(120);
  builder.addInput(Buffer.alloc(32, 44), 0);
  for (const output of outputs) builder.addOutput(output.script, output.value);

  return builder.buildIncomplete();
};

const idOf = hex => Buffer.from(bcrypto.hash256(Buffer.from(hex, 'hex'))).reverse().toString('hex');
const record = (size, fill) => Buffer.alloc(size, fill).toString('hex');
// Replace the empty shielded tail (value balance and three zero counts) of a transparent transaction.
const withTail = (tx, tail) => {
  const hex = tx.toHex();
  expect(hex.endsWith('00'.repeat(11))).toBe(true);
  const shielded = hex.slice(0, -22) + tail;

  return {hex: shielded, txid: idOf(shielded)};
};
const shieldedOutputTail = () =>
  '00e1f505000000ff' + '00' + '01' + record(948, 7) + '00' + record(64, 9);
const shieldedSpendTail = () =>
  '00e1f50500000000' + '02' + record(384, 3) + record(384, 4) + '01' + record(948, 7) + '00' + record(64, 9);
const joinSplitTail = () =>
  '0000000000000000' + '00' + '00' + '01' + record(1698, 5) + record(96, 6);

const serve = transactions => {
  const getRawTransaction = jest.fn(async txid => (
    transactions[txid] ? {result: transactions[txid]} : {error: {message: 'Unknown transaction'}}
  ));
  VrpcProvider.getEndpoint.mockReturnValue({
    requestMany: async requests => Promise.all(requests.map(request => getRawTransaction(...request.getParams()))),
  });

  return getRawTransaction;
};
const candidate = (txid, outputIndex = 0) => ({
  txid, outputIndex, satoshis: 1, script: '00', isspendable: true, currencyvalues: {[TOKEN]: '999'},
});

describe('verified parent transactions', () => {
  const outputs = [{script: p2pkh(), value: 123456789}, smart({[TOKEN]: '50'})];

  it('uses the same transaction id as the transaction library', () => {
    const tx = transparent(outputs);

    expect(hashTransactionId(tx.toBuffer())).toBe(tx.getId());
  });

  it('decodes a fully transparent parent with the transaction library as before', () => {
    const tx = transparent(outputs);
    const decoded = decodeVerifiedTransaction(tx.getId(), {result: tx.toHex()});

    expect(decoded).toBeInstanceOf(Transaction);
    expect(decoded.toHex()).toBe(tx.toHex());
    expect(decodeVerifiedTransaction(tx.getId(), {result: {hex: tx.toHex().toUpperCase()}}).getId()).toBe(tx.getId());
    expect(() => decodeVerifiedTransaction(Buffer.alloc(32, 1).toString('hex'), {result: tx.toHex()}))
      .toThrow(MISMATCH);
  });

  it.each([
    ['a shielded output and value balance', shieldedOutputTail],
    ['shielded spends', shieldedSpendTail],
    ['a JoinSplit', joinSplitTail],
  ])('reads the transparent outputs of a parent with %s', (_name, tail) => {
    const tx = transparent(outputs);
    const {hex, txid} = withTail(tx, tail());
    expect(() => Transaction.fromHex(hex, networks.verus)).toThrow();

    const decoded = decodeVerifiedTransaction(txid, {result: hex});

    expect(decoded.getId()).toBe(txid);
    expect(decoded.toHex()).toBe(hex);
    expect(decoded.locktime).toBe(tx.locktime);
    expect(decoded.expiryHeight).toBe(120);
    expect(decoded.ins.map(input => [input.hash.toString('hex'), input.index]))
      .toEqual(tx.ins.map(input => [input.hash.toString('hex'), input.index]));
    expect(decoded.outs.map(output => [output.value, output.script.toString('hex')]))
      .toEqual(tx.outs.map(output => [output.value, output.script.toString('hex')]));
    expect(decodeVerifiedTransaction(txid, {result: {hex: hex.toUpperCase()}}).outs[0].value).toBe(123456789);
  });

  it('rejects shielded bytes that do not hash to the requested transaction', () => {
    const {hex, txid} = withTail(transparent(outputs), shieldedOutputTail());
    const other = withTail(transparent([{script: p2pkh(OTHER), value: 123456789}]), shieldedOutputTail());
    const flipped = hex.slice(0, -2) + '0a';

    expect(() => decodeVerifiedTransaction(other.txid, {result: hex})).toThrow(MISMATCH);
    expect(() => decodeVerifiedTransaction(txid, {result: other.hex})).toThrow(MISMATCH);
    expect(() => decodeVerifiedTransaction(txid, {result: flipped})).toThrow(MISMATCH);
    expect(() => decodeVerifiedTransaction(txid, {result: hex.slice(0, -2)})).toThrow(MISMATCH);
  });

  it('rejects malformed shielded transactions even when the id matches their bytes', () => {
    const tx = transparent(outputs);
    const good = withTail(tx, shieldedOutputTail()).hex;
    const rejected = hex => expect(() => decodeVerifiedTransaction(idOf(hex), {result: hex})).toThrow(UNVERIFIED);
    const prefix = tx.toHex().slice(0, -22);

    // Truncated or extended tails.
    rejected(good.slice(0, -2));
    rejected(good + '00');
    rejected(good.slice(0, 200));
    rejected(good.slice(0, 16));
    // A shielded record without its binding signature, and a count that overruns the bytes.
    rejected(prefix + '00e1f50500000000' + '00' + '01' + record(948, 7) + '00');
    rejected(prefix + '00e1f50500000000' + '00' + 'fe00000001' + record(948, 7) + '00' + record(64, 9));
    rejected(prefix + '00e1f50500000000' + '00' + 'ff0100000000000000' + record(948, 7) + '00' + record(64, 9));
    // A count that is not minimally encoded.
    rejected(prefix + '00e1f50500000000' + '00' + 'fd0100' + record(948, 7) + '00' + record(64, 9));
    // Unknown transaction formats are never interpreted.
    rejected('05000080' + good.slice(8));
    rejected(good.slice(0, 8) + '00000000' + good.slice(16));
    // Input and output counts beyond the available bytes.
    rejected(good.slice(0, 16) + 'fdffff' + good.slice(18));

    for (const hex of ['', 'nothex', good.slice(1), `${good}0`]) {
      expect(() => decodeVerifiedTransaction(idOf(good), {result: hex})).toThrow(UNVERIFIED);
    }
    expect(() => readShieldedParentTransaction(idOf(good), undefined)).toThrow(UNVERIFIED);
  });

  it('rejects an output amount that cannot be represented exactly', () => {
    const tx = transparent([{script: p2pkh(), value: 1}]);
    const safe = withTail(tx, shieldedOutputTail()).hex;
    const marker = '0100000000000000' + '19' + p2pkh().toString('hex');
    expect(safe.split(marker)).toHaveLength(2);

    const maximum = safe.replace(marker, 'ffffffffffff1f00' + marker.slice(16));
    const excessive = safe.replace(marker, '0000000000002000' + marker.slice(16));

    expect(decodeVerifiedTransaction(idOf(maximum), {result: maximum}).outs[0].value).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => decodeVerifiedTransaction(idOf(excessive), {result: excessive})).toThrow(UNVERIFIED);
  });
});

describe('funding inputs with shielded parents', () => {
  const tx = transparent([{script: p2pkh(), value: 123456789}, smart({[TOKEN]: '50'})]);

  it('binds selected inputs to the transparent outputs of a shielded parent', async () => {
    const {hex, txid} = withTail(tx, shieldedOutputTail());
    const getRawTransaction = serve({[txid]: hex});

    const prevouts = await getFundingPrevouts(SYSTEM, [candidate(txid, 0), candidate(txid, 1)]);
    expect(prevouts.map(input => [input.satoshis, input.script]))
      .toEqual(tx.outs.map(output => [output.value, output.script.toString('hex')]));
    expect(getRawTransaction).toHaveBeenCalledTimes(1);

    const verified = await getVerifiedFundingUtxos(SYSTEM, [candidate(txid, 0), candidate(txid, 1)], SOURCE);
    expect(verified.map(input => input.currencyvalues)).toEqual([{}, {[TOKEN]: '0.0000005'}]);
    expect(verified.every(input => input.address === SOURCE)).toBe(true);

    await expect(getFundingPrevouts(SYSTEM, [candidate(txid, 2)])).rejects.toThrow(/Missing funding output/);
  });

  it('rejects a shielded parent substituted by the server', async () => {
    const {txid} = withTail(tx, shieldedOutputTail());
    const forged = withTail(transparent([{script: p2pkh(), value: 987654321}]), shieldedOutputTail());
    serve({[txid]: forged.hex});

    await expect(getVerifiedFundingUtxos(SYSTEM, [candidate(txid)], SOURCE)).rejects.toThrow(MISMATCH);
    await expect(getVerifiedFundingUtxos(SYSTEM, [candidate(txid)], SOURCE, {anySpendableOutput: true}))
      .rejects.toThrow(MISMATCH);
  });

  it('counts identity funds received from a shielded transaction', async () => {
    const subject = {address: SOURCE, txid: Buffer.alloc(32, 5).toString('hex'), vout: 0};
    const {hex, txid} = withTail(tx, shieldedOutputTail());
    const endpoint = {
      getAddressMempool: jest.fn().mockResolvedValue({result: []}),
      getAddressUtxos: jest.fn().mockResolvedValue({result: [
        {txid, outputIndex: 0, height: 10, isspendable: true},
        {txid, outputIndex: 1, height: 10, isspendable: true},
      ]}),
      getRawTransaction: jest.fn().mockResolvedValue({result: hex}),
    };

    const funds = await readIdentityFunds({endpoint, systemId: SYSTEM, subject, call: task => task()});

    expect(funds.balances.get(SYSTEM).toFixed()).toBe('123456789');
    expect(funds.balances.get(TOKEN).toFixed()).toBe('50');
    expect(funds.utxos.map(input => input.script)).toEqual(tx.outs.map(output => output.script.toString('hex')));
  });
});

describe('ordinary send inputs', () => {
  const PLAIN = {anySpendableOutput: true};
  const p2pk = {
    script: Buffer.concat([Buffer.from([33]), KEY.getPublicKeyBuffer(), Buffer.from([0xac])]),
    value: 40000,
  };
  const parent = transparent([stakeguard(), shared(), p2pk, {script: p2pkh(), value: 60000}, smart({[TOKEN]: '9'})]);
  const candidates = () => parent.outs.map((_, index) => candidate(parent.getId(), index));

  beforeEach(() => serve({[parent.getId()]: parent.toHex()}));

  it('accepts stake guard and multiple-destination inputs with their on-chain amounts', async () => {
    const verified = await getVerifiedFundingUtxos(SYSTEM, candidates(), SOURCE, PLAIN);

    expect(verified.map(input => [input.satoshis, input.script]))
      .toEqual(parent.outs.map(output => [output.value, output.script.toString('hex')]));
    expect(verified.map(input => input.currencyvalues))
      .toEqual([{}, {[TOKEN]: '0.0000005'}, {}, {}, {[TOKEN]: '0.00000009'}]);
    expect(verified.every(input => input.address === SOURCE)).toBe(true);
  });

  it('keeps the strict single-owner rules for identity funding', async () => {
    const [guarded, multiple, ...simple] = candidates();

    await expect(getVerifiedFundingUtxos(SYSTEM, [guarded], SOURCE)).rejects.toThrow(/unsupported output type/);
    await expect(getVerifiedFundingUtxos(SYSTEM, [multiple], SOURCE)).rejects.toThrow(/unsupported signing conditions/);
    await expect(getVerifiedFundingUtxos(SYSTEM, [guarded], SOURCE, {})).rejects.toThrow(/unsupported output type/);
    await expect(getVerifiedFundingUtxos(SYSTEM, [guarded], SOURCE, {anySpendableOutput: 1}))
      .rejects.toThrow(/unsupported output type/);

    const strict = await getVerifiedFundingUtxos(SYSTEM, simple, SOURCE);
    const plain = await getVerifiedFundingUtxos(SYSTEM, simple, SOURCE, PLAIN);
    expect(plain).toEqual(strict);
  });

  it('still binds every ordinary input to the payer and to supported scripts', async () => {
    const foreign = transparent([
      {script: p2pkh(OTHER), value: 60000},
      smart({[TOKEN]: '9'}, OTHER),
      {script: Buffer.from('a914' + '11'.repeat(20) + '87', 'hex'), value: 5},
    ]);
    serve({[foreign.getId()]: foreign.toHex()});
    const at = index => [candidate(foreign.getId(), index)];

    await expect(getVerifiedFundingUtxos(SYSTEM, at(0), SOURCE, PLAIN)).rejects.toThrow(/destination/);
    await expect(getVerifiedFundingUtxos(SYSTEM, at(1), SOURCE, PLAIN)).rejects.toThrow(/destination/);
    await expect(getVerifiedFundingUtxos(SYSTEM, at(2), SOURCE, PLAIN)).rejects.toThrow(/Unsupported output type/);
    await expect(getVerifiedFundingUtxos(SYSTEM, at(0), OTHER, PLAIN)).resolves.toHaveLength(1);
  });
});
