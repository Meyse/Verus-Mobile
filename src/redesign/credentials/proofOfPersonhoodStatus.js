// Valu Proof of Personhood: where the user is in the four steps (Purchase, Register VerusID,
// Verify identity, Get your proof). The status comes from the same two reads as the old Valu page
// (ValuAttestation.js, fetchData): the proof in the wallet's attestation store, else the Valu
// server status (ValuProvider.checkAttestationStatus, a signed challenge). No other server call.
import {URL} from 'react-native-url-polyfill';
import {DEEPLINK_PROTOCOL_URL_STRING, VERUS_MOBILE_GENERIC_REQUEST_HANDLER_ID} from 'verus-typescript-primitives';
import ValuProvider from '../../utils/services/ValuProvider';
import {CALLBACK_HOST} from '../../utils/constants/constants';
import {requestAttestationData} from '../../utils/auth/authBox';
import {ATTESTATIONS_PROVISIONED} from '../../utils/constants/attestations';
import {
  POP_RECEIVED,
  VALU_POL_IDENTITY_CONFIRMED,
  VALU_POL_IDENTITY_PROVISIONED,
  VALU_POL_IDENTITY_PROVISIONED_PENDING,
  VALU_POL_PAYMENT_FAILED,
  VALU_POL_PAYMENT_PENDING,
  VALU_POL_PAYMENT_RECEIVED,
  VALU_POL_PAYMENT_STARTED,
  VALU_POL_PENDING,
  VALU_POL_READY,
} from '../../utils/constants/services';

export const PROOF_NAME = 'Valu Proof of Personhood';

export const STEP = Object.freeze({
  PURCHASE: 'purchase',
  REGISTER: 'register',
  VERIFY: 'verify',
  PROOF: 'proof',
  DONE: 'done',
});

const ORDER = [STEP.PURCHASE, STEP.REGISTER, STEP.VERIFY, STEP.PROOF];

export const STEP_NAMES = Object.freeze({
  [STEP.PURCHASE]: 'Purchase',
  [STEP.REGISTER]: 'Register VerusID',
  [STEP.VERIFY]: 'Verify identity',
  [STEP.PROOF]: 'Get your proof',
});

// The step of a server status, as the old page's timeline (getTimelineSteps). The two identity
// statuses the old timeline leaves open belong to Register VerusID. An unknown status starts at
// the first step: the old page handles it.
export const stepOfStatus = status => {
  switch (status) {
    case POP_RECEIVED:
      return STEP.DONE;
    case VALU_POL_READY:
      return STEP.PROOF;
    case VALU_POL_PENDING:
    case VALU_POL_IDENTITY_CONFIRMED:
      return STEP.VERIFY;
    case VALU_POL_PAYMENT_RECEIVED:
    case VALU_POL_IDENTITY_PROVISIONED_PENDING:
    case VALU_POL_IDENTITY_PROVISIONED:
      return STEP.REGISTER;
    default:
      return STEP.PURCHASE;
  }
};

// Done, current and next step names for StepScreen. Without a payment, Purchase is not shown (as
// on the old page).
export const stepList = (step, paymentRequired = true) => {
  const order = paymentRequired ? ORDER : ORDER.filter(s => s !== STEP.PURCHASE);
  const at = step === STEP.DONE ? order.length : Math.max(0, order.indexOf(step));
  return {
    done: order.slice(0, at).map(s => STEP_NAMES[s]),
    next: order.slice(at + 1).map(s => STEP_NAMES[s]),
  };
};

const isPaymentRequired = data => {
  const flag = data?.paymentRequired ?? data?.payment_required;
  return !(flag === false || flag === 0 || flag === 'false');
};

const hasProof = async () => {
  try {
    const attestations = await requestAttestationData(ATTESTATIONS_PROVISIONED);
    return Object.values(attestations || {}).some(item => item && typeof item === 'object' && item.name === PROOF_NAME);
  } catch (e) {
    return false;
  }
};

// Resolves to {status, step, paymentRequired}. Throws when the server cannot be read; the error
// text is never shown.
export async function loadProofStatus() {
  if (await hasProof()) return {status: POP_RECEIVED, step: STEP.DONE, paymentRequired: true};

  const {reply} = await ValuProvider.checkAttestationStatus();
  if (!reply || reply.success === false) throw new Error('status');

  const paymentRequired = isPaymentRequired(reply.data);
  let status = reply.data?.status;
  if (!paymentRequired && [VALU_POL_PAYMENT_STARTED, VALU_POL_PAYMENT_PENDING, VALU_POL_PAYMENT_FAILED].includes(status)) {
    status = VALU_POL_PAYMENT_RECEIVED;
  }
  return {status, step: stepOfStatus(status), paymentRequired};
}

// True when the server reply is a wallet deeplink the deeplink saga takes (a verus:// request or
// an x-callback-url link). Anything else is not dispatched: the saga would show its text.
export const isOfferDeeplink = data => {
  if (typeof data !== 'string' || !data) return false;
  try {
    const url = new URL(data);
    return (
      url.protocol === `${DEEPLINK_PROTOCOL_URL_STRING}:` ||
      url.protocol === `${DEEPLINK_PROTOCOL_URL_STRING}${VERUS_MOBILE_GENERIC_REQUEST_HANDLER_ID}:` ||
      url.host === CALLBACK_HOST
    );
  } catch (e) {
    return false;
  }
};
