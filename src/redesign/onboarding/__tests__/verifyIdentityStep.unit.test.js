// Onboarding identity check step (plan F Phase 1, C.5 option 1): Creating moves to it only after the
// wallet is saved and signed in; "Do it later" and every outcome go on to the wallet; onboarding
// never waits for the review. S0 is the intro (design "A Fan") and is local: no Valu request until
// the user presses Verify now (Max, 2026-12-15).
import React from 'react';
import {act, create} from 'react-test-renderer';

let mockStep;
let mockSheets = [];
const mockLaunch = jest.fn();
const mockStatus = jest.fn();
const mockHold = jest.fn();
const mockCreate = jest.fn();
let mockOb;
const mockState = {
  authentication: {signedIn: true, sessionEpoch: 1, activeAccount: {accountHash: 'new', testnetOverrides: {}}, accounts: []},
};

jest.mock('react-redux', () => ({
  useSelector: fn => fn(mockState),
  useStore: () => ({getState: () => mockState}),
  useDispatch: () => () => {},
}));
jest.mock('react-native-reanimated', () => {
  const {View} = require('react-native');
  return {
    __esModule: true,
    default: {View},
    Easing: {linear: 'linear'},
    cancelAnimation: () => {},
    useSharedValue: v => ({value: v}),
    useAnimatedStyle: fn => fn(),
    withRepeat: v => v,
    withTiming: v => v,
  };
});
jest.mock('../../components/stackMotion', () => ({useReduceMotion: () => true}));
jest.mock('../../components/StepScreen', () => props => {
  mockStep = props;
  return null;
});
jest.mock('../../components/Sheet', () => props => {
  mockSheets.push(props);
  return null;
});
jest.mock('../../components/StepIcons', () => () => null);
jest.mock('../../components/Icon', () => () => null);
jest.mock('../../components/ValuButton', () => ({__esModule: true, default: () => null, TextLink: () => null}));
jest.mock('../../components/Layout', () => ({FadeView: ({children}) => children ?? null, LogoTile: () => null, useBottomGap: () => 0, useColumnWidth: () => 300}));
jest.mock('../../components/useAfterDismiss', () => ({useAfterDismiss: () => ({after: (k, fn) => fn(), dismissed: () => {}})}));
jest.mock('../../components/useSecureScreen', () => ({afterSecureScreens: fn => fn()}));
jest.mock('../../accounts/accountActions', () => ({lockWallet: () => {}}));
jest.mock('../../state/redesignState', () => ({setHoldOnboarding: (...a) => mockHold(...a)}));
jest.mock('../createWallet', () => ({createWallet: (...a) => mockCreate(...a)}));
jest.mock('../OnboardingContext', () => ({useOnboarding: () => mockOb}));
jest.mock('../../logic/biometry', () => ({biometryName: () => 'Face ID'}));
jest.mock('../../../utils/crypto/hash', () => ({hashAccountId: x => x}));
jest.mock('../../../utils/services/ValuProvider', () => ({
  getSumsubSdkToken: jest.fn(),
  checkAttestationStatus: (...a) => mockStatus(...a),
}));
let mockProof = {};
jest.mock('../../../utils/auth/authBox', () => ({requestAttestationData: async () => mockProof}));
// The graphic and its motion draw nothing here.
jest.mock('../../credentials/PassFan', () => ({__esModule: true, default: () => null, PASS_FAN_WIDTH: {tile: 36, sheet: 150, intro: 300}}));
jest.mock('../../credentials/passFanMotion', () => ({usePassFanMotion: () => ({})}));
jest.mock('../../../utils/sumsub/sumsubSdk', () => ({
  SUMSUB_OUTCOME: {APPROVED: 'approved', PENDING: 'pending', REJECTED: 'rejected', INCOMPLETE: 'incomplete', ERROR: 'error'},
  isSumsubOffline: e => e?.offline === true,
  launchSumsubSdk: (...a) => mockLaunch(...a),
}));

import Creating from '../screens/Creating';
import VerifyIdentity from '../screens/VerifyIdentity';
import {resetIdentityCheckMemory} from '../../credentials/useIdentityCheck';

const sheet = testID => [...mockSheets].reverse().find(s => s.testID === testID);
const navigationMock = () => ({
  replace: jest.fn(),
  addListener: jest.fn(() => () => {}),
  dispatch: jest.fn(),
  popTo: jest.fn(),
  popToTop: jest.fn(),
  getParent: () => ({popTo: jest.fn(), goBack: jest.fn()}),
  isFocused: () => true,
});

