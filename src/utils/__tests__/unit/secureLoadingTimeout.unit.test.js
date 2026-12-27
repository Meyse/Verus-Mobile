jest.mock('react-redux', () => ({connect: () => Component => Component}));
jest.mock('lottie-react-native', () => 'LottieView');

const React = require('react');
const {act, create} = require('react-test-renderer');
const SecureLoading = require('../../../containers/SecureLoading/SecureLoading').default;
const {SIGN_OUT} = require('../../constants/storeType');

// Deleting a wallet can take longer than the 30 s timer of this screen. Its
// late end must still leave the screen, or the user stays on "Deleting".
describe('secure loading after its timeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each(['resolves', 'rejects'])('signs out when a slow task %s', async outcome => {
    let settle;
    const task = () => new Promise((resolve, reject) => {
      settle = outcome === 'resolves' ? resolve : () => reject(new Error('delete failed'));
    });
    const dispatch = jest.fn();
    let renderer;
    act(() => {
      renderer = create(
        <SecureLoading
          activeAccount={{accountHash: 'account-a'}}
          dispatch={dispatch}
          navigation={{dispatch: jest.fn()}}
          route={{params: {data: {task, message: 'Deleting wallet data', input: []}}}}
          sessionEpoch={4}
        />,
      );
    });
    act(() => { jest.advanceTimersByTime(30001); });
    expect(dispatch).not.toHaveBeenCalled();
    await act(async () => { settle(); });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].type).toBe(SIGN_OUT);
    act(() => renderer.unmount());
  });
});
