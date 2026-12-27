// The private wallet of the open profile during a delete, a testnet switch, a cancelled or failed
// profile switch, and an unlock prompt for the profile that is already open. The account code, the
// dlight code, the info refresh and the reducers are real; the native light wallet bridge, the
// keychain and the storage are mocked at their boundary.
const mockDispatch = jest.fn();
const mockGetState = jest.fn();
const mockValidateLogin = jest.fn();
const mockInitSession = jest.fn();
const mockRemoveSessionCredential = jest.fn();
const mockClearChainLifecycle = jest.fn();
const mockCoinManagerMap = {initializers: {}, closers: {}};
const mockNative = {
  initializeWallet: jest.fn(),
  openWallet: jest.fn(),
  closeWallet: jest.fn(),
  eraseWallet: jest.fn(),
  rescanWallet: jest.fn(),
  getAddresses: jest.fn(),
};
const mockOtherChannel = {init: jest.fn(), close: jest.fn()};
const mockSeedOf = accountHash => `test seed of ${accountHash}`;

jest.mock('../../../store', () => ({
  __esModule: true,
  default: {dispatch: mockDispatch, getState: mockGetState},
}));
jest.mock('../../../store/index', () => ({
  __esModule: true,
  default: {dispatch: mockDispatch, getState: mockGetState},
}));
jest.mock('../../api/channels/dlight/callCreators', () => mockNative);
jest.mock('../../keys', () => ({isDlightSpendingKey: jest.fn(() => false)}));
jest.mock('../../auth/authBox', () => ({
  initSession: mockInitSession,
  requestSeeds: jest.fn(async () => ({
    dlight_private: mockSeedOf(mockGetState().authentication.activeAccount.accountHash),
  })),
}));
jest.mock('../../keychain/keychain', () => ({
  removeSessionCredential: mockRemoveSessionCredential,
}));
jest.mock(
  '../../../actions/actions/channels/dlight/dispatchers/AlertManager',
  () => ({blockchainQuitError: jest.fn(async () => false)}),
);
jest.mock('../../../actions/actionDispatchers', () => ({}));
jest.mock('../../../actions/actionCreators', () => ({
  signIntoAuthenticatedAccount: jest.fn(() => ({type: 'SIGN_IN_USER'})),
  signOut: jest.fn(meta => ({type: 'SIGN_OUT', ...(meta ? {meta} : {})})),
}));
jest.mock('../../../actions/actions/coins/Coins', () => ({
  COIN_MANAGER_MAP: mockCoinManagerMap,
  fetchActiveCoins: jest.fn(async () => ({type: 'SET_COIN_LIST', activeCoinList: []})),
  setUserCoins: jest.fn(),
}));
jest.mock('../../../actions/actions/intervals/dispatchers/lifecycleManager', () => ({
  activateChainLifecycle: jest.fn(),
  activateServiceLifecycle: jest.fn(),
  captureLifecycleTimers: jest.fn(() => ({coinUpdateIntervals: {}, serviceUpdateIntervals: {}})),
  clearChainLifecycle: mockClearChainLifecycle,
  clearServiceIntervals: jest.fn(),
}));
jest.mock('../../../actions/actions/personal/dispatchers/personal', () => ({
  initPersonalDataForUser: jest.fn(async () => ({})),
}));
jest.mock('../../../actions/actions/services/creators/services', () => ({
  setServiceStored: jest.fn(data => ({type: 'SET_SERVICE_STORED_DATA', payload: {data}})),
}));
jest.mock('../../../actions/actions/services/dispatchers/services', () => ({
  resetServices: jest.fn(async () => {}),
}));
jest.mock('../../../actions/actions/UserData', () => ({
  fetchUsers: jest.fn(async () => ({
    type: 'SET_ACCOUNTS',
    payload: {accounts: mockGetState().authentication.accounts},
  })),
  validateLogin: mockValidateLogin,
}));
jest.mock('../../../actions/actions/WalletSettings', () => ({
  initSettings: jest.fn(async () => ({type: 'SET_ALL_SETTINGS'})),
  saveGeneralSettings: jest.fn(async () => ({type: 'SET_GENERAL_SETTINGS'})),
}));
jest.mock('../../../../env/index', () => ({DISABLED_CHANNELS: []}));
jest.mock('../../api/channels/general/addressBlocklist/getAddressBlocklist', () => ({
  getAddressBlocklistFromServer: jest.fn(async () => []),
}));
jest.mock('../../asyncStore/serviceStoredDataStorage', () => ({
  loadServiceStoredDataForUser: jest.fn(async () => ({})),
}));
// The info refresh needs only its private wallet recovery here.
['UpdateInfo', 'UpdateBalances', 'UpdateTransactions', 'UpdateFiatPrices', 'UpdateConversionPaths',
  'UpdateWithdrawDestinations', 'UpdateDepositSources', 'UpdatePendingDeposits',
  'UpdateLinkedIdentities'].forEach(name =>
  jest.doMock(`../../../actions/actions/wallet/dispatchers/${name}`, () => ({
    updateInfo: jest.fn(async () => true),
  })));
