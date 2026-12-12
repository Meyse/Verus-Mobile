// Copy a value: `copied` is true for a moment after `copy()`, so the label and icon can turn to
// "Copied" (Verus Mobile CopyAction). Used by CopyButton and by the "Copy address" button of Receive. Addresses and transaction ids are sensitive: nothing logs them.
import {useEffect, useRef, useState} from 'react';
import {AccessibilityInfo, Clipboard} from 'react-native';

const COPIED_MS = 1400;

export function useCopy(value) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => {
    setCopied(false);
    return () => clearTimeout(timer.current);
  }, [value]);
  const copy = () => {
    if (!value) return;
    Clipboard.setString(value);
    clearTimeout(timer.current);
    setCopied(true);
    AccessibilityInfo.announceForAccessibility?.('Copied');
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return {copied, copy};
}
