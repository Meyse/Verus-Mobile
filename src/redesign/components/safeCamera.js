// The camera library behind a guard. react-native-vision-camera reads its native module when it
// loads; on a device where that fails (Android 17 with CameraX 1.5.0-alpha03: NullPointerException
// in CameraDevices) the load throws. Then the scanners show their "no camera" state instead of
// taking the page or the app down. The result of the first load is kept for the whole run, so the
// hooks below are called the same way on every render.
import React, {useState} from 'react';

let loaded; // undefined: not tried yet; null: failed; else the module

export function cameraLib() {
  if (loaded === undefined) {
    try {
      loaded = require('react-native-vision-camera');
    } catch (e) {
      loaded = null;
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

export async function requestCameraPermission() {
  try {
    return (await cameraLib()?.Camera.requestCameraPermission()) ?? 'unavailable';
  } catch (e) {
    return 'unavailable';
  }
}

const NONE = {device: null, hasPermission: false, requestPermission: () => {}, scanner: undefined};

function useLive(position, scan) {
  const lib = cameraLib();
  return {
    device: lib.useCameraDevice(position),
    ...lib.useCameraPermission(),
    scanner: lib.useCodeScanner(scan),
  };
}

// Device, permission and code scanner of the library, or "no camera" (device null) when the
// library fails to load, to list the cameras, or to draw.
export function useSafeCamera(position, scan) {
  const [failed, setFailed] = useState(false);
  let state = NONE;
  if (cameraLib()) {
    try {
      state = useLive(position, scan);
    } catch (e) {
      state = NONE;
    }
  }
  return {...state, device: failed ? null : state.device ?? null, fail: () => setFailed(true)};
}

class Boundary extends React.Component {
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  componentDidCatch() {
    this.props.onFail?.();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// The camera view; a fault while it draws leaves the screen in its "no camera" state.
export function SafeCamera({onFail, ...props}) {
  const Camera = cameraLib()?.Camera;
  if (!Camera) return null;
  return (
    <Boundary onFail={onFail}>
      <Camera {...props} />
    </Boundary>
  );
}