jest.mock('../../vrpc/vrpcRefresh', () => ({createVrpcRefresh: () => ({execute: async () => {}})}));

const {
  getAddressBlocklistFromServer,
} = require('../../api/channels/general/addressBlocklist/getAddressBlocklist');
const {setUserCoins} = require('../../../actions/actions/coins/Coins');
const {
  clearActiveAccountLifecycles,
  initializeAccountData,
  refreshAccountData,
} = require('../../../actions/actions/account/dispatchers/account');
const {
  closeDlightWallet,
  initDlightWallet,
} = require('../../../actions/actions/channels/dlight/dispatchers/LightWalletReduxManager');
const {conditionallyUpdateWallet} = require('../../../actions/actions/wallet/dispatchers/WalletUpdates');
const {API_GET_INFO, INIT_DLIGHT_PRIVATE_ERRORS} = require('../../constants/intervalConstants');
const {
  ERROR_DLIGHT_INIT,
  INIT_DLIGHT_CHANNEL_FINISH,
  INIT_DLIGHT_CHANNEL_START,
} = require('../../constants/storeType');
const {errors} = require('../../../reducers/errors');
const {channelStore_dlight_private} = require('../../../reducers/channelStores/dlight');
const {authentication} = require('../../../reducers/authentication');
const {shouldRejectSessionAction} = require('../../../reducers/sessionScope');

const coin = {
  id: 'VRSC',
  proto: 'vrsc',
  dlight_endpoints: ['lightwallet.example:443'],
  compatible_channels: ['dlight_private', 'other_channel'],
  users: ['alice', 'bob'],
};
const profile = (id, accountHash) => ({
  id,
  accountHash,
  keys: {VRSC: {dlight_private: {}}},
  seeds: {dlight_private: `stored ${accountHash}`},
});
const accountA = profile('alice', 'account-a');
const accountB = profile('bob', 'account-b');

let state;

// Runs an operation while fake time moves on, so the 30 s teardown timeouts can fire.
const withTime = async operation => {
  let done = false;
  let outcome;
  operation.then(
    value => { done = true; outcome = {value}; },
    error => { done = true; outcome = {error}; },
  );
  for (let i = 0; i < 200 && !done; i++) await jest.advanceTimersByTimeAsync(1000);
  if (!done) throw new Error('the operation did not settle in 200 s');
  if (outcome.error) throw outcome.error;
  return outcome.value;
};

const login = account => withTime(initializeAccountData(account, 'pw', () => {}, false));
const switchTo = account =>
  withTime(refreshAccountData(account.accountHash, 'pw', undefined, false));
