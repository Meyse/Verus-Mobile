var RNFS = require('react-native-fs');
import { Platform } from 'react-native'
import { ATTESTATION_DATA_STORAGE_INTERNAL_KEY } from '../../../env/index'
import { PASSWORD_MIGRATION_STORAGE_INTERNAL_KEY, SecureStorage } from '../keychain/secureStore'

// The attestation file holds the encrypted credentials of EVERY account on the phone, keyed by
// account hash. Rules (credential file safety, 2026-12-12):
// - A read that fails for any reason other than "the file is not there" is an error, and nothing is
//   written. Android react-native-fs reports every failed open (also "too many open files") as
//   ENOENT, so an ENOENT is checked with exists() before it counts as "no file".
// - A file that was read but is damaged (empty, cut, not a JSON object), when no complete copy is
//   there (neither the live nor the temporary file parses): the store counts as empty, and the next
//   save first moves each damaged file aside (<name>.damaged-<time>, the 3 newest of each name are
//   kept), then writes a new file. A complete copy always wins; a file that could not be read is
//   never "damaged" (it stops the write, as above).
// - On Android the temporary file is synced to storage (fsync, patches/react-native-fs+2.18.0.patch)
//   before the rename makes it live, and the rename is synced too (fsync of the directory; a failed
//   rename rejects, no copy): a save resolves only when the new file survives a power loss.
// - Every read, write, delete, reset and repair runs under the one lock (withAttestationLock).
// - A write puts the complete new file under the temporary name first and checks it, then replaces
//   the live file. On Android, moveFile is a rename that replaces the live file in one step: the live
//   file is never removed first, and it never copies. On iOS, moveFile refuses an existing target, so the live file is
//   removed just before the move; until the move ends, the complete new file is the temporary one,
//   and the reader takes it.
// - The reader prefers the live file when it is a complete JSON object, else a complete temporary
//   file (an interrupted move or copy), else it stops. A file is judged by a full parse only. A read
//   that takes the temporary file puts it in place (an older app version reads the live file only).
// - A save writes only when both files are as its read found them (a file that seemed absent and
//   is back stops it), never while a password change journal is pending (its recovery would put the
//   earlier copy back over the save), and it leaves no temporary file behind.

// A file that is there (or may be there) but could not be read, or that changed between the read
// and the write of a save.
export const ATTESTATION_READ_ERROR = 'ATTESTATION_READ_ERROR';
// A password change journal is pending (startup recovery finishes it): no save.
export const ATTESTATION_PASSWORD_CHANGE_PENDING = 'ATTESTATION_PASSWORD_CHANGE_PENDING';
// The temporary file did not hold what was written: nothing was replaced.
export const ATTESTATION_WRITE_ERROR = 'ATTESTATION_WRITE_ERROR';

const codedError = (code, message) => Object.assign(new Error(message), {code});

// The text for the user when a credentials file step failed with one of these codes, else null.
// The messages above are written for the user.
export const attestationFileErrorText = error =>
  [ATTESTATION_READ_ERROR, ATTESTATION_WRITE_ERROR, ATTESTATION_PASSWORD_CHANGE_PENDING].includes(error?.code)
    ? error.message
    : null;

const attestationFilePath = extension =>
  RNFS.DocumentDirectoryPath + `/${ATTESTATION_DATA_STORAGE_INTERNAL_KEY}.${extension}`;

// One lock for every operation on the attestation file (per-account saves and deletes, reads, the
// password journal, which holds it from its copy of the file to its commit, and its recovery).
// Not reentrant: code that holds it uses the *Unlocked functions.
let attestationLock = Promise.resolve();
export const withAttestationLock = operation => {
  const run = attestationLock.then(operation, operation);
  attestationLock = run.catch(() => {});
  return run;
};

// react-native-fs reads the bytes natively, then decodes UTF-8 in JS: these errors (utf8 package,
// no code) come after a read that worked, so the file is there and its content is damaged.
const UTF8_DECODE_ERRORS = [
  'Invalid UTF-8 detected',
  'Invalid continuation byte',
  'Invalid byte index',
];
const isUtf8DecodeError = err =>
  err?.code == null &&
  typeof err?.message === 'string' &&
  (UTF8_DECODE_ERRORS.includes(err.message) || /^Lone surrogate U\+[0-9A-F]+ is not a scalar value$/.test(err.message));
