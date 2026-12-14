// Valu Proof of Personhood in the new UI: the four steps on the onboarding step screen
// (StepScreen: done steps, the current step, next steps, one button). iOS: a pushed screen with
// the shared glass back button. Android: a full-screen page with the back arrow.
// Verify identity opens the native Sumsub screens (utils/sumsub/sumsubSdk.js). Get your proof
// asks the Valu server for the credential offer, which opens the Receive Credential sheet.
// Purchase and Register VerusID stay on the old Valu page (old wallet UI) for now: the new
// navigation cannot open that page, and its purchase and VerusID code is not part of this screen.
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AccessibilityInfo} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {useSelector, useStore} from 'react-redux';
import StepScreen from '../components/StepScreen';
import StepIcon from '../components/StepIcons';
import Icon from '../components/Icon';
import Sheet from '../components/Sheet';
import ValuButton from '../components/ValuButton';
import {useAfterDismiss} from '../components/useAfterDismiss';
import {setRedesignEnabled} from '../state/redesignState';
import ValuProvider from '../../utils/services/ValuProvider';
import {
  SUMSUB_OUTCOME,
  isSumsubOffline,
  isSumsubTokenRouteMissing,
  launchSumsubSdk,
} from '../../utils/sumsub/sumsubSdk';
import {updateDeeplinkUrl} from '../../actions/actions/deeplink/dispatchers/deeplinkListener';
import {STEP, STEP_NAMES, isOfferDeeplink, loadProofStatus, stepList} from './proofOfPersonhoodStatus';

// Fixed texts only: never an SDK or server message, a token or a URL.
const COPY = {
  loadingTitle: 'Proof of Personhood',
  loadingBody: 'Checking your progress.',
  statusError: 'The wallet could not reach Valu. Check your connection and try again.',
  oldUi: 'This step is in the old wallet UI for now. Open Proof of Personhood on its Home screen.',
  verify: 'Check your ID document and your face with Sumsub. It takes a few minutes.',
  inReview: 'Your identity check is in review. We issue your proof once it is approved.',
  declined: 'Your identity check was declined. You can try again.',
  rejected: 'Your identity check was rejected.',
  proof: 'Your identity is verified. Add your proof to your credentials.',
  proofNotReady: 'Your proof is not ready yet. Try again in a minute.',
  linkId: 'Link your new VerusID in the old wallet UI first. Then come back here.',
  doneTitle: 'You have your proof',
  doneBody: 'Your Proof of Personhood is in Credentials.',
  startError: 'The identity check could not start',
  startErrorBody: 'Check your connection and try again.',
  offline: 'No internet connection',
  offlineBody: 'Check your connection and try again.',
  webOnly: 'The identity check opens on the web for now. Use Proof of Personhood in the old wallet UI.',
  proofError: 'Your proof could not be fetched',
  proofErrorBody: 'Check your connection and try again.',
};

const ICONS = {
  [STEP.PURCHASE]: <Icon name="shieldCheck" />,
  [STEP.REGISTER]: <Icon name="key" />,
  [STEP.VERIFY]: <StepIcon name="profile" />,
  [STEP.PROOF]: <StepIcon name="verify" />,
  [STEP.DONE]: <StepIcon name="verify" />,
};

// The text for an SDK outcome the server has not acted on yet. Undefined: no text.
const noteOfOutcome = ({outcome, status}) => {
  if (outcome === SUMSUB_OUTCOME.PENDING) return {text: COPY.inReview};
  if (outcome === SUMSUB_OUTCOME.REJECTED) {
    return status === 'TemporarilyDeclined' ? {text: COPY.declined, retry: true} : {text: COPY.rejected, final: true};
  }
  return undefined;
};

const openOldUi = () => setRedesignEnabled(false);

