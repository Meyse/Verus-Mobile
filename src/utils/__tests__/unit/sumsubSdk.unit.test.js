// Native Sumsub SDK launch for Valu Proof of Personhood. Expected values follow the SDK result
// contract ({ success, status, errorType?, errorMsg? }) and the server contract of
// POST /sumsub-sdk-token ({ success, error, data: { token, userId, levelName, network } }).

const mockLaunch = jest.fn();
const mockInit = jest.fn();

jest.mock('@sumsub/react-native-mobilesdk-module', () => ({
  init: (...args) => mockInit(...args),
}));

const {
  SUMSUB_OUTCOME,
  mapSumsubResult,
  sumsubReviewMessage,
  isSumsubTokenRouteMissing,
  createTokenRefreshHandler,
  launchSumsubSdk,
} = require('../../sumsub/sumsubSdk');

const tokenReply = token => ({
  success: true,
  error: null,
  data: {token, userId: 'user-1', levelName: 'basic-kyc-level', network: 'testnet'},
});

// Builder chain of SNSMobileSDK.init(...)
const builder = () => {
  const chain = {
    withHandlers: jest.fn(() => chain),
    withLocale: jest.fn(() => chain),
    withTheme: jest.fn(() => chain),
    build: jest.fn(() => ({launch: mockLaunch})),
  };
  return chain;
};

describe('mapSumsubResult', () => {
  it.each([
    ['Approved', SUMSUB_OUTCOME.APPROVED],
    ['Pending', SUMSUB_OUTCOME.PENDING],
    ['TemporarilyDeclined', SUMSUB_OUTCOME.REJECTED],
    ['FinallyRejected', SUMSUB_OUTCOME.REJECTED],
    ['Initial', SUMSUB_OUTCOME.INCOMPLETE],
    ['Incomplete', SUMSUB_OUTCOME.INCOMPLETE],
    ['Ready', SUMSUB_OUTCOME.INCOMPLETE],
  ])('maps status %s to %s', (status, outcome) => {
    expect(mapSumsubResult({success: true, status})).toEqual({outcome, status});
  });

  it('never passes on SDK error text, which can hold the access token', () => {
    const token = '_act-sbx-jwt-eyJhbGciOiJub25lIn0.eyJ1cmwiOiJ0ZXN0In0.secret';
    const result = mapSumsubResult({
      success: false,
      status: 'Failed',
      errorType: 'Unauthorized',
      errorMsg: `Invalid access token: ${token}`,
    });

    expect(result).toEqual({
      outcome: SUMSUB_OUTCOME.ERROR,
      status: 'Failed',
      errorType: 'Unauthorized',
      message: 'The identity check session expired. Please try again.',
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('uses a fixed text for an unknown error type and for a missing result', () => {
    const unknown = mapSumsubResult({success: false, status: 'Failed', errorType: 'Something', errorMsg: 'raw'});
    expect(unknown.message).toBe('The identity check could not be completed. Please try again later.');
    expect(JSON.stringify(unknown)).not.toContain('raw');
    expect(mapSumsubResult(null).message).toBe('The identity check could not be completed. Please try again later.');
  });
});

describe('sumsubReviewMessage', () => {
  it('explains in review, rejected and a retryable decline', () => {
    expect(sumsubReviewMessage(mapSumsubResult({success: true, status: 'Pending'}))).toBe(
      'Your identity check is in review. Your proof is issued once it is approved.',
    );
    expect(sumsubReviewMessage(mapSumsubResult({success: true, status: 'FinallyRejected'}))).toBe(
      'Your identity check was rejected.',
    );
    expect(sumsubReviewMessage(mapSumsubResult({success: true, status: 'TemporarilyDeclined'}))).toBe(
      'Your identity check was declined. You can try again.',
    );
  });

  it('has no message for other outcomes', () => {
    ['Approved', 'Incomplete'].forEach(status =>
      expect(sumsubReviewMessage(mapSumsubResult({success: true, status}))).toBeUndefined(),
    );
    expect(sumsubReviewMessage(mapSumsubResult({success: false, status: 'Failed'}))).toBeUndefined();
  });
});

describe('isSumsubTokenRouteMissing', () => {
  it('falls back to the web flow only for HTTP 404', () => {
    const withStatus = status => Object.assign(new Error('x'), {status});
    expect(isSumsubTokenRouteMissing(withStatus(404))).toBe(true);
    expect(isSumsubTokenRouteMissing(withStatus(401))).toBe(false);
    expect(isSumsubTokenRouteMissing(withStatus(500))).toBe(false);
    expect(isSumsubTokenRouteMissing(new Error('Network Error'))).toBe(false);
  });
});

describe('token refresh handler', () => {
  it('calls the token route again with the same payload and returns the new token', async () => {
    const payload = {identityName: 'alice', isNew: true};
    const getToken = jest.fn().mockResolvedValue(tokenReply('new-token'));

    const refresh = createTokenRefreshHandler(getToken, payload);
    await expect(refresh()).resolves.toBe('new-token');
    await expect(refresh()).resolves.toBe('new-token');

    expect(getToken).toHaveBeenCalledTimes(2);
    expect(getToken).toHaveBeenNthCalledWith(2, payload);
  });

  it('rejects when the server answers success false', async () => {
    const getToken = jest.fn().mockResolvedValue({success: false, error: 'No session', data: null});
    await expect(createTokenRefreshHandler(getToken, {})()).rejects.toThrow('No session');
  });
});

describe('launchSumsubSdk', () => {
  beforeEach(() => {
    mockInit.mockReset();
    mockLaunch.mockReset();
  });

  it('launches the SDK with the server token and maps the result', async () => {
    const chain = builder();
    mockInit.mockReturnValue(chain);
    mockLaunch.mockResolvedValue({success: true, status: 'Pending'});
    const getToken = jest.fn().mockResolvedValue(tokenReply('first-token'));

    const result = await launchSumsubSdk(getToken, {});

    expect(mockInit).toHaveBeenCalledWith('first-token', expect.any(Function));
    expect(chain.withLocale).toHaveBeenCalledWith('en');
    expect(result).toEqual({outcome: SUMSUB_OUTCOME.PENDING, status: 'Pending'});
  });

  it('throws the 404 from the token route so the caller can use the web flow', async () => {
    const getToken = jest.fn().mockRejectedValue(Object.assign(new Error('Not Found'), {status: 404}));

    const error = await launchSumsubSdk(getToken, {}).catch(e => e);

    expect(isSumsubTokenRouteMissing(error)).toBe(true);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('does not show the native text when launch() rejects', async () => {
    mockInit.mockReturnValue(builder());
    mockLaunch.mockRejectedValue(new Error('native detail first-token'));
    const getToken = jest.fn().mockResolvedValue(tokenReply('first-token'));

    const result = await launchSumsubSdk(getToken, {});

    expect(result.outcome).toBe(SUMSUB_OUTCOME.ERROR);
    expect(result.message).not.toContain('first-token');
  });
});