// Stands for the content of a file that was read but is not UTF-8 text (never parses as JSON).
const UNDECODABLE = '\u0000credentials file content is not UTF-8';

// The text of a file, or null when the file is not there. Any other failure throws.
// Residual (owner decision 2026-12-12, no marker file): when exists() also reports a file as absent
// while it is there, the file counts as absent here, and a save can write over it.
const readFileText = async path => {
  let text;
  try {
    text = await RNFS.readFile(path, 'utf8');
  } catch (err) {
    if (isUtf8DecodeError(err)) return UNDECODABLE;
    if (err?.code !== 'ENOENT') {
      throw codedError(ATTESTATION_READ_ERROR, 'The credentials file could not be read');
    }
    let exists;
    try {
      exists = await RNFS.exists(path);
    } catch (existsError) {
      throw codedError(ATTESTATION_READ_ERROR, 'The credentials file could not be read');
    }
    if (exists !== false) {
      throw codedError(ATTESTATION_READ_ERROR, 'The credentials file could not be read');
    }
    return null;
  }
  // iOS resolves with no content when the file is there but its contents could not be read.
  if (typeof text !== 'string') {
    throw codedError(ATTESTATION_READ_ERROR, 'The credentials file could not be read');
  }
  return text;
};

// The JSON object of a text, or null (empty, cut, not an object).
const parseObject = text => {
  if (typeof text !== 'string' || text.trim() === '') return null;
  try {
    const parsed = JSON.parse(text);
    return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return null;
  }
};

// The live file and the temporary file as they are now: {liveText, liveData, tempText, tempData}.
// Text null: not there. Data null: not a complete JSON object.
// A temporary file that could not be read beside a complete live file: the live file counts, and
// a save writes the temporary name again (a failure there stops the save).
const UNREADABLE = Symbol('unreadable temporary file');
const readBothUnlocked = async () => {
  const liveText = await readFileText(attestationFilePath('txt'));
  let tempText;
  try {
    tempText = await readFileText(attestationFilePath('tmp'));
  } catch (error) {
    if (liveText == null || parseObject(liveText) == null) throw error;
    tempText = UNREADABLE;
  }
  return {
    liveText,
    liveData: liveText == null ? null : parseObject(liveText),
    tempText,
    tempData: tempText == null || tempText === UNREADABLE ? null : parseObject(tempText),
  };
};

const sameFiles = (a, b) => a.liveText === b.liveText && a.tempText === b.tempText;

// True when a file was read but neither file is a complete JSON object: no complete copy is there.
// Both texts are file contents (readBothUnlocked throws for a file that could not be read, and
// keeps an unreadable temporary file only beside a complete live file).
const damagedWithoutCopy = ({liveText, liveData, tempText, tempData}) =>
  liveData == null &&
  tempData == null &&
  tempText !== UNREADABLE &&
  (liveText != null || tempText != null);

// All accounts' data of a read: the complete live file, else the complete temporary file, else {}
// (no file, or only damaged files: see damagedWithoutCopy).
const dataOf = ({liveData, tempData}) => {
  if (liveData != null) return liveData;
  if (tempData != null) return tempData;
  return {};
};

const DAMAGED_KEPT = 3;
const DAMAGED_MARK = '.damaged-';
const DAMAGED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-\d+)?$/;