const later = () => mockStep.actions.props.children[1];
const primary = () => (Array.isArray(mockStep.actions.props.children) ? mockStep.actions.props.children[0] : mockStep.actions);

let tree;
async function openStep() {
  const navigation = navigationMock();
  await act(async () => {
    tree = create(<VerifyIdentity navigation={navigation} />);
  });
  return navigation;
}

beforeEach(async () => {
  jest.clearAllMocks();
  resetIdentityCheckMemory();
  // A new phone: no stored identity memory (the sign-in flag is stored per profile).
  await require('@react-native-async-storage/async-storage').clear();
  mockProof = {};
  mockSheets = [];
  mockStep = null;
  mockOb = {mode: 'onboarding', path: 'create', biometry: {biometry: true}, creationStarted: {current: false}, reset: jest.fn(), sheetReturn: {current: null}};
  mockStatus.mockResolvedValue({reply: {success: true, data: {status: undefined, review: null}}});
});

afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = null;
});

describe('Creating -> identity check', () => {
  it('moves to the check only after the wallet is saved and signed in; the hold stays on', async () => {
    let done;
    mockCreate.mockReturnValue(new Promise(resolve => (done = resolve)));
    const navigation = navigationMock();
    await act(async () => {
      tree = create(<Creating navigation={navigation} />);
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    await act(async () => done('new'));
    expect(navigation.replace).toHaveBeenCalledWith('VerifyIdentity');
    expect(mockHold).toHaveBeenCalledWith(true);
    expect(mockHold).not.toHaveBeenCalledWith(false);
  });

  it('a failed creation never reaches the check', async () => {
    mockCreate.mockRejectedValue(new Error('failed'));
    const navigation = navigationMock();
    await act(async () => {
      tree = create(<Creating navigation={navigation} />);
    });
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('Add account has no check step: it goes to Home', async () => {
    mockOb.mode = 'add';
    mockCreate.mockResolvedValue('new');
    const navigation = navigationMock();
    const parent = {popTo: jest.fn(), goBack: jest.fn()};
    navigation.getParent = () => parent;
    await act(async () => {
      tree = create(<Creating navigation={navigation} />);
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(parent.popTo).toHaveBeenCalledWith('RedesignTabs', {screen: 'Home'});
  });
});

describe('Verify your identity step', () => {
  it('S0: the intro, Verify now and Do it later; Do it later ends onboarding through the ready sheet', async () => {
    await openStep();
    // The intro has no step rows (design "A Fan").
    expect(mockStep.title).toBe('Get your HumanPass');
    expect(mockStep.body).toBe('Prove you are a real person without showing your ID. It is free.');
    expect(mockStep.done).toEqual([]);
    expect(mockStep.next).toEqual([]);
    expect(primary().props.label).toBe('Verify now');
    expect(later().props.label).toBe('Do it later');
    await act(async () => later().props.onPress());
    expect(sheet('ready-sheet').visible).toBe(true);
    expect(mockHold).not.toHaveBeenCalled();
    await act(async () => sheet('ready-sheet').buttons[0].onPress());
    expect(mockHold).toHaveBeenCalledWith(false);
    expect(mockLaunch).not.toHaveBeenCalled();
  });

  it('Do it later while the token loads: the SDK screens do not open', async () => {
    await openStep();
    let shouldLaunch;
    let finish;
    mockLaunch.mockImplementation((get, payload, options) => {
      shouldLaunch = options.shouldLaunch;
      return new Promise(resolve => (finish = resolve));
    });
    act(() => {
      primary().props.onPress();
    });
    expect(shouldLaunch()).toBe(true);
    await act(async () => later().props.onPress());
    expect(shouldLaunch()).toBe(false);
    await act(async () => finish({outcome: 'incomplete'}));
    expect(sheet('ready-sheet').visible).toBe(true);
  });

  it('Do it later while the token loads: a failed token opens no sheet, a late token records nothing', async () => {
    await openStep();
    let fail;
    mockLaunch.mockImplementationOnce(() => new Promise((resolve, reject) => (fail = reject)));
    act(() => {
      primary().props.onPress();
    });
    await act(async () => later().props.onPress());
    await act(async () => fail(new Error('Payment not received')));
    expect(sheet('identity-error-sheet').visible).toBe(false);
    expect(sheet('ready-sheet').visible).toBe(true);
    // The token came after "Do it later": launchSumsubSdk skips the SDK and says incomplete.
    let done;
    mockLaunch.mockImplementationOnce(() => new Promise(resolve => (done = resolve)));
    act(() => {
      primary().props.onPress();
    });
    await act(async () => done({outcome: 'incomplete'}));
    expect(mockStep.body).toBe('Prove you are a real person without showing your ID. It is free.');
  });

  // Replaces "Verify waits for the first status read": the first read is local now (Max: sign in
  // to Valu only when needed), so the step opens ready, with no Valu request.
  it('S0 is local: no Valu request on open; Verify now records the profile, and the read after the SDK goes to Valu', async () => {
    const {readIdentityStarted} = require('../../state/identityState');
    await openStep();
    expect(mockStatus).not.toHaveBeenCalled();
    expect(primary().props.loading).toBe(false);
    expect(await readIdentityStarted('new')).toBe(false);
    mockLaunch.mockResolvedValue({outcome: 'incomplete', status: 'Incomplete'});
    await act(async () => primary().props.onPress());
    expect(await readIdentityStarted('new')).toBe(true);
    expect(mockStatus).toHaveBeenCalledTimes(1);
  });

  it('Android back does nothing on the step (it is the only route; the wallet is made)', async () => {
    const {BackHandler} = require('react-native');
    const handlers = [];
    const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((name, fn) => {
      handlers.push(fn);
      return {remove: () => {}};
    });
    await openStep();
    expect(handlers.length).toBeGreaterThan(0);
    expect(handlers.every(fn => fn() === true)).toBe(true);
    expect(mockHold).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('S2: submitted, the step says so and goes on at once (no wait for the review)', async () => {
    await openStep();
    mockLaunch.mockResolvedValue({outcome: 'pending', status: 'Pending'});
    await act(async () => primary().props.onPress());
    expect(mockStep.body).toBe('We are checking your ID. This takes a few minutes. You can go on.');
    expect(primary().props.label).toBe('Continue');
    const reads = mockStatus.mock.calls.length;
    await act(async () => primary().props.onPress());
    expect(sheet('ready-sheet').visible).toBe(true);
    // No polling: no read after the one when the SDK closed.
    await act(async () => new Promise(r => setTimeout(r, 50)));
    expect(mockStatus.mock.calls.length).toBe(reads);
  });

  it('S1 and S4: Continue check / Try again, always with Do it later', async () => {
    await openStep();
    mockLaunch.mockResolvedValue({outcome: 'incomplete', status: 'Incomplete'});
    await act(async () => primary().props.onPress());
    expect(mockStep.body).toBe('You did not finish the check. You can go on and finish it later.');
    expect(primary().props.label).toBe('Continue check');
    expect(later().props.label).toBe('Do it later');
    mockLaunch.mockResolvedValue({outcome: 'rejected', status: 'TemporarilyDeclined'});
    await act(async () => primary().props.onPress());
    expect(primary().props.label).toBe('Try again');
    expect(later().props.label).toBe('Do it later');
  });

  it('S10: the check could not start: the error sheet, and the step can still go on', async () => {
    await openStep();
    mockLaunch.mockRejectedValue(new Error('Payment not received'));
    await act(async () => primary().props.onPress());
    const error = sheet('identity-error-sheet');
    expect(error.visible).toBe(true);
    expect(error.title).toBe('The identity check could not start');
    // One white Try again; the handle (onClose) closes it.
    expect(error.buttons.map(b => b.label)).toEqual(['Try again']);
    await act(async () => error.onClose());
    expect(sheet('identity-error-sheet').visible).toBe(false);
    await act(async () => later().props.onPress());
    expect(sheet('ready-sheet').visible).toBe(true);
  });

  // Changed with the sign-in gate: an imported wallet is not read from Valu on open any more (a
  // check on the server shows once the user presses Verify now; the SDK resumes it). The proof in
  // the wallet is local and still counts.
  it('an imported wallet: S0 with no Valu request; with the proof in the wallet the step says verified and goes on', async () => {
    mockOb.path = 'import';
    mockStatus.mockResolvedValue({
      reply: {success: true, data: {status: 'VALU_POL_READY', review: {reviewStatus: 'completed', reviewAnswer: 'GREEN'}, identity: {linked: true}}},
    });
    await openStep();
    expect(mockStatus).not.toHaveBeenCalled();
    expect(primary().props.label).toBe('Verify now');
    act(() => tree.unmount());

    mockProof = {a: {name: 'Valu Proof of Personhood'}};
    await openStep();
    expect(mockStep.body).toBe('Your identity is verified.');
    expect(primary().props.label).toBe('Continue');
    expect(mockStatus).not.toHaveBeenCalled();
  });
});
