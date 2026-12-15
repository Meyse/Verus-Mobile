// Home with the demo switch off (DEMO_HOME = false, Max 2026-12-12): an account with no real content
// sees the designed Home (welcome card and "Wallet created" row, then the "Requests & Credentials"
// empty state), never the sample rows.
jest.setTimeout(60000);

import React from 'react';
import {Text} from 'react-native';
import TestRenderer, {act} from 'react-test-renderer';
import {Provider} from 'react-redux';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {P1, hashOf, seedAccounts, signInAs, store} from '../../../tests/helpers/accountFixtures';
import {DEMO_ACTIVITY, DEMO_HOME} from '../demoHome';
import {recordWalletMade} from '../../state/welcomeState';

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  const {useEffect} = jest.requireActual('react');
  return {...actual, useFocusEffect: effect => useEffect(effect, [effect])};
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));

jest.mock('../../components/Sheet', () => ({
  __esModule: true,
  default: () => null,
  BackdropSourceContext: jest.requireActual('react').createContext(null),
}));
jest.mock('@shopify/react-native-skia', () => {
  const {View} = jest.requireActual('react-native');
  const Stub = ({children}) => <View>{children}</View>;
  return {Canvas: Stub, Circle: Stub, SweepGradient: Stub, vec: () => ({})};
});
jest.mock('@callstack/liquid-glass', () => {
  const {View} = jest.requireActual('react-native');
  return {LiquidGlassView: View, isLiquidGlassSupported: false};
});

// The identity check status (Valu server): no answer unless a test sets one.
const mockAttestation = jest.fn(async () => {
  throw new Error('offline');
});
jest.mock('../../../utils/services/ValuProvider', () => ({
  __esModule: true,
  default: {checkAttestationStatus: (...a) => mockAttestation(...a), getSumsubSdkToken: jest.fn()},
}));
jest.mock('../../../utils/sumsub/sumsubSdk', () => ({
  SUMSUB_OUTCOME: {APPROVED: 'approved', PENDING: 'pending', REJECTED: 'rejected', INCOMPLETE: 'incomplete', ERROR: 'error'},
  isSumsubOffline: () => false,
  launchSumsubSdk: jest.fn(),
}));

const HomeScreen = require('../HomeScreen').default;
const {resetIdentityHidden} = require('../../state/identityState');
const {resetIdentityCheckMemory} = require('../../credentials/useIdentityCheck');

const textOf = renderer =>
  renderer.root
    .findAllByType(Text)
    .map(node => [].concat(node.props.children).filter(c => typeof c === 'string').join(''))
    .join('\n');
const has = (renderer, testID) => renderer.root.findAll(node => node.props.testID === testID).length > 0;

let navigation;
const renderHome = async () => {
  navigation = {navigate: jest.fn(), isFocused: () => true};
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      // The app store of the tests has no subscribe: the state is set before Home renders.
      <Provider store={{getState: () => store.getState(), dispatch: action => store.dispatch(action), subscribe: () => () => {}}}>
        <HomeScreen navigation={navigation} />
      </Provider>,
    );
  });
  // The welcome and backup records and the stored credentials are read after mount.
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
  }
  return renderer;
};

const expectNoSamples = renderer => {
  const text = textOf(renderer);
  for (const row of DEMO_ACTIVITY) expect(text).not.toContain(row.title);
};