// Moves each damaged file of a read aside to <name>.damaged-<time> beside it (never deletes it), then
// removes the oldest of those copies past the 3 newest of each name. A move that fails throws, and
// the save stops; a failed removal of an old copy is only logged. The caller holds the lock.
const moveDamagedAside = async files => {
  const time = new Date(Date.now()).toISOString().replace(/[:.]/g, '-');
  const moved = [];
  const kept = new Set();
  for (const [text, extension] of [[files.liveText, 'txt'], [files.tempText, 'tmp']]) {
    if (text == null) continue;
    const from = attestationFilePath(extension);
    let to = `${from}${DAMAGED_MARK}${time}`;
    for (let n = 1; await RNFS.exists(to); n++) to = `${from}${DAMAGED_MARK}${time}-${n}`;
    await RNFS.moveFile(from, to);
    moved.push(extension);
    kept.add(to.slice(to.lastIndexOf('/') + 1));
  }
  // No file content in the log.
  console.warn(`Credentials file damaged with no complete copy: ${moved.join(' and ')} moved aside, a new file is written`);
  try {
    const entries = await RNFS.readDir(RNFS.DocumentDirectoryPath);
    for (const extension of ['txt', 'tmp']) {
      const prefix = `${ATTESTATION_DATA_STORAGE_INTERNAL_KEY}.${extension}${DAMAGED_MARK}`;
      // Only copies made here (the time format), never one moved just now (a clock set back
      // makes it sort before older copies).
      const copies = entries
        .filter(entry => typeof entry?.name === 'string' && entry.name.startsWith(prefix))
        .map(entry => entry.name)
        .filter(name => DAMAGED_TIME.test(name.slice(prefix.length)))
        .sort()
        .reverse();
      const newestFirst = [...copies.filter(name => kept.has(name)), ...copies.filter(name => !kept.has(name))];
      for (const name of newestFirst.slice(DAMAGED_KEPT)) {
        await RNFS.unlink(`${RNFS.DocumentDirectoryPath}/${name}`);
      }
    }
  } catch (e) {
    console.warn('Old damaged credentials files could not be removed');
  }
};

// All accounts' data (see dataOf); a file that could not be read throws ATTESTATION_READ_ERROR.
// Damaged files with no complete copy read as {} and stay as they are until the next save.
// The only complete copy under the temporary name is put in place (best effort). The caller holds
// the lock.
export const loadAttestationDataUnlocked = async () => {
  const files = await readBothUnlocked();
  const data = dataOf(files);
  // No complete live file: a second read must find both files as the first did. Else (a live file
  // that seemed absent for one lookup is back) that read is no snapshot to act on: a password
  // change would write it over the live file, or skip credentials it did not see. A second read
  // that fails stops too.
  if (files.liveData == null && !sameFiles(await readBothUnlocked(), files)) {
    throw codedError(ATTESTATION_READ_ERROR, 'The credentials file changed while it was read');
  }
  if (files.liveData == null && files.tempData != null) {
    try {
      await replaceLiveWithTemporary();
    } catch (e) {
      console.warn('The complete temporary credentials file could not be put in place');
    }
  }
  return data;
};

export const loadAttestationData = () => withAttestationLock(loadAttestationDataUnlocked);

// Replaces the live file with the temporary file. Android: one rename (it replaces the target),
// with sync (react-native-fs patch): a failed rename rejects (never the copy of moveFile), and the
// directory is synced (fsync) before the promise resolves, so a power loss cannot roll the rename
// back after the save was acknowledged (a password change writes its committed marker next).
// iOS: the move refuses an existing target, so the live file goes first.
const replaceLiveWithTemporary = async () => {
  const tempPath = attestationFilePath('tmp');
  const livePath = attestationFilePath('txt');
  if (Platform.OS === 'android') {
    await RNFS.moveFile(tempPath, livePath, {sync: true});
    return;
  }
  if (await RNFS.exists(livePath)) {
    await RNFS.unlink(livePath);
  }
  await RNFS.moveFile(tempPath, livePath);
};

