// The Home card slot (plan C.4, option A): one card at a time, the backup card first, then the
// identity card for S0 to S6 (S9: S6 with a way to read again). No card for proof ready (phase 3)
// or done.
import {homeCardFor, identityCardFor} from '../identityCard';
import {IDENTITY} from '../proofOfPersonhoodStatus';

describe('Home card slot', () => {
  it('the backup card comes first; the identity card next; a hidden state shows nothing', () => {
    const identity = identityCardFor({state: IDENTITY.NOT_STARTED});
    expect(homeCardFor({backupCard: true, identity})).toBe('backup');
    expect(homeCardFor({backupCard: false, identity})).toBe('identity');
    expect(homeCardFor({backupCard: false, identity, dismissed: [IDENTITY.NOT_STARTED]})).toBeNull();
    // Hidden at S0, the check starts later: the S1 card shows.
    expect(homeCardFor({backupCard: false, identity: identityCardFor({state: IDENTITY.STARTED}), dismissed: [IDENTITY.NOT_STARTED]})).toBe('identity');
    expect(homeCardFor({backupCard: false, identity: null})).toBeNull();
  });

  it('opens the Identity check screen only where the user can act (S0, S1, S4)', () => {
    const opens = Object.values(IDENTITY).filter(state => identityCardFor({state})?.button?.action === 'open');
    expect(opens.sort()).toEqual([IDENTITY.NOT_STARTED, IDENTITY.RETRY, IDENTITY.STARTED].sort());
  });

  it('has a card for S0 to S6, and none for proof ready or done', () => {
    [IDENTITY.NOT_STARTED, IDENTITY.STARTED, IDENTITY.IN_REVIEW, IDENTITY.ON_HOLD, IDENTITY.RETRY, IDENTITY.REJECTED, IDENTITY.APPROVED].forEach(
      state => expect(identityCardFor({state})?.title).toBeTruthy(),
    );
    expect(identityCardFor({state: IDENTITY.PROOF_READY})).toBeNull();
    expect(identityCardFor({state: IDENTITY.DONE})).toBeNull();
  });

  it('retry gives one fixed sentence per reason group, never the code or a server text', () => {
    expect(identityCardFor({state: IDENTITY.RETRY, reasonCode: 'document_quality'}).body).toBe('The photo of your document was not clear.');
    expect(identityCardFor({state: IDENTITY.RETRY, reasonCode: 'something new <b>'}).body).toBe('Some details could not be checked.');
    expect(identityCardFor({state: IDENTITY.RETRY, reasonCode: null}).body).toBe('Some details could not be checked.');
  });

  it('S9: approved and the last read failed: the same text with Try again', () => {
    expect(identityCardFor({state: IDENTITY.APPROVED}).link).toBeUndefined();
    expect(identityCardFor({state: IDENTITY.APPROVED, loadError: true}).link).toEqual({label: 'Try again', action: 'read'});
  });
});

describe('identity memory per account (hashes come from profile names)', () => {
  const {clearIdentityRecord, dismissIdentityCard, readIdentityDismissed, rememberOutcome, withOutcome} = require('../../state/identityState');

  it('a removed account or a reused name starts clean: no kept SDK outcome, no hidden card', async () => {
    rememberOutcome('h1', IDENTITY.NOT_STARTED, IDENTITY.APPROVED);
    await dismissIdentityCard('h1', IDENTITY.REJECTED);
    await dismissIdentityCard('h1', IDENTITY.NOT_STARTED);
    expect(withOutcome('h1', IDENTITY.NOT_STARTED)).toBe(IDENTITY.APPROVED);
    expect((await readIdentityDismissed('h1')).sort()).toEqual([IDENTITY.NOT_STARTED, IDENTITY.REJECTED].sort());

    await clearIdentityRecord('h1');
    expect(withOutcome('h1', IDENTITY.NOT_STARTED)).toBe(IDENTITY.NOT_STARTED);
    expect(await readIdentityDismissed('h1')).toEqual([]);
  });

  it('the kept outcome ends once the server moves on', () => {
    rememberOutcome('h2', IDENTITY.NOT_STARTED, IDENTITY.IN_REVIEW);
    expect(withOutcome('h2', IDENTITY.NOT_STARTED)).toBe(IDENTITY.IN_REVIEW);
    expect(withOutcome('h2', IDENTITY.RETRY)).toBe(IDENTITY.RETRY);
    expect(withOutcome('h2', IDENTITY.NOT_STARTED)).toBe(IDENTITY.NOT_STARTED);
  });
});