export default function ProofOfPersonhood({navigation}) {
  const [phase, setPhase] = useState('loading'); // loading | error | ready
  const [progress, setProgress] = useState({step: STEP.PURCHASE, paymentRequired: true});
  // The SDK said approved before the server moved on: show Get your proof already.
  const [approved, setApproved] = useState(false);
  // A text for one step: it shows only while that step is the current one.
  const [stepNote, setNote] = useState(null); // {step, text, retry?, final?, oldUi?}
  const [busy, setBusy] = useState(false);
  // The error sheet keeps its text while it closes.
  const [sheet, setSheet] = useState(null); // {title, body, retry?, oldUi?}
  const [sheetOpen, setSheetOpen] = useState(false);
  const after = useAfterDismiss();
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const store = useStore();

  const activeAccount = useSelector(state => state.authentication.activeAccount);
  const network = Object.keys(activeAccount?.testnetOverrides || {}).length > 0 ? 'VRSCTEST' : 'VRSC';
  const pendingIds = useSelector(state => state.channelStore_verusid?.pendingIds?.[network]);
  const hasPendingId = Object.keys(pendingIds || {}).length > 0;

  // Each read has a number; only the latest read changes the screen (an older read that ends
  // later would bring back an old step). Leaving the screen ends the reads in flight.
  const readId = useRef(0);
  // quiet: a refresh behind a shown step keeps the step on a failure.
  const reload = useCallback(async ({quiet = false} = {}) => {
    const id = ++readId.current;
    if (!quiet) setPhase('loading');
    try {
      const next = await loadProofStatus();
      if (!alive.current || id !== readId.current) return null;
      setProgress({step: next.step, paymentRequired: next.paymentRequired});
      setPhase('ready');
      return next;
    } catch (e) {
      if (alive.current && id === readId.current && !quiet) setPhase('error');
      return null;
    }
  }, []);

  // The screen is still open, focused and on the same account and session as when an action began.
  const sessionOf = useCallback(() => {
    const auth = store.getState().authentication;
    return `${auth.signedIn ? 1 : 0}:${auth.activeAccount?.accountHash}:${auth.sessionEpoch || 0}`;
  }, [store]);
  const stillHere = useCallback(
    session => alive.current && navigation.isFocused?.() !== false && sessionOf() === session,
    [navigation, sessionOf],
  );

  // Read the status on open and again on each return (after the credential offer is accepted).
  const loadedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      reload({quiet: loadedOnce.current});
      loadedOnce.current = true;
      return () => {
        readId.current += 1;
      };
    }, [reload]),
  );

  const step = approved && progress.step === STEP.VERIFY ? STEP.PROOF : progress.step;
  const note = stepNote?.step === step ? stepNote : null;

  // The screen reader hears the new step when it changes on this screen.
  const shownStep = useRef(null);
  useEffect(() => {
    if (phase !== 'ready') return;
    if (shownStep.current && shownStep.current !== step) {
      AccessibilityInfo.announceForAccessibility?.(step === STEP.DONE ? COPY.doneTitle : STEP_NAMES[step]);
    }
    shownStep.current = step;
  }, [phase, step]);
  useEffect(() => {
    if (note?.text) AccessibilityInfo.announceForAccessibility?.(note.text);
  }, [note]);

  const showError = useCallback(error => {
    setSheet(error);
    setSheetOpen(true);
  }, []);

  const verify = useCallback(async () => {
    setNote(null);
    setBusy(true);
    const session = sessionOf();
    let result;
    try {
      // Back while the token loads: the SDK screens do not open on the screen under this one.
      result = await launchSumsubSdk(ValuProvider.getSumsubSdkToken, {}, {shouldLaunch: () => stillHere(session)});
    } catch (error) {
      if (!alive.current) return;
      setBusy(false);
      if (isSumsubOffline(error)) {
        showError({title: COPY.offline, body: COPY.offlineBody, retry: 'verify'});
      } else if (isSumsubTokenRouteMissing(error)) {
        showError({title: COPY.startError, body: COPY.webOnly, oldUi: true});
      } else {
        showError({title: COPY.startError, body: COPY.startErrorBody, retry: 'verify'});
      }
      return;
    }
    // As the old page: read the server status again once the SDK screens close.
    await reload({quiet: true});
    if (!alive.current) return;
    setBusy(false);
    if (result.outcome === SUMSUB_OUTCOME.APPROVED) {
      setApproved(true);
    } else if (result.outcome === SUMSUB_OUTCOME.ERROR) {
      // result.message is a fixed text of sumsubSdk.js (never the SDK's errorMsg).
      showError({title: COPY.startError, body: result.message || COPY.startErrorBody, retry: 'verify'});
    } else {
      const outcomeNote = noteOfOutcome(result);
      setNote(outcomeNote ? {...outcomeNote, step: STEP.VERIFY} : null);
    }
  }, [reload, sessionOf, showError, stillHere]);

  const getProof = useCallback(async () => {
    setNote(null);
    if (hasPendingId) {
      setNote({text: COPY.linkId, oldUi: true, step: STEP.PROOF});
      return;
    }
    setBusy(true);
    const session = sessionOf();
    if (progress.step !== STEP.PROOF) {
      const fresh = await reload({quiet: true});
      if (!alive.current) return;
      if (!fresh) {
        setBusy(false);
        showError({title: COPY.proofError, body: COPY.proofErrorBody, retry: 'proof'});
        return;
      }
      if (fresh.step !== STEP.PROOF) {
        setBusy(false);
        if (fresh.step !== STEP.DONE) setNote({text: COPY.proofNotReady, step: STEP.PROOF});
        return;
      }
    }
    try {
      // The same call as the old page: the reply is the credential offer deeplink.
      const reply = await ValuProvider.getValuAttestationStatus();
      if (!reply || reply.success === false || !isOfferDeeplink(reply.data)) throw new Error('offer');
      // The user left, or another account or session is open now: the offer is not opened.
      if (!stillHere(session)) return;
      updateDeeplinkUrl(reply.data);
    } catch (e) {
      if (alive.current) showError({title: COPY.proofError, body: COPY.proofErrorBody, retry: 'proof'});
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [hasPendingId, progress.step, reload, sessionOf, showError, stillHere]);

  // The sheet closes first; the next step runs once it is gone (iOS drops a screen presented
  // while a sheet is still leaving, and the SDK presents its own screen).
  const closeSheet = () => setSheetOpen(false);
  const retry = () => {
    const what = sheet?.retry;
    setSheetOpen(false);
    after.after('error', () => (what === 'proof' ? getProof() : verify()));
  };
  const sheetButtons = sheet?.oldUi
    ? [
        {label: 'Open old wallet UI', variant: 'accent', onPress: openOldUi, testID: 'pop-error-old-ui'},
        {label: 'Close', onPress: closeSheet, testID: 'pop-error-close'},
      ]
    : [
        {label: 'Try again', variant: 'accent', onPress: retry, testID: 'pop-error-retry'},
        {label: 'Close', onPress: closeSheet, testID: 'pop-error-close'},
      ];

  let title;
  let body;
  let action = null;
  if (phase === 'loading') {
    title = COPY.loadingTitle;
    body = COPY.loadingBody;
    action = <ValuButton label="Continue" loading testID="pop-loading" />;
  } else if (phase === 'error') {
    title = COPY.loadingTitle;
    body = COPY.statusError;
    action = <ValuButton label="Try again" onPress={() => reload()} testID="pop-reload" />;
  } else if (step === STEP.PURCHASE || step === STEP.REGISTER) {
    title = STEP_NAMES[step];
    body = COPY.oldUi;
    action = <ValuButton label="Open old wallet UI" onPress={openOldUi} testID="pop-old-ui" />;
  } else if (step === STEP.VERIFY) {
    title = STEP_NAMES[step];
    body = note?.text ?? COPY.verify;
    action = note?.final ? null : (
      <ValuButton label={note?.retry ? 'Try again' : 'Verify identity'} onPress={verify} loading={busy} testID="pop-verify" />
    );
  } else if (step === STEP.PROOF) {
    title = STEP_NAMES[step];
    body = note?.text ?? COPY.proof;
    action = note?.oldUi ? (
      <ValuButton label="Open old wallet UI" onPress={openOldUi} testID="pop-old-ui" />
    ) : (
      <ValuButton label="Get your proof" onPress={getProof} loading={busy} testID="pop-get-proof" />
    );
  } else {
    title = COPY.doneTitle;
    body = COPY.doneBody;
    action = <ValuButton label="Done" onPress={() => navigation.goBack()} testID="pop-done" />;
  }

  const steps = phase === 'ready' ? stepList(step, progress.paymentRequired) : {done: [], next: []};

  return (
    <>
      <StepScreen
        onBack={() => navigation.goBack()}
        pageTitle="Proof of Personhood"
        done={steps.done}
        next={steps.next}
        icon={phase === 'ready' ? ICONS[step] : null}
        title={title}
        body={body}
        actions={action}
      />
      <Sheet
        visible={sheetOpen}
        onClose={closeSheet}
        onDismiss={() => after.dismissed('error')}
        icon={<Icon name="shieldAlert" />}
        title={sheet?.title ?? COPY.startError}
        body={sheet?.body}
        buttons={sheetButtons}
        testID="pop-error-sheet"
      />
    </>
  );
}