// As the sign-out saga: the session ends, the account closes, then its state goes.
const lock = async () => {
  mockDispatch({type: 'SIGN_OUT'});
  await withTime(clearActiveAccountLifecycles()).catch(() => {});
  mockDispatch({type: 'SIGN_OUT_COMPLETE'});
};
const deleteA = () =>
  clearActiveAccountLifecycles({account: accountA, clearDb: true}, mockSeedOf('account-a'));
const infoRefresh = () => conditionallyUpdateWallet(state, mockDispatch, 'VRSC', API_GET_INFO);

const cardOpen = () => state.channelStore_dlight_private.openCoinChannels.VRSC === true;
const initError = () => state.errors[INIT_DLIGHT_PRIVATE_ERRORS].VRSC;
const nativeStarts = () =>
  [...mockNative.initializeWallet.mock.calls, ...mockNative.openWallet.mock.calls]
    .map(call => call[2]);
const loginWithInitError = async () => {
  mockNative.initializeWallet.mockRejectedValueOnce(new Error('init failed'));
  await login(accountA);
  expect(initError()).toBeTruthy();
  mockNative.initializeWallet.mockClear();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  // The dlight lifecycle state lives on the global object (it survives Fast Refresh): start each test clean.
  Object.values(global[Symbol.for('verus.mobile.dlightLifecycleCoordinator.v1')])
    .forEach(entry => entry.clear());
  state = {
    authentication: {
      ...authentication(undefined, {type: 'init'}),
      activeAccount: null,
      accounts: [accountA, accountB],
    },
    settings: {generalWalletSettings: {}},
    coins: {activeCoinList: [coin], activeCoinsForUser: [coin]},
    channelStore_dlight_private: channelStore_dlight_private(undefined, {type: 'init'}),
    errors: errors(undefined, {type: 'init'}),
    updates: {coinUpdateTracker: {VRSC: {[API_GET_INFO]: {
      channels: ['dlight_private'], needs_update: false,
    }}}},
  };
  mockGetState.mockImplementation(() => state);
  mockDispatch.mockImplementation(action => {
    if (shouldRejectSessionAction(state, action)) return action;
    state = {
      ...state,
      authentication: authentication(state.authentication, action),
      errors: errors(state.errors, action),
      channelStore_dlight_private:
        channelStore_dlight_private(state.channelStore_dlight_private, action),
    };
    // The dlight saga finishes a started channel.
    if (action.type === INIT_DLIGHT_CHANNEL_START) {
      mockDispatch({...action, type: INIT_DLIGHT_CHANNEL_FINISH});
    }
    return action;
  });
  mockValidateLogin.mockReset().mockImplementation(async account => ({
    type: 'AUTHENTICATE_USER',
    activeAccount: account,
  }));
  mockInitSession.mockReset().mockImplementation(async password => `session:${password}`);
  mockRemoveSessionCredential.mockReset().mockResolvedValue(undefined);
  setUserCoins.mockReturnValue({type: 'SET_USER_COINS', payload: {activeCoinsForUser: [coin]}});
  mockNative.initializeWallet.mockReset().mockResolvedValue({result: true});
  mockNative.openWallet.mockReset().mockResolvedValue({result: true});
  mockNative.closeWallet.mockReset().mockResolvedValue(undefined);
  mockNative.eraseWallet.mockReset().mockResolvedValue(true);
  mockNative.getAddresses.mockReset().mockResolvedValue({result: 'zs-test'});
  mockOtherChannel.init.mockReset().mockResolvedValue(undefined);
  mockOtherChannel.close.mockReset().mockResolvedValue(undefined);
  mockCoinManagerMap.initializers.dlight_private = initDlightWallet;
  mockCoinManagerMap.closers.dlight_private = closeDlightWallet;
  mockCoinManagerMap.initializers.other_channel = mockOtherChannel.init;
  mockCoinManagerMap.closers.other_channel = mockOtherChannel.close;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  console.warn.mockRestore();
});

