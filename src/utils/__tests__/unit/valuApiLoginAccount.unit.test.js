// The wallet login of the Valu API is stored for the profile it ran for. A profile switch while it
// runs (the identity check reads the status on Home, which can start a first login) keeps nothing:
// never the credentials of one profile under the key of another.
const mockState = {authentication: {activeAccount: {accountHash: 'hashA', testnetOverrides: {VRSC: 'VRSCTEST'}}}};
const mockSet = jest.fn(async () => true);

jest.mock('../../../store', () => ({__esModule: true, default: {getState: () => mockState, dispatch: jest.fn()}}));
jest.mock('react-native-keychain', () => ({
  setGenericPassword: (...a) => mockSet(...a),
  getGenericPassword: jest.fn(async () => false),
  resetGenericPassword: jest.fn(async () => true),
  ACCESSIBLE: {WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'x'},
}));

const {ValuApi} = require('../../services/ValuApi');

const CREDS = {apiKey: 'key-1', apiSecret: 's'.repeat(64), accountId: 'acc-1'};

const apiWithLogin = during => {
  const api = new ValuApi();
  api.runWalletLogin = jest.fn(async () => {
    during();
    return CREDS;
  });
  api.removeLegacyLoginDetails = jest.fn(async () => {});
  return api;
};

beforeEach(() => {
  mockSet.mockClear();
  mockState.authentication.activeAccount = {accountHash: 'hashA', testnetOverrides: {VRSC: 'VRSCTEST'}};
});

it('stores the login under the profile it ran for', async () => {
  const api = apiWithLogin(() => {});
  await expect(api.walletLogin('VRSCTEST')).resolves.toEqual(CREDS);
  expect(mockSet).toHaveBeenCalledWith('key-1', expect.any(String), expect.objectContaining({service: 'valu.api.v2.hashA.VRSCTEST'}));
});

it('keeps nothing when another profile opened while the login ran', async () => {
  const api = apiWithLogin(() => {
    mockState.authentication.activeAccount = {accountHash: 'hashB', testnetOverrides: {VRSC: 'VRSCTEST'}};
  });
  await expect(api.walletLogin('VRSCTEST')).rejects.toThrow('profile changed');
  expect(mockSet).not.toHaveBeenCalled();
  expect(api.credentials).toEqual({});
});
