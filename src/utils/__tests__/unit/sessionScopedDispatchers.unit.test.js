const mockDispatch = jest.fn();
const mockGetState = jest.fn();
const mockInitializeWallet = jest.fn();
const mockOpenWallet = jest.fn();
const mockCloseWallet = jest.fn();
const mockEraseWallet = jest.fn();
const mockRescanWallet = jest.fn();
const mockGetAddresses = jest.fn();
const mockRequestSeeds = jest.fn();
const mockBlockchainQuitError = jest.fn();
const mockWyreService = {
  deauthenticate: jest.fn(),
};

jest.mock('../../../store/index', () => ({
  __esModule: true,
  default: {
    dispatch: mockDispatch,
    getState: mockGetState,
  },
}));

jest.mock('../../api/channels/dlight/callCreators', () => ({
  closeWallet: mockCloseWallet,
  eraseWallet: mockEraseWallet,
  getAddresses: mockGetAddresses,
  initializeWallet: mockInitializeWallet,
  openWallet: mockOpenWallet,
  rescanWallet: mockRescanWallet,
}));

jest.mock('../../keys', () => ({
  isDlightSpendingKey: jest.fn(() => false),
}));

jest.mock('../../auth/authBox', () => ({
  requestSeeds: mockRequestSeeds,
}));

jest.mock('../../services/WyreService', () => ({
  __esModule: true,
  default: {
    bearerFromSeed: jest.fn(),
    build: jest.fn(() => mockWyreService),
  },
}));

jest.mock(
  '../../../actions/actions/channels/dlight/dispatchers/AlertManager',
  () => ({
    blockchainQuitError: mockBlockchainQuitError,
    canRetryDlightInitialization: jest.fn(async () => false),
  }),
);

const {
  ERROR_DLIGHT_INIT,
  INIT_DLIGHT_CHANNEL_START,
  SET_ADDRESSES,
} = require('../../constants/storeType');
const {DLIGHT_PRIVATE, INIT_DLIGHT_PRIVATE_ERRORS} = require('../../constants/intervalConstants');
const {
  closeDlightWallet,
  initDlightWallet,
  resyncDlightWallet,
  retryDlightWalletInitialization,
} = require('../../../actions/actions/channels/dlight/dispatchers/LightWalletReduxManager');
const {WyreApi} = require('../../services/WyreApi');

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return {promise, reject, resolve};
};

// A blocked init does not throw: it publishes ERROR_DLIGHT_INIT with the block
// code, as a native init error does, so the login goes on without this wallet.
const expectBlockedInit = async code => {
  const before = mockDispatch.mock.calls.length;
  await expect(initDlightWallet(coinObj)).resolves.toBeUndefined();
  const initErrors = mockDispatch.mock.calls
    .slice(before)
    .map(([action]) => action)
    .filter(action => action.type === ERROR_DLIGHT_INIT);
  expect(initErrors).toHaveLength(1);
  expect(initErrors[0].payload.error).toMatchObject({name: 'DlightInitializationError', code});
  return initErrors[0];
};

const accountState = (accountHash, sessionEpoch) => ({
  authentication: {
    activeAccount: {
      accountHash,
      keys: {
        VRSC: {
          [DLIGHT_PRIVATE]: {},
        },
      },
    },
    sessionEpoch,
  },
  channelStore_dlight_private: {
    dlightSockets: {},
    dlightSyncing: {},
  },
  settings: {},
});

const coinObj = {
  id: 'VRSC',
  proto: 'vrsc',
  dlight_endpoints: ['lightwallet.example:443'],
};

