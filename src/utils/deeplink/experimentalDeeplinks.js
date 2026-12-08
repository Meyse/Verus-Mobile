import {
  APP_AUTHORIZATION_REQUEST_VDXF_KEY,
  APP_ENCRYPTION_REQUEST_VDXF_KEY,
  DATA_PACKET_REQUEST_VDXF_KEY,
  IDENTITY_UPDATE_REQUEST_VDXF_KEY,
  USER_DATA_REQUEST_VDXF_KEY,
} from 'verus-typescript-primitives';

export const EXPERIMENTAL_DEEPLINK_DISABLED_MESSAGE =
  'This type of request is currently experimental and disabled in your general wallet settings.';

export const EXPERIMENTAL_GENERIC_REQUEST_DETAIL_KEYS = [
  APP_AUTHORIZATION_REQUEST_VDXF_KEY.vdxfid,
  IDENTITY_UPDATE_REQUEST_VDXF_KEY.vdxfid,
  APP_ENCRYPTION_REQUEST_VDXF_KEY.vdxfid,
  USER_DATA_REQUEST_VDXF_KEY.vdxfid,
  DATA_PACKET_REQUEST_VDXF_KEY.vdxfid,
];

const EXPERIMENTAL_GENERIC_REQUEST_DETAIL_KEY_SET = new Set(
  EXPERIMENTAL_GENERIC_REQUEST_DETAIL_KEYS,
);

export const isExperimentalGenericRequestsEnabled = state =>
  state?.settings?.generalWalletSettings?.enableExperimentalGenericRequests === true;

export const isExperimentalGenericRequestDetailKey = detailKey =>
  EXPERIMENTAL_GENERIC_REQUEST_DETAIL_KEY_SET.has(detailKey);

export const hasExperimentalGenericRequestDetails = request =>
  Array.isArray(request?.details) &&
  request.details.some(detail =>
    isExperimentalGenericRequestDetailKey(detail.getIAddressKey()),
  );

/**
 * True when the envelope names an app/delegator identity
 * (GenericEnvelope.FLAG_HAS_APP_OR_DELEGATOR_ID). This alone does not make a
 * request delegated: an app-scoped request signed by an identity the wallet
 * itself controls carries the same flag and is an established request type.
 * Whether a request actually relies on a delegate grant is decided, and gated
 * on this setting, where the grant is used (appEncryptionAuthorization.js).
 */
export const isDelegatedGenericRequest = request =>
  typeof request?.hasAppOrDelegatorID === 'function' &&
  request.hasAppOrDelegatorID() === true;

/** With Experimental deeplinks off the wallet honours no experimental detail type. */
export const assertExperimentalGenericRequestAllowed = (request, state) => {
  if (
    !isExperimentalGenericRequestsEnabled(state) &&
    hasExperimentalGenericRequestDetails(request)
  ) {
    throw new Error(EXPERIMENTAL_DEEPLINK_DISABLED_MESSAGE);
  }
};