describe('a delete or a strict testnet switch of a profile with a private wallet start error', () => {
  const slowOtherChannel = () => mockOtherChannel.close.mockImplementationOnce(
    () => new Promise(resolve => setTimeout(resolve, 3000)),
  );

  it('an info refresh does not reopen the erased wallet while another channel closes', async () => {
    await loginWithInitError();
    slowOtherChannel();
    const deletion = deleteA();
    await jest.advanceTimersByTimeAsync(500);
    expect(mockNative.eraseWallet).toHaveBeenCalledTimes(1);
    mockNative.openWallet.mockClear();

    await infoRefresh();
    await withTime(deletion);
    await infoRefresh();
    expect(nativeStarts()).toEqual([]);
    expect(cardOpen()).toBe(false);
  });

  it('an info refresh does not reopen the wallet during and after a strict testnet switch', async () => {
    await loginWithInitError();
    slowOtherChannel();
    const closing = clearActiveAccountLifecycles({requireClosedWallets: true});
    await jest.advanceTimersByTimeAsync(500);

    await infoRefresh();
    await withTime(closing);
    await infoRefresh();
    expect(nativeStarts()).toEqual([]);
  });

  it('a recovery that still stops the wallet when the delete starts does not open it', async () => {
    await login(accountA);
    mockNative.closeWallet.mockRejectedValueOnce(new Error('STOP_ERROR'));
    await lock();
    await login(accountA);
    expect(initError()).toBeTruthy();
    mockNative.initializeWallet.mockClear();
    mockNative.closeWallet.mockImplementationOnce(
      () => new Promise(resolve => setTimeout(resolve, 2000)),
    );
    const recovery = infoRefresh();
    await jest.advanceTimersByTimeAsync(500);

    const deletion = deleteA().catch(error => error.code);
    await withTime(recovery);
    expect(await withTime(deletion)).toBe('ACCOUNT_TEARDOWN_FAILED');
    expect(mockNative.eraseWallet).not.toHaveBeenCalled();
    expect(nativeStarts()).toEqual([]);
  });

  it('after a failed delete the kept profile gets its private wallet back at the next unlock', async () => {
    await loginWithInitError();
    mockNative.eraseWallet.mockRejectedValueOnce(new Error('ERASE_ERROR'));
    await expect(withTime(deleteA())).rejects.toMatchObject({code: 'ACCOUNT_TEARDOWN_FAILED'});
    mockNative.openWallet.mockClear();
    await infoRefresh();
    expect(nativeStarts()).toEqual([]);

    await lock();
    await login(accountA);
    await infoRefresh();
    expect(nativeStarts()).toEqual(['account-a']);
    expect(cardOpen()).toBe(true);
    expect(initError()).toBeNull();
  });
});

