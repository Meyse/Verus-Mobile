import {withPendingPayment} from '../../asyncStore/pendingPayments';
import {modifyServiceStoredDataForUser} from '../../../actions/actions/services/dispatchers/services';

let mockState;
let records;

jest.mock('../../../store', () => ({getState: () => mockState}));
jest.mock('../../../actions/actions/services/dispatchers/services', () => ({
  modifyServiceStoredDataForUser: jest.fn(),
}));

const wallet = 'vrpc.network.address';
const receipt = {rawTx: 'abcd', txid: 'payment-a'};
const run = operation => withPendingPayment('alice', wallet, operation);
const read = account => withPendingPayment(account, wallet, journal => journal.read());

beforeEach(() => {
  records = {};
  mockState = {authentication: {activeAccount: {accountHash: 'alice'}, sessionEpoch: 1}};

  // The actual encrypted storage handles serialization and atomic profile writes.
  modifyServiceStoredDataForUser.mockReset().mockImplementation(async (change, service, account) => {
    const key = JSON.stringify([service, account]);
    records[key] = await change(records[key] ?? {});
    return records[key];
  });
});

it('allows status updates for the same signed bytes and clears only the matching receipt', async () => {
  await run(journal => journal.save(receipt));
  await run(journal => journal.save({...receipt, submitted: true}));
  await expect(run(journal => journal.save({...receipt, rawTx: 'different'}))).rejects.toThrow('previous payment');
  await expect(run(journal => journal.save({...receipt, txid: 'different'}))).rejects.toThrow('previous payment');
  await expect(run(journal => journal.clear('different'))).rejects.toThrow('saved payment changed');
  await expect(read('alice')).resolves.toEqual({...receipt, submitted: true});

  await run(journal => journal.clear(receipt.txid));
  await expect(read('alice')).resolves.toBeNull();
});

it('rejects concurrent confirmation while allowing another wallet to operate', async () => {
  let finish;
  const first = run(() => new Promise(resolve => { finish = resolve; }));

  await expect(run(() => {})).rejects.toMatchObject({code: 'PAYMENT_IN_PROGRESS'});
  await withPendingPayment('alice', 'electrum.BTC.other-address', journal => journal.save(receipt));
  finish();
  await first;

  await expect(run(journal => journal.read())).resolves.toBeNull();
});

it('stops a new payment when its stored receipt is incomplete', async () => {
  records[JSON.stringify(['pending_payments', 'alice'])] = {[wallet]: null};
  await expect(run(journal => journal.save(receipt))).rejects.toThrow('Unable to read saved payments');
});

it('retains the lock only for the operation and checks the session again before handoff', async () => {
  modifyServiceStoredDataForUser.mockRejectedValueOnce(new Error('Disk unavailable'));
  await expect(run(journal => journal.save(receipt))).rejects.toThrow('Disk unavailable');

  await expect(run(async journal => {
    await journal.save(receipt);
    mockState.authentication.sessionEpoch++;
    journal.assertCurrent();
  })).rejects.toMatchObject({code: 'SESSION_CHANGED'});

  mockState.authentication.activeAccount = {accountHash: 'bob'};
  await expect(read('alice')).rejects.toMatchObject({code: 'SESSION_CHANGED'});
  await expect(read('bob')).resolves.toBeNull();

  mockState.authentication.activeAccount = {accountHash: 'alice'};
  await expect(read('alice')).resolves.toEqual(receipt);
});
