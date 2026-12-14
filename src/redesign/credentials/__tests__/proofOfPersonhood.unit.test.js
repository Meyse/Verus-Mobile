// Proof of Personhood step screen: the step from the server status, the SDK outcomes (text in the
// step, the error sheet with fixed texts), and the hand-off of the first two steps to the old UI.
import React from 'react';
import {act, create} from 'react-test-renderer';

let mockStep;
let mockSheet;
const mockLaunch = jest.fn();
const mockStatus = jest.fn();
const mockOffer = jest.fn();
const mockDeeplink = jest.fn();
const mockOldUi = jest.fn();
const mockState = {
  authentication: {signedIn: true, sessionEpoch: 1, activeAccount: {accountHash: 'a1', testnetOverrides: {VRSC: 'VRSCTEST'}}},
  channelStore_verusid: {pendingIds: {}},
};

jest.mock('react-redux', () => ({useSelector: fn => fn(mockState), useStore: () => ({getState: () => mockState})}));
jest.mock('@react-navigation/native', () => {
  const {useEffect} = require('react');
  return {useFocusEffect: fn => useEffect(fn, [fn])};
});
jest.mock('../../components/StepScreen', () => props => {
  mockStep = props;
  return null;
});
jest.mock('../../components/Sheet', () => props => {
  mockSheet = props;
  return null;
});
jest.mock('../../components/StepIcons', () => () => null);
jest.mock('../../components/Icon', () => () => null);
jest.mock('../../components/ValuButton', () => () => null);
jest.mock('../../components/useAfterDismiss', () => ({useAfterDismiss: () => ({after: (k, fn) => fn(), dismissed: () => {}})}));
jest.mock('../../state/redesignState', () => ({setRedesignEnabled: (...a) => mockOldUi(...a)}));
jest.mock('../../../utils/services/ValuProvider', () => ({
  getSumsubSdkToken: jest.fn(),
  getValuAttestationStatus: (...a) => mockOffer(...a),
  checkAttestationStatus: (...a) => mockStatus(...a),
}));
jest.mock('../../../utils/auth/authBox', () => ({requestAttestationData: async () => ({})}));
jest.mock('../../../actions/actions/deeplink/dispatchers/deeplinkListener', () => ({updateDeeplinkUrl: (...a) => mockDeeplink(...a)}));
jest.mock('../../../utils/sumsub/sumsubSdk', () => ({
  SUMSUB_OUTCOME: {APPROVED: 'approved', PENDING: 'pending', REJECTED: 'rejected', INCOMPLETE: 'incomplete', ERROR: 'error'},
  isSumsubTokenRouteMissing: e => e?.status === 404,
  isSumsubOffline: e => e?.offline === true,
  launchSumsubSdk: (...a) => mockLaunch(...a),
}));

import ProofOfPersonhood from '../ProofOfPersonhood';
import {STEP, stepList, stepOfStatus} from '../proofOfPersonhoodStatus';

const serverStatus = (status, extra = {}) => mockStatus.mockResolvedValue({reply: {success: true, data: {status, ...extra}}});

let mockFocused = true;
let tree;
async function open() {
  const navigation = {goBack: jest.fn(), isFocused: () => mockFocused};
  await act(async () => {
    tree = create(<ProofOfPersonhood navigation={navigation} />);
  });
  return navigation;
}

