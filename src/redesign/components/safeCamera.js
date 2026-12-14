// The camera library behind a guard. react-native-vision-camera reads its native modules when it
// loads; on a device where that fails (Android 17 with CameraX 1.5.0-alpha03: the native module
// CameraDevices throws on the first read, then gives undefined) the load throws. In the app that
// throw does not reach a try/catch around require: Metro reports it as a fatal error (fatal in a
// release build). So the native side is probed first, the same way the library reads it, and the
// library is required only when the probe passes. Then the scanners show their "no camera" state
// instead of taking the page or the app down. The first outcome is kept for the whole run.
import React, {useCallback, useEffect, useState} from 'react';
import {AppState, NativeModules} from 'react-native';

let loaded; // undefined: not tried yet; null: failed; else the module

// What the library reads when it loads (CameraDevices.ts, NativeCameraModule.ts).
function nativeSideWorks() {
  try {
    if (NativeModules.CameraView == null) return false;
    const devices = NativeModules.CameraDevices;
    return devices != null && Array.isArray(devices.getConstants()?.availableCameraDevices);
  } catch (e) {
    return false;
  }
}

export function cameraLib() {
  if (loaded === undefined) {
    loaded = null;
    if (nativeSideWorks()) {
      try {
        // Metro may return undefined here instead of throwing (it reports the fault as fatal).
        loaded = require('react-native-vision-camera') ?? null;
      } catch (e) {
        loaded = null;
      }
    }
  }
  return loaded;
}

// Camera permission status without throwing: 'unavailable' when the library or the call fails.
export function cameraPermissionStatus() {
  try {
    return cameraLib()?.Camera.getCameraPermissionStatus() ?? 'unavailable';
  } catch (e) {
    return 'unavailable';
  }
}

// 'unavailable' when there is no library; a rejected request (Android: NO_ACTIVITY) is 'denied'.
export async function requestCameraPermission() {
  const lib = cameraLib();
  if (!lib) return 'unavailable';
  try {
    return (await lib.Camera.requestCameraPermission()) ?? 'denied';
  } catch (e) {
    return 'denied';
  }
}

// Native start faults of the view (onError) after which the camera cannot run. Not fatal:
// 'session/camera-not-ready' (the camera is still starting), 'capture/*' (photo and video, unused
// here), 'permission/*' (the permission state shows that), 'unknown/unknown'.
// Also not fatal: 'device/camera-already-in-use' and 'system/max-cameras-in-use': another app holds
// the camera for a time, and the preview must come back when that app lets go.
const FATAL = new Set([
  'device/no-device',
  'device/invalid-device',
  'device/configuration-error',
  'device/fatal-error',
  'device/camera-not-available-on-simulator',
  'session/hardware-cost-too-high',
  'session/invalid-output-configuration',
  'session/no-outputs',
  'system/camera-module-not-found',
  'system/camera-is-restricted',
  'system/no-camera-manager',
  'system/view-not-found',
]);
export function isFatalCameraError(error) {
  const code = error?.code;
  return typeof code === 'string' && (FATAL.has(code) || code.startsWith('code-scanner/'));
}

const NONE = {device: null, hasPermission: false, requestPermission: () => {}, scanner: undefined};

class Boundary extends React.Component {
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  componentDidCatch() {
    this.props.onFail?.();
  }
  render() {
    return this.state.failed ? this.props.fallback ?? null : this.props.children;
  }
}

// The live hooks live here, under the Boundary: a throw in one of them unmounts this component
// and the screen gets "no camera"; no hook is skipped.
function Live({position, scan, children}) {
  const lib = cameraLib();
  const device = lib.useCameraDevice(position);
  const scanner = lib.useCodeScanner(scan);
  const [hasPermission, setHasPermission] = useState(() => cameraPermissionStatus() === 'granted');
  useEffect(() => {
    // The user may allow the camera in Settings.
    const listener = AppState.addEventListener('change', () => setHasPermission(cameraPermissionStatus() === 'granted'));
    return () => listener.remove();
  }, []);
  const requestPermission = useCallback(async () => {
    const granted = (await requestCameraPermission()) === 'granted';
    setHasPermission(granted);
    return granted;
  }, []);
  return children({device: device ?? null, hasPermission, requestPermission, scanner, fail: undefined});
}

// Gives its render function {device, hasPermission, requestPermission, scanner, fail}: the camera
// of the library, or "no camera" (device null) when the library fails to load, to list the
// cameras, or to draw. `fail` switches to "no camera" (a fault the view reports).
export function CameraScope({position, scan, children}) {
  const [failed, setFailed] = useState(false);
  const fail = () => setFailed(true);
  const none = () => children({...NONE, fail});
  if (failed || !cameraLib()) return none();
  return (
    <Boundary fallback={none()}>
      <Live position={position} scan={scan}>
        {state => children({...state, fail})}
      </Live>
    </Boundary>
  );
}

// The camera view; a fault while it draws, or a fatal start fault it reports, leaves the screen
// in its "no camera" state.
export function SafeCamera({onFail, ...props}) {
  const Camera = cameraLib()?.Camera;
  if (!Camera) return null;
  return (
    <Boundary onFail={onFail}>
      <Camera {...props} onError={error => isFatalCameraError(error) && onFail?.()} />
    </Boundary>
  );
}