describe('account-scoped wallet initialization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInitializeWallet.mockResolvedValue({result: true});
    mockOpenWallet.mockResolvedValue({result: true});
    mockCloseWallet.mockResolvedValue(undefined);
    mockEraseWallet.mockResolvedValue(true);
    mockBlockchainQuitError.mockResolvedValue(false);
    mockRequestSeeds.mockResolvedValue({
      [DLIGHT_PRIVATE]: 'wallet seed words',
    });
  });

  it('closes an account-A native wallet that finishes opening after switching to account B', async () => {
    const nativeWallet = deferred();
    let state = accountState('account-a', 1);
    mockGetState.mockImplementation(() => state);
    mockInitializeWallet.mockReturnValueOnce(nativeWallet.promise);

    const initialization = initDlightWallet(coinObj);
    await new Promise(resolve => setImmediate(resolve));
    expect(mockInitializeWallet).toHaveBeenCalled();

    state = accountState('account-b', 2);
    nativeWallet.resolve({result: true});
    await initialization;

    expect(
      mockDispatch.mock.calls.some(
        ([action]) => action.type === SET_ADDRESSES,
      ),
    ).toBe(false);
    expect(
      mockDispatch.mock.calls.some(
        ([action]) => action.type === INIT_DLIGHT_CHANNEL_START,
      ),
    ).toBe(false);
    expect(mockCloseWallet).toHaveBeenCalledWith(
      'VRSC',
      'account-a',
      'vrsc',
    );
  });

  it('does not start a native wallet when the account changes while seeds load', async () => {
    const seeds = deferred();
    let state = accountState('account-a', 1);
    mockGetState.mockImplementation(() => state);
    mockRequestSeeds.mockReturnValueOnce(seeds.promise);

    const initialization = initDlightWallet(coinObj);
    state = accountState('account-b', 2);
    seeds.resolve({[DLIGHT_PRIVATE]: 'wallet seed words'});
    await initialization;

    expect(mockInitializeWallet).not.toHaveBeenCalled();
    expect(mockOpenWallet).not.toHaveBeenCalled();
    expect(mockCloseWallet).not.toHaveBeenCalled();
  });

  it('waits for a pre-resolution native init and its final close before teardown finishes', async () => {
    const nativeWallet = deferred();
    const finalClose = deferred();
    const state = accountState('account-a', 6);
    mockGetState.mockReturnValue(state);
    mockInitializeWallet.mockReturnValueOnce(nativeWallet.promise);
    mockCloseWallet.mockReturnValueOnce(finalClose.promise);

    const initialization = initDlightWallet(coinObj);
    await new Promise(resolve => setImmediate(resolve));
    expect(mockInitializeWallet).toHaveBeenCalled();

    // Redux still says the socket is not open. Teardown must nevertheless wait
    // for the tracked native initialization and make its close the final alias
    // operation instead of returning `not_open`.
    const teardown = closeDlightWallet(coinObj, false, {
      dlightSockets: {},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 6,
        sessionScoped: true,
      },
      teardown: true,
    });
    let teardownSettled = false;
    teardown.finally(() => {
      teardownSettled = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    expect(teardownSettled).toBe(false);
    expect(mockCloseWallet).not.toHaveBeenCalled();

    await expectBlockedInit('DLIGHT_TEARDOWN_PENDING');
    expect(mockInitializeWallet).toHaveBeenCalledTimes(1);

    nativeWallet.resolve({result: true});
    await new Promise(resolve => setImmediate(resolve));
    expect(mockCloseWallet).toHaveBeenCalledWith(
      'VRSC',
      'account-a',
      'vrsc',
    );
    expect(teardownSettled).toBe(false);

    // Even after the old open resolves, a replacement stays blocked until the
    // final native close and stale initializer unwind have both completed.
    await expectBlockedInit('DLIGHT_TEARDOWN_PENDING');

    finalClose.resolve();
    await expect(teardown).resolves.toMatchObject({status: 'closed'});
    await initialization;

    expect(mockCloseWallet).toHaveBeenCalledTimes(1);
    expect(
      mockDispatch.mock.calls.some(
        ([action]) => action.type === SET_ADDRESSES,
      ),
    ).toBe(false);
    expect(
      mockDispatch.mock.calls.some(
        ([action]) => action.type === INIT_DLIGHT_CHANNEL_START,
      ),
    ).toBe(false);
  });

  // PR 266 F12: "Clear blockchain data" rewinds the open wallet to its
  // birthday. It never closes or erases it: the native erase targets the
  // mainnet database on Android and resolves early on iOS.
  it('rescans an open private wallet of the current session, and nothing else', async () => {
    const scope = {sessionScoped: true, accountHash: 'account-a', sessionEpoch: 7};
    const open = accountState('account-a', 7);
    open.channelStore_dlight_private.dlightSockets = {VRSC: true};
    mockGetState.mockReturnValue(open);
    mockRescanWallet.mockResolvedValue(undefined);

    await resyncDlightWallet(coinObj, scope);
    expect(mockRescanWallet).toHaveBeenCalledWith('VRSC', 'account-a');
    expect(mockEraseWallet).not.toHaveBeenCalled();
    expect(mockCloseWallet).not.toHaveBeenCalled();
    expect(mockInitializeWallet).not.toHaveBeenCalled();

    // A closed wallet, or a request from an earlier session, does nothing.
    mockRescanWallet.mockClear();
    await resyncDlightWallet(coinObj, {...scope, sessionEpoch: 6});
    mockGetState.mockReturnValue({
      ...open,
      channelStore_dlight_private: {dlightSockets: {VRSC: false}, dlightSyncing: {}},
    });
    await resyncDlightWallet(coinObj, scope);
    expect(mockRescanWallet).not.toHaveBeenCalled();
  });

  const rescanScope = {sessionScoped: true, accountHash: 'account-a', sessionEpoch: 7};
  const openWalletState = () => {
    const open = accountState('account-a', 7);
    open.channelStore_dlight_private.dlightSockets = {VRSC: true};
    return open;
  };
  const closedWalletState = open => ({
    ...open,
    channelStore_dlight_private: {dlightSockets: {VRSC: false}, dlightSyncing: {}},
  });
  const settleAll = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const closeOptions = {
    sessionScope: rescanScope,
    ownerAccountHash: 'account-a',
    allowRetryPrompt: false,
  };

  it('lets a close wait for a running rescan', async () => {
    mockGetState.mockReturnValue(openWalletState());
    const nativeRescan = deferred();
    mockRescanWallet.mockReturnValueOnce(nativeRescan.promise);

    const rescan = resyncDlightWallet(coinObj, rescanScope);
    await settleAll();
    const teardown = closeDlightWallet(coinObj, false, closeOptions);
    await settleAll();
    expect(mockCloseWallet).not.toHaveBeenCalled();

    nativeRescan.resolve();
    await rescan;
    await teardown;
    expect(mockCloseWallet).toHaveBeenCalledTimes(1);
  });

  it('refuses a rescan while the wallet closes', async () => {
    mockGetState.mockReturnValue(openWalletState());
    const nativeClose = deferred();
    mockCloseWallet.mockReturnValueOnce(nativeClose.promise);

    const teardown = closeDlightWallet(coinObj, false, closeOptions);
    await settleAll();
    expect(mockCloseWallet).toHaveBeenCalledTimes(1);
    await expect(resyncDlightWallet(coinObj, rescanScope))
      .rejects.toMatchObject({code: 'DLIGHT_WALLET_BUSY'});
    expect(mockRescanWallet).not.toHaveBeenCalled();

    nativeClose.resolve();
    await teardown;
  });

  it('closes and opens the wallet again when the rescan fails', async () => {
    const open = openWalletState();
    mockGetState.mockReturnValue(open);
    mockCloseWallet.mockImplementation(async () => {
      mockGetState.mockReturnValue(closedWalletState(open));
    });
    mockGetAddresses.mockResolvedValue({result: 'zs-account-a'});
    mockRescanWallet.mockRejectedValueOnce(new Error('rewind failed'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(resyncDlightWallet(coinObj, rescanScope)).rejects.toThrow();
    await settleAll();
    expect(mockCloseWallet).toHaveBeenCalledTimes(1);
    expect(mockOpenWallet).toHaveBeenCalledTimes(1);
    expect(mockEraseWallet).not.toHaveBeenCalled();
  });

  it('gives up on a rescan that never settles, then reopens the wallet', async () => {
    jest.useFakeTimers();
    try {
      const open = openWalletState();
      mockGetState.mockReturnValue(open);
      mockCloseWallet.mockImplementation(async () => {
        mockGetState.mockReturnValue(closedWalletState(open));
      });
      mockGetAddresses.mockResolvedValue({result: 'zs-account-a'});
      mockRescanWallet.mockReturnValueOnce(new Promise(() => {}));
      jest.spyOn(console, 'warn').mockImplementation(() => {});

      const rescan = resyncDlightWallet(coinObj, rescanScope);
      const outcome = expect(rescan).rejects.toMatchObject({code: 'DLIGHT_RESCAN_TIMEOUT'});
      await jest.advanceTimersByTimeAsync(20000);
      await outcome;
      await jest.advanceTimersByTimeAsync(100);
      expect(mockCloseWallet).toHaveBeenCalledTimes(1);
      expect(mockOpenWallet).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('publishes an init error when the recovery close fails, so the retry runs', async () => {
    // Its own account: the failed close leaves this wallet marked uncertain.
    const scope = {sessionScoped: true, accountHash: 'account-r', sessionEpoch: 3};
    const open = accountState('account-r', 3);
    open.channelStore_dlight_private.dlightSockets = {VRSC: true};
    mockGetState.mockReturnValue(open);
    mockCloseWallet.mockRejectedValue(new Error('close failed'));
    mockRescanWallet.mockRejectedValueOnce(new Error('rewind failed'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(resyncDlightWallet(coinObj, scope)).rejects.toThrow();
    await settleAll();
    expect(mockOpenWallet).not.toHaveBeenCalled();
    const initErrors = mockDispatch.mock.calls
      .map(([action]) => action)
      .filter(action => action.type === ERROR_DLIGHT_INIT);
    expect(initErrors).toHaveLength(1);
    expect(initErrors[0]).toMatchObject({
      payload: {chainTicker: 'VRSC', error: expect.any(Error)},
      meta: {accountHash: 'account-r', sessionEpoch: 3},
    });
  });

  it('tags successful address and channel actions with the captured account session', async () => {
    mockGetState.mockReturnValue(accountState('account-a', 7));
    mockGetAddresses.mockResolvedValueOnce({result: 'zs-account-a'});

    await initDlightWallet(coinObj);

    const addressAction = mockDispatch.mock.calls
      .map(([action]) => action)
      .find(action => action.type === SET_ADDRESSES);
    const channelAction = mockDispatch.mock.calls
      .map(([action]) => action)
      .find(action => action.type === INIT_DLIGHT_CHANNEL_START);

    expect(addressAction.meta).toEqual({
      accountHash: 'account-a',
      sessionEpoch: 7,
      sessionScoped: true,
    });
    expect(channelAction.meta).toEqual(addressAction.meta);
  });

  it('preserves erase semantics when a user retries a failed native close', async () => {
    mockGetState.mockReturnValue(accountState('account-a', 8));
    mockEraseWallet
      .mockRejectedValueOnce(new Error('native failure'))
      .mockResolvedValueOnce(true);
    mockBlockchainQuitError.mockResolvedValueOnce(true);

    await expect(closeDlightWallet(coinObj, true, {
      allowRetryPrompt: true,
      dlightSockets: {VRSC: true},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 8,
        sessionScoped: true,
      },
    })).resolves.toEqual(expect.objectContaining({
      status: 'erased',
      clearDb: true,
    }));

    expect(mockEraseWallet).toHaveBeenCalledTimes(2);
    expect(mockCloseWallet).not.toHaveBeenCalled();
  });

  it('blocks init after an uncertain close until a captured-not-open retry succeeds', async () => {
    mockGetState.mockReturnValue(accountState('account-a', 8));
    mockCloseWallet.mockRejectedValueOnce(new Error('native close failed'));

    await expect(closeDlightWallet(coinObj, false, {
      allowRetryPrompt: false,
      dlightSockets: {VRSC: true},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 8,
        sessionScoped: true,
      },
    })).rejects.toMatchObject({code: 'DLIGHT_TEARDOWN_FAILED'});
    expect(
      mockDispatch.mock.calls.some(
        ([action]) => action.type === ERROR_DLIGHT_INIT,
      ),
    ).toBe(false);

    const blockedInitAction = await expectBlockedInit('DLIGHT_TEARDOWN_RECOVERY_REQUIRED');
    expect(mockInitializeWallet).not.toHaveBeenCalled();
    expect(blockedInitAction.payload.error).toMatchObject({
      name: 'DlightInitializationError',
      code: 'DLIGHT_TEARDOWN_RECOVERY_REQUIRED',
      accountHash: 'account-a',
    });
    expect(blockedInitAction.payload.error).not.toHaveProperty('clearDb');

    // The retry's captured Redux snapshot says not-open. The persistent
    // uncertain marker must override that snapshot and force a native close.
    await expect(closeDlightWallet(coinObj, false, {
      allowRetryPrompt: false,
      dlightSockets: {VRSC: false},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 8,
        sessionScoped: true,
      },
    })).resolves.toMatchObject({status: 'closed'});
    expect(mockCloseWallet).toHaveBeenCalledTimes(2);

    mockGetAddresses.mockResolvedValueOnce({result: 'zs-recovered'});
    await expect(initDlightWallet(coinObj)).resolves.toBeUndefined();
    expect(mockInitializeWallet).toHaveBeenCalledTimes(1);
  });

  const teardownContext = (accountHash, epoch, extra = {}) => ({
    allowRetryPrompt: false,
    dlightSockets: {VRSC: true},
    ownerAccountHash: accountHash,
    sessionScope: {accountHash, sessionEpoch: epoch, sessionScoped: true},
    ...extra,
  });

  it('a rejected delete is not retried by itself; a later delete erases', async () => {
    mockGetState.mockReturnValue(accountState('account-da', 21));
    mockEraseWallet.mockRejectedValueOnce(new Error('CLEAR_ERROR: join timed out'));

    await expect(closeDlightWallet(coinObj, true, teardownContext('account-da', 21, {
      dlightSeed: 'seed words da',
    }))).rejects.toMatchObject({code: 'DLIGHT_TEARDOWN_FAILED', clearDb: true});
    expect(mockEraseWallet).toHaveBeenCalledTimes(1);
    expect(mockOpenWallet).not.toHaveBeenCalled();

    await expect(closeDlightWallet(coinObj, true, teardownContext('account-da', 21, {
      dlightSeed: 'seed words da',
    }))).resolves.toMatchObject({status: 'erased'});
    expect(mockEraseWallet).toHaveBeenCalledTimes(2);
  });

  it('delete fails with the wallet forgotten by native, lock stops it, unlock works, the next delete erases', async () => {
    mockGetState.mockReturnValue(accountState('account-db', 22));
    // Native state of the wallet alias: registered or not. A stop of an absent alias resolves; an
    // erase needs a registered wallet. The first erase fails after native forgot the wallet.
    let registered = true;
    let eraseFails = true;
    mockInitializeWallet.mockImplementation(async () => { registered = true; return {result: true}; });
    mockOpenWallet.mockImplementation(async () => { registered = true; return {result: true}; });
    mockCloseWallet.mockImplementation(async () => undefined);
    mockEraseWallet.mockImplementation(async () => {
      if (!registered) throw new Error('Wallet not found');
      registered = false;
      if (eraseFails) { eraseFails = false; throw new Error('CLEAR_ERROR: files remain'); }
      return true;
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. The delete fails; the profile flow keeps the profile and locks.
    await expect(closeDlightWallet(coinObj, true, teardownContext('account-db', 22, {
      dlightSeed: 'seed words db',
    }))).rejects.toMatchObject({code: 'DLIGHT_TEARDOWN_FAILED', clearDb: true});
    expect(mockOpenWallet).not.toHaveBeenCalled();
    // 2. The lock stops the wallet; native resolves a stop of an alias it does not hold.
    await expect(closeDlightWallet(coinObj, false, teardownContext('account-db', 22)))
      .resolves.toMatchObject({status: 'closed'});
    // 3. Unlock: a clean login, the wallet is registered again, no init error and no cleanup.
    mockGetAddresses.mockResolvedValueOnce({result: 'zs-db'});
    const closesBeforeUnlock = mockCloseWallet.mock.calls.length;
    mockDispatch.mockClear();
    await expect(initDlightWallet(coinObj)).resolves.toBeUndefined();
    const unlockActions = mockDispatch.mock.calls.map(([action]) => action);
    expect(unlockActions.map(action => action.type)).toContain(INIT_DLIGHT_CHANNEL_START);
    // A successful init clears the error state (error: null).
    expect(unlockActions.filter(action =>
      action.type === ERROR_DLIGHT_INIT && action.payload.error != null,
    )).toEqual([]);
    expect(mockCloseWallet.mock.calls.length).toBe(closesBeforeUnlock);
    expect(registered).toBe(true);
    // 4. The next delete erases the reopened wallet.
    await expect(closeDlightWallet(coinObj, true, teardownContext('account-db', 22, {
      dlightSeed: 'seed words db',
    }))).resolves.toMatchObject({status: 'erased'});
    expect(mockEraseWallet).toHaveBeenCalledTimes(2);
    expect(registered).toBe(false);
    warnSpy.mockRestore();
  });

  it('H04: an init and a close in the same turn, with no uncertain mark: the Z wallet does not open', async () => {
    mockGetState.mockReturnValue(accountState('account-h4', 30));

    const initialization = initDlightWallet(coinObj);
    const closing = closeDlightWallet(coinObj, false, teardownContext('account-h4', 30, {
      dlightSockets: {},
    }));
    await closing;
    await initialization;

    expect(mockInitializeWallet).not.toHaveBeenCalled();
    expect(mockOpenWallet).not.toHaveBeenCalled();
  });

  it('recovers a stop that failed once: the info refresh stops the wallet again, then opens it', async () => {
    const state = {
      ...accountState('account-s', 20),
      errors: {[INIT_DLIGHT_PRIVATE_ERRORS]: {}},
    };
    mockGetState.mockReturnValue(state);
    mockCloseWallet.mockRejectedValueOnce(new Error('STOP_ERROR: sync job did not end'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(closeDlightWallet(coinObj, false, teardownContext('account-s', 20)))
      .rejects.toMatchObject({code: 'DLIGHT_TEARDOWN_FAILED'});

    const blocked = await expectBlockedInit('DLIGHT_TEARDOWN_RECOVERY_REQUIRED');
    expect(mockInitializeWallet).not.toHaveBeenCalled();
    state.errors[INIT_DLIGHT_PRIVATE_ERRORS].VRSC = blocked.payload.error;
    mockGetAddresses.mockResolvedValueOnce({result: 'zs-after-retry'});
    await retryDlightWalletInitialization(coinObj, {
      accountHash: 'account-s', sessionEpoch: 20, sessionScoped: true,
    });

    expect(mockCloseWallet).toHaveBeenCalledTimes(2);
    expect(mockInitializeWallet).toHaveBeenCalledTimes(1);
    expect(mockCloseWallet.mock.invocationCallOrder[1])
      .toBeLessThan(mockInitializeWallet.mock.invocationCallOrder[0]);
    warnSpy.mockRestore();
  });

  it('does not reopen a wallet when its account closes while the info refresh stops it again', async () => {
    const state = {
      ...accountState('account-sw', 25),
      errors: {[INIT_DLIGHT_PRIVATE_ERRORS]: {VRSC: new Error('blocked')}},
    };
    mockGetState.mockReturnValue(state);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockCloseWallet.mockRejectedValueOnce(new Error('STOP_ERROR'));
    await expect(closeDlightWallet(coinObj, false, teardownContext('account-sw', 25)))
      .rejects.toMatchObject({code: 'DLIGHT_TEARDOWN_FAILED'});

    const retriedStop = deferred();
    mockCloseWallet.mockReturnValueOnce(retriedStop.promise);
    const recovery = retryDlightWalletInitialization(coinObj, {
      accountHash: 'account-sw', sessionEpoch: 25, sessionScoped: true,
    });
    // The user switches profile. This account stays current in Redux until the
    // next one has authenticated.
    await expect(closeDlightWallet(coinObj, false, teardownContext('account-sw', 25, {
      accountTeardown: true,
    }))).resolves.toMatchObject({status: 'close_uncertain'});
    retriedStop.resolve();
    await recovery;

    expect(mockInitializeWallet).not.toHaveBeenCalled();
    expect(mockOpenWallet).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('does not recover a wallet after its account closed, until the next login', async () => {
    const state = {
      ...accountState('account-ac', 27),
      errors: {[INIT_DLIGHT_PRIVATE_ERRORS]: {VRSC: new Error('blocked')}},
    };
    mockGetState.mockReturnValue(state);
    await closeDlightWallet(coinObj, false, teardownContext('account-ac', 27, {accountTeardown: true}));

    // A refresh that was already running ends before the next profile has authenticated.
    const scope = {accountHash: 'account-ac', sessionEpoch: 27, sessionScoped: true};
    await retryDlightWalletInitialization(coinObj, scope);
    expect(mockInitializeWallet).not.toHaveBeenCalled();

    // The next login of this account has a new session: the recovery works again.
    state.authentication.sessionEpoch = 28;
    mockGetAddresses.mockResolvedValueOnce({result: 'zs-ac'});
    await retryDlightWalletInitialization(coinObj, {...scope, sessionEpoch: 28});
    expect(mockInitializeWallet).toHaveBeenCalledTimes(1);
  });

  it('does not reopen a wallet when its account closes while a failed rescan stops it', async () => {
    const scope = {accountHash: 'account-rs', sessionEpoch: 26, sessionScoped: true};
    const open = accountState('account-rs', 26);
    open.channelStore_dlight_private.dlightSockets = {VRSC: true};
    mockGetState.mockReturnValue(open);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = deferred();
    mockCloseWallet.mockReturnValueOnce(stop.promise);
    mockRescanWallet.mockRejectedValueOnce(new Error('rewind failed'));
    await expect(resyncDlightWallet(coinObj, scope)).rejects.toThrow();
    await settleAll();
    await expect(closeDlightWallet(coinObj, false, teardownContext('account-rs', 26, {
      accountTeardown: true,
    }))).resolves.toMatchObject({status: 'close_uncertain'});
    mockGetState.mockReturnValue(closedWalletState(open));
    stop.resolve();
    await settleAll();

    expect(mockInitializeWallet).not.toHaveBeenCalled();
    expect(mockOpenWallet).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('passes the stored start block of the account on init and on the open before an erase', async () => {
    const {Tools} = require('react-native-verus');
    Tools.recentBirthdaySupport = () => 1;
    try {
      const state = accountState('account-new', 21);
      state.authentication.accounts = [
        {accountHash: 'account-old'},
        {accountHash: 'account-new', dlightBirthdays: {VRSC: 4367102}},
      ];
      mockGetState.mockReturnValue(state);
      mockGetAddresses.mockResolvedValueOnce({result: 'zs-new'});
      await initDlightWallet(coinObj);
      expect(mockInitializeWallet.mock.calls[0][7]).toBe(4367102);

      await closeDlightWallet(coinObj, true, teardownContext('account-new', 21, {
        dlightSockets: {}, dlightSeed: 'seed words',
      }));
      expect(mockOpenWallet.mock.calls[0][7]).toBe(4367102);
      // Another account never gets it.
      mockOpenWallet.mockClear();
      await closeDlightWallet(coinObj, true, teardownContext('account-old', 21, {
        dlightSockets: {}, dlightSeed: 'seed words',
      }));
      expect(mockOpenWallet.mock.calls[0][7]).toBe(227520);
    } finally {
      delete Tools.recentBirthdaySupport;
    }
  });

  it.each(['resolves', 'rejects'])(
    'an init that %s after its timeout is closed once and publishes nothing stale',
    async outcome => {
      jest.useFakeTimers();
      const nativeInit = deferred();
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        mockGetState.mockReturnValue(accountState(`account-late-${outcome}`, 24));
        mockInitializeWallet.mockReturnValueOnce(nativeInit.promise);

        const initialization = initDlightWallet(coinObj);
        await jest.advanceTimersByTimeAsync(30000);
        await initialization;
        if (outcome === 'resolves') nativeInit.resolve({result: true});
        else nativeInit.reject(new Error('late native failure'));
        await jest.advanceTimersByTimeAsync(100);

        expect(mockCloseWallet).toHaveBeenCalledTimes(1);
        const types = mockDispatch.mock.calls.map(([action]) => action.type);
        expect(types).not.toContain(SET_ADDRESSES);
        expect(types).not.toContain(INIT_DLIGHT_CHANNEL_START);
        expect(types.filter(type => type === ERROR_DLIGHT_INIT)).toHaveLength(1);
      } finally {
        jest.useRealTimers();
        warnSpy.mockRestore();
      }
    },
  );

  it('opens and erases a closed on-disk wallet with the captured plaintext seed', async () => {
    mockGetState.mockReturnValue(accountState('account-a', 9));
    const requestContext = {
      dlightSeed: 'captured plaintext seed words',
      dlightSockets: {VRSC: false},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 9,
        sessionScoped: true,
      },
    };

    await closeDlightWallet(coinObj, true, requestContext);

    expect(mockOpenWallet).toHaveBeenCalledWith(
      'VRSC',
      'vrsc',
      'account-a',
      'lightwallet.example',
      443,
      'captured plaintext seed words',
      '',
      // No stored start block: the Sapling activation.
      227520,
    );
    expect(mockEraseWallet).toHaveBeenCalledWith(
      'VRSC',
      'account-a',
      'vrsc',
    );
    expect(requestContext).not.toHaveProperty('dlightSeed');
    expect(JSON.stringify(requestContext)).not.toContain(
      'captured plaintext seed words',
    );
  });

  it('redacts native initialization errors before logging or Redux publication', async () => {
    mockGetState.mockReturnValue(accountState('account-a', 9));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const nativeError = Object.assign(
      new Error('native failure for wallet seed words'),
      {code: 'NATIVE_INIT_FAILED', seed: 'wallet seed words'},
    );
    mockInitializeWallet.mockRejectedValueOnce(nativeError);

    try {
      await initDlightWallet(coinObj);

      const publishedErrors = mockDispatch.mock.calls
        .map(([action]) => action)
        .filter(action => action.type === ERROR_DLIGHT_INIT)
        .map(action => action.payload.error);
      expect(publishedErrors.length).toBeGreaterThan(0);
      expect(
        publishedErrors.some(
          error => error.nativeCode === 'NATIVE_INIT_FAILED',
        ),
      ).toBe(true);
      for (const error of publishedErrors) {
        expect(error).not.toBe(nativeError);
        expect(error.message).not.toContain('wallet seed words');
        expect(error).not.toHaveProperty('seed');
        expect(error).not.toHaveProperty('cause');
      }
      expect(
        warnSpy.mock.calls.flat().map(String).join(' '),
      ).not.toContain('wallet seed words');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('falls back to seed-open before erase when a pending native init rejects', async () => {
    const nativeInitialization = deferred();
    mockGetState.mockReturnValue(accountState('account-a', 9));
    mockInitializeWallet.mockReturnValueOnce(nativeInitialization.promise);

    const initialization = initDlightWallet(coinObj);
    await new Promise(resolve => setImmediate(resolve));
    const teardown = closeDlightWallet(coinObj, true, {
      dlightSeed: 'captured plaintext seed words',
      dlightSockets: {VRSC: false},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 9,
        sessionScoped: true,
      },
      teardown: true,
    });

    nativeInitialization.reject(new Error('native init rejected'));
    await expect(teardown).resolves.toMatchObject({status: 'erased'});
    await initialization;

    expect(mockOpenWallet).toHaveBeenCalledWith(
      'VRSC',
      'vrsc',
      'account-a',
      'lightwallet.example',
      443,
      'captured plaintext seed words',
      '',
      // No stored start block: the Sapling activation.
      227520,
    );
    expect(mockEraseWallet).toHaveBeenCalledWith(
      'VRSC',
      'account-a',
      'vrsc',
    );
  });

  it('times out visibly and blocks same-owner init until the native close settles', async () => {
    jest.useFakeTimers();
    const nativeErase = deferred();
    mockGetState.mockReturnValue(accountState('account-a', 10));
    mockEraseWallet.mockReturnValueOnce(nativeErase.promise);

    const closing = closeDlightWallet(coinObj, true, {
      dlightSockets: {VRSC: true},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 10,
        sessionScoped: true,
      },
      teardownTimeoutMs: 10,
    });
    const timedOut = expect(closing).rejects.toMatchObject({
      code: 'DLIGHT_TEARDOWN_TIMEOUT',
      clearDb: true,
    });
    jest.advanceTimersByTime(11);
    await timedOut;

    await expectBlockedInit('DLIGHT_TEARDOWN_PENDING');
    expect(mockInitializeWallet).not.toHaveBeenCalled();

    nativeErase.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    jest.useRealTimers();
  });

  it('does not target a native database when the closed profile has no DLight seed', async () => {
    const state = accountState('account-without-dlight', 11);
    state.authentication.activeAccount.keys = {};
    mockGetState.mockReturnValue(state);

    await expect(closeDlightWallet(coinObj, true, {
      dlightSockets: {VRSC: false},
      hasDlightSeed: false,
      ownerAccountHash: 'account-without-dlight',
      sessionScope: {
        accountHash: 'account-without-dlight',
        sessionEpoch: 11,
        sessionScoped: true,
      },
      teardown: true,
    })).resolves.toMatchObject({
      status: 'not_owned',
      accountHash: 'account-without-dlight',
      clearDb: true,
    });

    expect(mockOpenWallet).not.toHaveBeenCalled();
    expect(mockEraseWallet).not.toHaveBeenCalled();
    expect(mockCloseWallet).not.toHaveBeenCalled();
  });

  it('treats a captured empty socket map as authoritative after switching accounts', async () => {
    const state = accountState('account-b', 12);
    state.channelStore_dlight_private.dlightSockets.VRSC = true;
    mockGetState.mockReturnValue(state);

    await expect(closeDlightWallet(coinObj, false, {
      dlightSockets: {},
      ownerAccountHash: 'account-a',
      sessionScope: {
        accountHash: 'account-a',
        sessionEpoch: 11,
        sessionScoped: true,
      },
      teardown: true,
    })).resolves.toMatchObject({status: 'not_open'});

    expect(mockCloseWallet).not.toHaveBeenCalled();
    expect(mockEraseWallet).not.toHaveBeenCalled();
  });
});

describe('account-scoped Wyre address loading', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('drops account-A deposit addresses that finish after switching to account B', async () => {
    const account = deferred();
    let state = accountState('account-a', 3);
    mockGetState.mockImplementation(() => state);

    const api = new WyreApi();
    api.accountId = 'wyre-account-a';
    api.getAccount = jest.fn(() => account.promise);

    const loading = api.loadWyreCoinAddresses();
    state = accountState('account-b', 4);
    account.resolve({
      depositAddresses: {BTC: 'btc-account-a', ETH: 'eth-account-a'},
      id: 'wyre-account-a',
    });
    await loading;

    expect(
      mockDispatch.mock.calls.some(
        ([action]) => action.type === SET_ADDRESSES,
      ),
    ).toBe(false);
  });
});