// Writes all accounts' data (a complete snapshot). The caller holds the lock. On any failure the
// files stay as they are: a temporary file is never removed here, since it can be the only
// complete copy. expected: the files as the caller read them; when they are not so now, nothing
// is written.
export const storeAttestationData = async (data, expected = null) => {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Attestation data store function expected object, received ${typeof data}`)
  }
  const tempPath = attestationFilePath('tmp');
  try {
    const jsonString = JSON.stringify(data);
    // A complete temporary file and no complete live file (a move or a copy that stopped): it is
    // the only complete copy. Put it in place before the temporary name is written over.
    const files = await readBothUnlocked();
    if (expected != null && !sameFiles(files, expected)) {
      throw codedError(ATTESTATION_READ_ERROR, 'The credentials file changed while it was read');
    }
    if (files.liveData == null && files.tempData != null) await replaceLiveWithTemporary();
    // Only damaged files and no complete copy: they go aside first (the store counted as empty).
    if (damagedWithoutCopy(files)) await moveDamagedAside(files);
    // sync: Android puts the bytes on storage before the promise resolves (react-native-fs patch);
    // iOS ignores it (createFileAtPath writes the file atomically). Then check that the file holds
    // the whole text before it replaces the live file.
    await RNFS.writeFile(tempPath, jsonString, {encoding: 'utf8', sync: true});
    if ((await readFileText(tempPath)) !== jsonString) {
      throw codedError(ATTESTATION_WRITE_ERROR, 'The credentials file could not be written');
    }
    await replaceLiveWithTemporary();
    return data;
  } catch (error) {
    throw Object.assign(new Error(`Failed to store attestation data: ${error.message}`), {code: error?.code});
  }
};

const assertNoPasswordChangePending = async () => {
  if ((await SecureStorage.getItem(PASSWORD_MIGRATION_STORAGE_INTERNAL_KEY)) != null) {
    throw codedError(
      ATTESTATION_PASSWORD_CHANGE_PENDING,
      'A password change is not finished. Restart the app and try again.',
    );
  }
};

// Reads, changes and writes all accounts' data under the lock. change(all) returns the new data,
// or undefined for "no change". A file that cannot be read, or a pending password change, stops it.
// "No change" still rewrites the data when a temporary file is left beside a complete live file
// (a save that stopped): it could hold an entry that is no longer in the live file.
const updateAllUnderLock = change =>
  withAttestationLock(async () => {
    await assertNoPasswordChangePending()
    const files = await readBothUnlocked()
    const all = { ...dataOf(files) }
    const next = await change(all)
    if (next !== undefined) return storeAttestationData(next, files)
    if (files.liveData != null && files.tempText != null) return storeAttestationData(all, files)
    return all
  })

export const storeAttestationDataForUser = (data, accountHash) =>
  updateAllUnderLock(all => ({ ...all, [accountHash]: data })).then(all => all[accountHash])

// Reads, changes and writes the entry of one account under the file lock. update(entry) returns
// the new entry (entry: the stored one, or the default). A file that cannot be read stops it, and
// nothing is written. Returns the stored entry.
export const updateAttestationDataForUser = (accountHash, update) =>
  updateAllUnderLock(async all => {
    const current = all[accountHash] == null
      ? { attestations_provisioned: null }
      : all[accountHash]
    return { ...all, [accountHash]: await update(current) }
  }).then(all => all[accountHash])

// Removes the entry of one account. No entry: nothing is written. A file that cannot be read
// throws (the entry may be there).
export const deleteAttestationDataForUser = (accountHash) =>
  updateAllUnderLock(all => {
    if (!Object.prototype.hasOwnProperty.call(all, accountHash)) return undefined
    const next = { ...all }
    delete next[accountHash]
    return next
  }).then(() => undefined)

export const loadAttestationDataForUser = async (accountHash) => {
  try {
    const allAttestationData = await loadAttestationData()

    if (allAttestationData[accountHash] == null)
      return {
        attestations_provisioned: null
      };
    else return allAttestationData[accountHash];
  } catch (error) {
    // The file stays as it is: every write reads it again and stops while it cannot be read.
    console.error('Failed to load attestation data for user, returning default:', error.message);
    return {
      attestations_provisioned: null
    };
  }
};

// Removes the entry of one account. Never touches the other accounts: when the file cannot be read,
// nothing is written and the result is false.
export const clearCorruptedAttestationDataForUser = async (accountHash) => {
  try {
    await deleteAttestationDataForUser(accountHash)
    console.log('Cleared corrupted attestation data for user');
    return true;
  } catch (error) {
    console.error('Failed to clear corrupted attestation data:', error.message);
    return false;
  }
};
