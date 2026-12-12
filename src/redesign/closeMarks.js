// Timing marks for the Scan QR close (iPhone fault, 2026-12-12: the X press froze about 1 s before
// the sheet closed). One switch: CLOSE_MARKS. When it is true, the app writes one line per mark to
// Documents/close3-marks.log (ms since 1970, then the mark name; no user data). The patched
// react-native-vision-camera (patches/) writes its native marks to Documents/close3-native.log, only
// while close3-marks.log exists. When the switch is off, the app deletes both files at start. Pull
// them from a phone with `xcrun devicectl device copy from`.
import RNFS from 'react-native-fs';

export const CLOSE_MARKS = true;

const PATH = `${RNFS.DocumentDirectoryPath}/close3-marks.log`;
const NATIVE_PATH = `${RNFS.DocumentDirectoryPath}/close3-native.log`;
const MAX_BYTES = 256 * 1024;
let queue = Promise.resolve();

const removeFiles = () => Promise.all([PATH, NATIVE_PATH].map(path => RNFS.unlink(path).catch(() => {})));

if (!CLOSE_MARKS) removeFiles();

// Called when the Scan QR screen opens: the files start again when they are over 256 KB.
export function closeMarksTrim() {
  if (!CLOSE_MARKS) return;
  queue = queue
    .then(() => Promise.all([PATH, NATIVE_PATH].map(path => RNFS.stat(path).then(st => Number(st.size), () => 0))))
    .then(sizes => (sizes.some(size => size > MAX_BYTES) ? removeFiles() : undefined))
    .catch(() => {});
}

export function closeMark(name) {
  if (!CLOSE_MARKS) return;
  const line = `${Date.now()} js ${name}\n`;
  queue = queue.then(() => RNFS.appendFile(PATH, line, 'utf8')).catch(() => {});
}

// Frame gaps for 2 s after the press: the largest gap between two animation frames shows a blocked
// UI for that long.
export function closeMarkFrames(name) {
  if (!CLOSE_MARKS) return;
  const start = Date.now();
  let last = start;
  let worst = 0;
  let worstAt = start;
  const tick = () => {
    const now = Date.now();
    if (now - last > worst) {
      worst = now - last;
      worstAt = last;
    }
    last = now;
    if (now - start < 2000) requestAnimationFrame(tick);
    else closeMark(`${name}: largest frame gap ${worst} ms, from ${worstAt}`);
  };
  requestAnimationFrame(tick);
}
