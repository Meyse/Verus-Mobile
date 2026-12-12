var RNFS = require('react-native-fs');
import { Platform } from 'react-native'
import { ATTESTATION_DATA_STORAGE_INTERNAL_KEY } from '../../../env/index'

// The attestation file holds the encrypted credentials of EVERY account on the phone, keyed by
// account hash. Rules (credential file safety, 2026-12-12):
// - A read that fails for any reason other than "the file is not there" is an error, and nothing is
//   written. Android react-native-fs reports every failed open (also "too many open files") as
//   ENOENT, so an ENOENT is checked with exists() before it counts as "no file".
// - Every read, write, delete, reset and repair runs under the one lock (withAttestationLock).
// - A write puts the complete new file under the temporary name first and checks it, then replaces
//   the live file. On Android, moveFile is a rename that replaces the live file in one step: the live
//   file is never removed first. On iOS, moveFile refuses an existing target, so the live file is
//   removed just before the move; until the move ends, the complete new file is the temporary one,
//   and the reader takes it.
// - The reader prefers the live file when it is a complete JSON object, else a complete temporary
//   file (an interrupted move or copy), else it stops. A file is judged by a full parse only.

// A file that is there but is not a JSON object (and no complete temporary copy either).
export const ATTESTATION_PARSE_ERROR = 'ATTESTATION_PARSE_ERROR';
// A file that is there (or may be there) but could not be read.
export const ATTESTATION_READ_ERROR = 'ATTESTATION_READ_ERROR';
// The temporary file did not hold what was written: nothing was replaced.
export const ATTESTATION_WRITE_ERROR = 'ATTESTATION_WRITE_ERROR';

const codedError = (code, message) => Object.assign(new Error(message), {code});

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

// The text of a file, or null when the file is not there. Any other failure throws.
const readFileText = async path => {
  let text;
  try {
    text = await RNFS.readFile(path, 'utf8');
  } catch (err) {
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
const readBothUnlocked = async () => {
  const liveText = await readFileText(attestationFilePath('txt'));
  const liveData = liveText == null ? null : parseObject(liveText);
  if (liveData != null) return {liveText, liveData, tempText: undefined, tempData: null};
  const tempText = await readFileText(attestationFilePath('tmp'));
  const tempData = tempText == null ? null : parseObject(tempText);
  return {liveText, liveData, tempText, tempData};
};

// All accounts' data. No file at all: {}. A damaged file with no complete temporary copy throws
// ATTESTATION_PARSE_ERROR; a file that could not be read throws ATTESTATION_READ_ERROR.
// The caller holds the lock.
export const loadAttestationDataUnlocked = async () => {
  const {liveText, liveData, tempText, tempData} = await readBothUnlocked();
  if (liveData != null) return liveData;
  if (tempData != null) return tempData;
  if (liveText == null && tempText == null) return {};
  // No file content and no parser text in the log: the file holds account data.
  console.error('Failed to parse attestation data JSON.');
  throw codedError(ATTESTATION_PARSE_ERROR, 'Failed to parse attestation data');
};

export const loadAttestationData = () => withAttestationLock(loadAttestationDataUnlocked);

// Replaces the live file with the temporary file. Android: one rename (it replaces the target).
// iOS: the move refuses an existing target, so the live file goes first.
const replaceLiveWithTemporary = async () => {
  const tempPath = attestationFilePath('tmp');
  const livePath = attestationFilePath('txt');
  if (Platform.OS !== 'android' && (await RNFS.exists(livePath))) {
    await RNFS.unlink(livePath);
  }
  await RNFS.moveFile(tempPath, livePath);
};

// Writes all accounts' data (a complete snapshot). The caller holds the lock. On any failure the
// files stay as they are: a temporary file is never removed here, since it can be the only
// complete copy.
export const storeAttestationData = async data => {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Attestation data store function expected object, received ${typeof data}`)
  }
  const tempPath = attestationFilePath('tmp');
  try {
    const jsonString = JSON.stringify(data);
    // A complete temporary file and no complete live file (a move or a copy that stopped): it is
    // the only complete copy. Put it in place before the temporary name is written over.
    const {liveData, tempData} = await readBothUnlocked();
    if (liveData == null && tempData != null) await replaceLiveWithTemporary();
    await RNFS.writeFile(tempPath, jsonString, 'utf8');
    // react-native-fs has no sync: at least check that the file holds the whole text before it
    // replaces the live file.
    if ((await readFileText(tempPath)) !== jsonString) {
      throw codedError(ATTESTATION_WRITE_ERROR, 'The credentials file could not be written');
    }
    await replaceLiveWithTemporary();
    return data;
  } catch (error) {
    throw Object.assign(new Error(`Failed to store attestation data: ${error.message}`), {code: error?.code});
  }
};

// Removes both files (no production caller). Temporary file first: it must not come back as the
// file after the live file is gone.
export const clearAllAttestationData = () =>
  withAttestationLock(async () => {
    for (const extension of ['tmp', 'txt']) {
      const path = attestationFilePath(extension);
      if (await RNFS.exists(path)) await RNFS.unlink(path);
    }
  });

// Reads, changes and writes all accounts' data under the lock. change(all) returns the new data,
// or undefined for "no change" (nothing is written). A file that cannot be read stops it.
const updateAllUnderLock = change =>
  withAttestationLock(async () => {
    const all = { ...(await loadAttestationDataUnlocked()) }
    const next = await change(all)
    if (next === undefined) return all
    return storeAttestationData(next)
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
