// Onboarding step "Verify your identity" (identity check with the native Sumsub screens, plan F
// Phase 1). It comes after Creating: the wallet is saved and signed in, so a failed or skipped check
// never loses it. The check is free. "Do it later" and every outcome go on: onboarding never waits
// for the review (plan C.5 option 1); Home shows the state afterwards. The step ends with Create 07
// Wallet ready (sheet), then Home. States here: S0 ready, S1 not finished, S2/S3 submitted, S4 try
// again, S5 rejected, approved, and the S10 error sheet (useIdentityCheck).
import React, {useEffect, useRef, useState} from 'react';
import {BackHandler} from 'react-native';
import StepScreen from '../../components/StepScreen';
import StepIcon from '../../components/StepIcons';
import Icon from '../../components/Icon';
import Sheet from '../../components/Sheet';
import ValuButton, {TextLink} from '../../components/ValuButton';
import {ROUTES, VERIFY_STEP_NAME, stepListFor} from '../../logic/steps';
import {biometryName} from '../../logic/biometry';
import {setHoldOnboarding} from '../../state/redesignState';
import {useOnboarding} from '../OnboardingContext';
import {useIdentityCheck} from '../../credentials/useIdentityCheck';
import {IDENTITY, reasonText} from '../../credentials/proofOfPersonhoodStatus';

// Plain fixed texts (C.4). Never a server or SDK text.
export const VERIFY_COPY = {
  ready: 'Check your ID document and your face. It is free and takes a few minutes.',
  started: 'You did not finish the check. You can go on and finish it later.',
  inReview: 'We are checking your ID. This takes a few minutes. You can go on.',
  retry: 'Check your ID again.',
  rejected: 'We could not verify your identity. You can go on and use your wallet.',
  verified: 'Your identity is verified.',
};

// What the step shows for a state: body, primary button label and whether it opens the check.
const viewOf = (state, reasonCode) => {
  switch (state) {
    case IDENTITY.STARTED:
      return {body: VERIFY_COPY.started, button: 'Continue check', check: true};
    case IDENTITY.IN_REVIEW:
    case IDENTITY.ON_HOLD:
      return {body: VERIFY_COPY.inReview, button: 'Continue', check: false};
    case IDENTITY.RETRY:
      return {body: `${VERIFY_COPY.retry} ${reasonText(reasonCode)}`, button: 'Try again', check: true};
    case IDENTITY.REJECTED:
      return {body: VERIFY_COPY.rejected, button: 'Continue', check: false};
    case IDENTITY.APPROVED:
    case IDENTITY.PROOF_READY:
    case IDENTITY.DONE:
      return {body: VERIFY_COPY.verified, button: 'Continue', check: false};
    default:
      return {body: VERIFY_COPY.ready, button: 'Verify now', check: true};
  }
};

export default function VerifyIdentity({navigation}) {
  const ob = useOnboarding();
  // Set by "Do it later" and Continue: a token that arrives after that does not open the SDK.
  const went = useRef(false);
  const check = useIdentityCheck({navigation, canLaunch: () => !went.current});
  const [ready, setReady] = useState(false);
  const leaving = useRef(false);
  const biometry = ob.biometry?.biometry === true;
  const steps = stepListFor(ob.path, ROUTES.verifyIdentity, {biometry, bioName: biometryName(ob.biometry)});

  // No way back: the wallet is made (as on Creating). The step ends with the ready sheet.
  useEffect(
    () =>
      navigation.addListener('beforeRemove', e => {
        if (!leaving.current) e.preventDefault();
      }),
    [navigation],
  );

  // Android back: this step is the first route of the stack now (the earlier steps hold secrets and
  // are gone). Back would leave the app in the middle of onboarding; it does nothing here, as on
  // Creating's "no way back". The buttons go on.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);

  // An imported wallet can have a check already: Verify waits for this read (Do it later does not).
  // A failed read keeps S0: Verify now still works.
  useEffect(() => {
    check.reload();
    return check.cancelReads;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Do it later" and every outcome: the wallet is ready, onboarding ends. The check result does
  // not block it.
  const finish = () => {
    went.current = true;
    setReady(true);
  };
  const goToWallet = () => {
    leaving.current = true;
    setReady(false);
    ob.reset();
    setHoldOnboarding(false);
  };

  const view = viewOf(check.state, check.status?.reasonCode);
  const icon = view.check ? <StepIcon name="profile" /> : <StepIcon name="verify" />;

  return (
    <>
      <StepScreen
        done={steps.done}
        next={steps.next}
        icon={icon}
        title={VERIFY_STEP_NAME}
        body={view.body}
        actions={
          view.check ? (
            <>
              <ValuButton
                label={view.button}
                onPress={check.verify}
                loading={check.busy || !check.settled}
                testID="verify-now"
              />
              <TextLink label="Do it later" onPress={finish} testID="verify-later" />
            </>
          ) : (
            <ValuButton label={view.button} onPress={finish} testID="verify-continue" />
          )
        }
      />
      <Sheet {...check.sheetProps} icon={<Icon name="shieldAlert" />} />
      <Sheet
        visible={ready}
        onClose={goToWallet}
        icon={<Icon name="key" />}
        title="Your wallet is ready"
        body="You can now receive and send funds."
        testID="ready-sheet"
        buttons={[{label: 'Go to wallet', variant: 'accent', onPress: goToWallet, testID: 'ready-go'}]}
      />
    </>
  );
}