describe('Home without the demo rows', () => {
  beforeEach(async () => {
    mockAttestation.mockReset();
    mockAttestation.mockRejectedValue(new Error('offline'));
    await seedAccounts([{name: 'Main wallet', password: P1}]);
    await signInAs('Main wallet', P1);
  });

  it('the switch is off', () => {
    expect(DEMO_HOME).toBe(false);
  });

  it('a new wallet: the welcome card and the "Wallet created" row, no sample rows', async () => {
    await recordWalletMade(hashOf('Main wallet'), 'created');
    const renderer = await renderHome();

    expect(has(renderer, 'home-welcome')).toBe(true);
    expect(textOf(renderer)).toContain('Wallet created');
    expectNoSamples(renderer);
    act(() => renderer.unmount());
  });

  it('after Dismiss: the "Requests & Credentials" empty state and the "Wallet created" row', async () => {
    await recordWalletMade(hashOf('Main wallet'), 'created');
    const key = `valu.redesign.welcome.${hashOf('Main wallet')}`;
    await AsyncStorage.setItem(key, JSON.stringify({...JSON.parse(await AsyncStorage.getItem(key)), dismissed: true}));
    const renderer = await renderHome();

    expect(has(renderer, 'home-welcome')).toBe(false);
    expect(has(renderer, 'home-requests-empty')).toBe(true);
    expect(textOf(renderer)).toContain('Wallet created');
    expectNoSamples(renderer);
    act(() => renderer.unmount());
  });

  it('an account with no welcome record (made before the redesign): the empty state and "No activity yet."', async () => {
    const renderer = await renderHome();

    expect(has(renderer, 'home-requests-empty')).toBe(true);
    expect(textOf(renderer)).toContain('No activity yet.');
    expectNoSamples(renderer);
    act(() => renderer.unmount());
  });
});

describe('Home identity card (one card in the slot)', () => {
  const press = async (renderer, testID) => {
    const node = renderer.root.find(n => n.props.testID === testID && typeof n.props.onPress === 'function');
    await act(async () => node.props.onPress());
  };

  beforeEach(async () => {
    resetIdentityHidden();
    resetIdentityCheckMemory();
    mockAttestation.mockReset();
    await seedAccounts([{name: 'Main wallet', password: P1}]);
    await signInAs('Main wallet', P1);
    await recordWalletMade(hashOf('Main wallet'), 'created');
  });

  it('a skipped check: the card asks instead of the welcome card; "Not now" hides it until the next start', async () => {
    mockAttestation.mockResolvedValue({reply: {success: true, data: {status: 'VALU_POL_PAYMENT_STARTED', review: null}}});
    let renderer = await renderHome();
    expect(has(renderer, 'home-identity-card')).toBe(true);
    expect(has(renderer, 'home-welcome')).toBe(false);
    expect(textOf(renderer)).toContain('Verify your identity');

    await press(renderer, 'home-identity-card-button');
    expect(navigation.navigate).toHaveBeenCalledWith('RedesignIdentityCheck');

    await press(renderer, 'home-identity-card-link');
    expect(has(renderer, 'home-identity-card')).toBe(false);
    expect(has(renderer, 'home-welcome')).toBe(true);
    act(() => renderer.unmount());

    // Same app run: still hidden. Next start: back.
    renderer = await renderHome();
    expect(has(renderer, 'home-identity-card')).toBe(false);
    act(() => renderer.unmount());
    resetIdentityHidden();
    renderer = await renderHome();
    expect(has(renderer, 'home-identity-card')).toBe(true);
    act(() => renderer.unmount());
  });

  it('in review: the card says so, with no button but "Check now", which reads again', async () => {
    mockAttestation.mockResolvedValue({
      reply: {success: true, data: {status: 'VALU_POL_PENDING', review: {reviewStatus: 'pending', reviewAnswer: null, reviewRejectType: null, reasonCode: null}}},
    });
    const renderer = await renderHome();
    expect(textOf(renderer)).toContain('Identity check in review');
    expect(has(renderer, 'home-identity-card-button')).toBe(false);
    const reads = mockAttestation.mock.calls.length;
    await press(renderer, 'home-identity-card-link');
    expect(mockAttestation.mock.calls.length).toBe(reads + 1);
    act(() => renderer.unmount());
  });

  it('no card when the status cannot be read, or once the proof is ready (S7 comes in phase 3)', async () => {
    mockAttestation.mockRejectedValue(new Error('offline'));
    let renderer = await renderHome();
    expect(has(renderer, 'home-identity-card')).toBe(false);
    expect(has(renderer, 'home-welcome')).toBe(true);
    act(() => renderer.unmount());
    mockAttestation.mockResolvedValue({reply: {success: true, data: {status: 'VALU_POL_READY', identity: {linked: true}}}});
    renderer = await renderHome();
    expect(has(renderer, 'home-identity-card')).toBe(false);
    act(() => renderer.unmount());
  });
});
