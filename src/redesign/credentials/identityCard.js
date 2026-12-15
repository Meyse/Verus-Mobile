// The identity check on Home (plan C.4, option A): one HomeCard in the card slot, one card at a
// time, the backup card first. Pure: the texts and buttons of each state, and which card shows.
// Fixed plain texts only, never a server or SDK text. The title says the state (no colour-only
// status).
import {IDENTITY, reasonText} from './proofOfPersonhoodStatus';

// action: what the card button does. 'open' opens the Identity check screen (S0, S1, S4), 'read'
// reads the status again, 'dismiss' hides the card.
export const identityCardFor = ({state, reasonCode, loadError = false} = {}) => {
  switch (state) {
    case IDENTITY.NOT_STARTED:
      return {
        state,
        icon: 'shieldCheck',
        title: 'Verify your identity',
        body: 'Get your HumanPass. It is free and takes a few minutes.',
        button: {label: 'Verify now', action: 'open'},
        link: {label: 'Not now', action: 'dismiss'},
      };
    case IDENTITY.STARTED:
      return {
        state,
        icon: 'shieldCheck',
        title: 'Finish your identity check',
        body: 'You did not finish the check. It takes a few minutes.',
        button: {label: 'Continue', action: 'open'},
        link: {label: 'Not now', action: 'dismiss'},
      };
    case IDENTITY.IN_REVIEW:
      return {
        state,
        icon: 'activityClock',
        title: 'Identity check in review',
        body: 'We tell you here when it is done.',
        link: {label: 'Check now', action: 'read'},
      };
    case IDENTITY.ON_HOLD:
      return {
        state,
        icon: 'activityClock',
        title: 'Identity check in review',
        body: 'Your check needs a manual review. This can take up to a day.',
        link: {label: 'Check now', action: 'read'},
      };
    case IDENTITY.RETRY:
      return {
        state,
        icon: 'shieldAlertYellow',
        title: 'Check your ID again',
        body: reasonText(reasonCode),
        button: {label: 'Try again', action: 'open'},
      };
    case IDENTITY.REJECTED:
      // TODO(Max): a support link (no support URL in the app yet). Until then the card says it.
      return {
        state,
        icon: 'shieldAlertYellow',
        title: 'We could not verify your identity',
        body: 'You cannot try again in the app. Contact Valu support.',
        link: {label: 'Dismiss', action: 'dismiss'},
      };
    case IDENTITY.APPROVED:
      // S9: the last read failed: the S6 text stays, with a way to read again.
      return {
        state,
        icon: 'shieldCheck',
        title: 'Identity verified',
        body: 'We are making your HumanPass. This takes a few minutes.',
        ...(loadError ? {link: {label: 'Try again', action: 'read'}} : null),
      };
    // TODO(Phase 3, S7): PROOF_READY shows the HumanPass offer as a Request card in "Requests &
    // Credentials" (HomeRequests.js), fetched with getValuAttestationStatus (credential=humanpass).
    // Until then Home shows no identity card for it.
    case IDENTITY.PROOF_READY:
    case IDENTITY.DONE:
    default:
      return null;
  }
};

// Which card the Home card slot shows: 'backup' first, then the identity card, else none (the
// welcome card may show then). identity: the identity card (identityCardFor) or null. dismissed:
// the states the user hid ("Not now", "Dismiss").
export const homeCardFor = ({backupCard, identity, dismissed = []}) => {
  if (backupCard) return 'backup';
  if (identity && !dismissed.includes(identity.state)) return 'identity';
  return null;
};