describe('a profile switch from A to B that does not happen', () => {
  const wrongPassword = () =>
    mockValidateLogin.mockRejectedValueOnce(new Error('Incorrect password'));

  it('a wrong password for B leaves the private wallet and the refresh timers of A running', async () => {
    await login(accountA);
    wrongPassword();
    await expect(switchTo(accountB)).rejects.toThrow('Incorrect password');

    expect(state.authentication.signedIn).toBe(true);
    expect(state.authentication.activeAccount.accountHash).toBe('account-a');
    expect(mockNative.closeWallet).not.toHaveBeenCalled();
    expect(mockOtherChannel.close).not.toHaveBeenCalled();
    expect(mockClearChainLifecycle).not.toHaveBeenCalled();
    expect(cardOpen()).toBe(true);
  });

  it('a wrong password for B leaves the pending recovery of A working', async () => {
    await loginWithInitError();
    wrongPassword();
    await expect(switchTo(accountB)).rejects.toThrow('Incorrect password');

    await infoRefresh();
    expect(nativeStarts()).toEqual(['account-a']);
    expect(cardOpen()).toBe(true);
  });

  it('B with the right password after a wrong one: A stops before B authenticates and opens', async () => {
    await login(accountA);
    wrongPassword();
    await expect(switchTo(accountB)).rejects.toThrow('Incorrect password');
    mockNative.initializeWallet.mockClear();
    const events = [];
    const record = name => events.push([name, state.authentication.activeAccount.accountHash]);
    mockNative.closeWallet.mockImplementationOnce(async () => {
      record('stop starts');
      await new Promise(resolve => setTimeout(resolve, 2000));
      record('stop ends');
    });
    mockInitSession.mockImplementationOnce(async () => {
      record('credential of B');
      return 'session:b';
    });
    mockNative.openWallet.mockImplementationOnce(async () => record('start'));
    await switchTo(accountB);

    expect(events).toEqual([
      ['stop starts', 'account-a'],
      ['stop ends', 'account-a'],
      ['credential of B', 'account-a'],
      ['start', 'account-b'],
    ]);
    expect(mockNative.closeWallet.mock.calls.map(call => call[1])).toEqual(['account-a']);
    expect(nativeStarts()).toEqual(['account-b']);
    const [starting] = [
      ...mockNative.initializeWallet.mock.calls,
      ...mockNative.openWallet.mock.calls,
    ];
    expect(starting[5]).toBe(mockSeedOf('account-b'));
    expect(state.authentication.activeAccount.accountHash).toBe('account-b');
    expect(cardOpen()).toBe(true);
  });

  it.each([
    ['', () => {}],
    [', also when the keychain refuses the removal', () =>
      mockRemoveSessionCredential.mockRejectedValue(new Error('keychain remove failed'))],
  ])('a failure after A stopped signs A out%s, so A is not open without its sync', async (_label, arrange) => {
    await login(accountA);
    mockInitSession.mockRejectedValueOnce(new Error('keychain write failed'));
    arrange();
    await expect(switchTo(accountB)).rejects.toThrow('keychain write failed');

    expect(state.authentication.signedIn).toBe(false);
    expect(nativeStarts()).toEqual(['account-a']);
  });
});

it('a switch that still loads when the app locks does not close the next session', async () => {
  await login(accountA);
  let finishFetch;
  getAddressBlocklistFromServer.mockImplementationOnce(
    () => new Promise(resolve => { finishFetch = () => resolve([]); }),
  );
  const oldSwitch = refreshAccountData(accountB.accountHash, 'pw', undefined, false)
    .catch(error => error.message);
  await jest.advanceTimersByTimeAsync(100);
  await lock();
  await login(accountA);
  expect(cardOpen()).toBe(true);
  mockNative.closeWallet.mockClear();

  finishFetch();
  expect(await withTime(oldSwitch)).toMatch('A newer account session replaced');
  expect(mockNative.closeWallet).not.toHaveBeenCalled();
  expect(cardOpen()).toBe(true);
});

describe('an unlock prompt for the profile that is already open', () => {
  it('the right password leaves the open wallet, its session and its card as they are', async () => {
    await login(accountA);
    const before = state;
    mockDispatch.mockClear();
    mockNative.initializeWallet.mockClear();
    await expect(login(accountA)).resolves.toBeUndefined();

    expect(mockValidateLogin).toHaveBeenLastCalledWith(accountA, 'pw', true, false);
    expect(state).toEqual(before);
    expect(mockDispatch.mock.calls.filter(([{type}]) => type === ERROR_DLIGHT_INIT)).toEqual([]);
    expect(nativeStarts()).toEqual([]);
    expect(mockNative.closeWallet).not.toHaveBeenCalled();
    expect(cardOpen()).toBe(true);
  });

  it('a wrong password is still refused', async () => {
    await login(accountA);
    mockValidateLogin.mockRejectedValueOnce(new Error('Incorrect password'));
    await expect(login(accountA)).rejects.toThrow('Incorrect password');
    expect(cardOpen()).toBe(true);
  });

  it('a refresh of the open profile still closes and opens it again', async () => {
    await login(accountA);
    await switchTo(accountA);
    expect(mockNative.closeWallet).toHaveBeenCalledTimes(1);
    expect(nativeStarts()).toEqual(['account-a', 'account-a']);
    expect(cardOpen()).toBe(true);
  });
});