const press = async () => {
  await act(async () => {
    await mockStep.actions.props.onPress();
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockStep = null;
  mockSheet = null;
  mockState.channelStore_verusid.pendingIds = {};
  mockState.authentication.activeAccount.accountHash = 'a1';
  mockFocused = true;
});

describe('Proof of Personhood status', () => {
  it('maps each server status to its step', () => {
    expect(stepOfStatus('VALU_POL_PAYMENT_STARTED')).toBe(STEP.PURCHASE);
    expect(stepOfStatus('VALU_POL_PAYMENT_RECEIVED')).toBe(STEP.REGISTER);
    expect(stepOfStatus('VALU_POL_IDENTITY_PROVISIONED_PENDING')).toBe(STEP.REGISTER);
    expect(stepOfStatus('VALU_POL_PENDING')).toBe(STEP.VERIFY);
    expect(stepOfStatus('VALU_POL_IDENTITY_CONFIRMED')).toBe(STEP.VERIFY);
    expect(stepOfStatus('VALU_POL_READY')).toBe(STEP.PROOF);
    expect(stepOfStatus('POP_RECEIVED')).toBe(STEP.DONE);
    expect(stepOfStatus(undefined)).toBe(STEP.PURCHASE);
  });

  it('lists done and next steps, without Purchase when no payment is needed', () => {
    expect(stepList(STEP.VERIFY)).toEqual({done: ['Purchase', 'Register VerusID'], next: ['Get your proof']});
    expect(stepList(STEP.VERIFY, false)).toEqual({done: ['Register VerusID'], next: ['Get your proof']});
    expect(stepList(STEP.DONE).next).toEqual([]);
  });
});

describe('Proof of Personhood screen', () => {
  it('shows the server error in the step and loads again on Try again', async () => {
    mockStatus.mockResolvedValueOnce({reply: {success: false, error: 'server text'}});
    await open();
    expect(mockStep.body).toMatch(/could not reach Valu/);
    expect(`${mockStep.title} ${mockStep.body}`).not.toMatch(/server text/);
    serverStatus('VALU_POL_PENDING');
    await press();
    expect(mockStep.title).toBe('Verify identity');
  });

  it('hands Purchase and Register VerusID to the old wallet UI', async () => {
    serverStatus('VALU_POL_PAYMENT_RECEIVED');
    await open();
    expect(mockStep.title).toBe('Register VerusID');
    expect(mockStep.done).toEqual(['Purchase']);
    await press();
    expect(mockOldUi).toHaveBeenCalledWith(false);
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it('moves on to Get your proof when the SDK approves', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    mockLaunch.mockResolvedValue({outcome: 'approved', status: 'Approved'});
    await press();
    expect(mockLaunch).toHaveBeenCalledWith(expect.any(Function), {}, {shouldLaunch: expect.any(Function)});
    expect(mockStep.title).toBe('Get your proof');
    expect(mockStep.done).toEqual(['Purchase', 'Register VerusID', 'Verify identity']);
  });

  it('shows in review, declined and rejected as text in the step, with no sheet', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    mockLaunch.mockResolvedValue({outcome: 'pending', status: 'Pending'});
    await press();
    expect(mockStep.body).toMatch(/in review/);
    mockLaunch.mockResolvedValue({outcome: 'rejected', status: 'TemporarilyDeclined'});
    await press();
    expect(mockStep.body).toMatch(/declined/);
    expect(mockStep.actions.props.label).toBe('Try again');
    mockLaunch.mockResolvedValue({outcome: 'rejected', status: 'FinallyRejected'});
    await press();
    expect(mockStep.body).toBe('Your identity check was rejected.');
    expect(mockStep.actions).toBeNull();
    expect(mockSheet.visible).toBe(false);
  });

  it('shows nothing when the user closes the SDK', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    const before = mockStep.body;
    mockLaunch.mockResolvedValue({outcome: 'incomplete', status: 'Incomplete'});
    await press();
    expect(mockStep.body).toBe(before);
    expect(mockSheet.visible).toBe(false);
  });

  it('opens the error sheet with fixed texts when the token fails, and Try again starts again', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    mockLaunch.mockRejectedValueOnce(new Error('token abc.def https://example.test'));
    await press();
    expect(mockSheet.visible).toBe(true);
    expect(JSON.stringify([mockSheet.title, mockSheet.body])).not.toMatch(/abc\.def|https/);
    expect(mockSheet.buttons.map(b => b.label)).toEqual(['Try again', 'Close']);
    mockLaunch.mockResolvedValueOnce({outcome: 'incomplete'});
    await act(async () => mockSheet.buttons[0].onPress());
    expect(mockLaunch).toHaveBeenCalledTimes(2);
  });

  it('says to check the connection when the phone is offline, with Try again', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    mockLaunch.mockRejectedValueOnce(Object.assign(new Error('No internet connection'), {offline: true}));
    await press();
    expect(mockSheet.visible).toBe(true);
    expect(mockSheet.title).toBe('No internet connection');
    expect(mockSheet.body).toBe('Check your connection and try again.');
    expect(mockSheet.buttons.map(b => b.label)).toEqual(['Try again', 'Close']);
  });

  it('shows the busy button while the token loads', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    let finish;
    mockLaunch.mockReturnValue(new Promise(resolve => (finish = resolve)));
    act(() => {
      mockStep.actions.props.onPress();
    });
    expect(mockStep.actions.props.loading).toBe(true);
    await act(async () => finish({outcome: 'incomplete'}));
    expect(mockStep.actions.props.loading).toBe(false);
  });

  it('asks for the credential offer on Get your proof', async () => {
    serverStatus('VALU_POL_READY');
    await open();
    mockOffer.mockResolvedValue({success: true, data: 'verus://offer'});
    await press();
    expect(mockDeeplink).toHaveBeenCalledWith('verus://offer');
  });

  it('does not dispatch a reply that is not a wallet deeplink, and shows the fixed sheet', async () => {
    serverStatus('VALU_POL_READY');
    await open();
    mockOffer.mockResolvedValue({success: true, data: 'server text with data'});
    await press();
    expect(mockDeeplink).not.toHaveBeenCalled();
    expect(mockSheet.visible).toBe(true);
    expect(`${mockSheet.title} ${mockSheet.body}`).not.toMatch(/server text/);
  });

  it('does not dispatch the offer after the account changed', async () => {
    serverStatus('VALU_POL_READY');
    await open();
    mockOffer.mockImplementation(async () => {
      mockState.authentication.activeAccount.accountHash = 'a2';
      return {success: true, data: 'verus://offer'};
    });
    await press();
    expect(mockDeeplink).not.toHaveBeenCalled();
  });

  it('does not open the SDK screens when the user left while the token loaded', async () => {
    serverStatus('VALU_POL_PENDING');
    await open();
    let shouldLaunch;
    mockLaunch.mockImplementation(async (get, payload, options) => {
      shouldLaunch = options.shouldLaunch;
      return {outcome: 'incomplete'};
    });
    await press();
    expect(shouldLaunch()).toBe(true);
    mockFocused = false;
    expect(shouldLaunch()).toBe(false);
    mockFocused = true;
    await act(async () => tree.unmount());
    expect(shouldLaunch()).toBe(false);
  });
});
