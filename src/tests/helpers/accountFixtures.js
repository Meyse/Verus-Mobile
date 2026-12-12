// Fixtures of the account switcher tests. Obvious test values only: no real phrase, key or address.
import AsyncStorage from '@react-native-async-storage/async-storage';
import Keychain from 'react-native-keychain';
import RNFS from 'react-native-fs';
import {
  PERSONAL_DATA_STORAGE_INTERNAL_KEY,
  SERVICE_STORAGE_INTERNAL_KEY,
  USER_DATA_STORAGE_INTERNAL_KEY,
} from '../../../env/index';
import {storeUser} from '../../utils/asyncStore/authDataStorage';
import {SecureStorage} from '../../utils/keychain/secureStore';
import {decryptkey, encryptkey} from '../../utils/seedCrypt';
import {hashAccountId} from '../../utils/crypto/hash';
import {initSession} from '../../utils/auth/authBox';
import store from '../../store';
import {
  authenticateUser,
  setAccounts,
  signIntoAuthenticatedAccount,
  signOut,
} from '../../actions/actionCreators';

export const P1 = 'fixture-password-one';
export const P2 = 'fixture-password-two';
export const Q = 'fixture-password-of-old-ui';
export const seedOf = name => `fixture seed of ${name}`;
export const personalOf = name => JSON.stringify({note: `personal of ${name}`});
export const serviceOf = name => JSON.stringify({token: `service of ${name}`});
export const hashOf = hashAccountId;

// The session credential lives in the Keychain: an in-memory Keychain for these tests.
export function installMemoryKeychain() {
  const items = new Map();
  Keychain.setInternetCredentials.mockImplementation(async (key, username, password) => {
    items.set(key, password);
    return true;
  });
  Keychain.getInternetCredentials.mockImplementation(async key =>
    items.has(key) ? {username: 'app', password: items.get(key)} : false,
  );
  Keychain.resetInternetCredentials.mockImplementation(async key => {
    items.delete(key);
    return true;
  });
  return items;
}

// The attestation file lives in react-native-fs: an in-memory file system for these tests. It acts
// as react-native-fs does on the platform in Platform.OS at the time of each call:
// - Android: a failed open is reported as ENOENT (also when the file is there); moveFile is a
//   rename that replaces the target, or, when the rename fails (renameFails), a copy that truncates
//   the target, writes it and then removes the source; unlink of a missing file has no code.
// - iOS: moveFile refuses an existing target; unlink of a missing file is ENOENT.
// Controls on the returned Map: failOpen (paths whose open fails), hidden (paths that read as
// missing and that exists() reports as missing, as while a lookup fails), renameFails, ops (the log of
// [op, path]), step(op, path): runs before each step and may throw to stop the app there
// (steps: readFile, exists, writeFile, moveFile, rename, copyTruncate, copyHalf, copyDone, unlink),
// and after(op, path): runs after readFile, writeFile, moveFile and unlink took effect.
// writes: the log of [path, options] of each writeFile (options.sync: the synced write of the
// react-native-fs patch). readDir lists the files of a directory. undecodable: paths whose bytes are
// not UTF-8 (react-native-fs reads them, then its JS UTF-8 decoder throws, with no code).
export function installMemoryFiles() {
  const files = new Map();
  files.failOpen = new Set();
  files.hidden = new Set();
  files.renameFails = false;
  // The Android move of the round 2 app version (no synced move: rename, else copy).
  files.ignoreSync = false;
  files.ops = [];
  files.moves = [];
  // Android renames since the last directory sync: a power loss can roll them back.
  files.unsynced = [];
  files.powerLoss = () => {
    for (const {from, to, data, hadTo, oldTo} of files.unsynced.reverse()) {
      files.set(from, data);
      if (hadTo) files.set(to, oldTo);
      else files.delete(to);
    }
    files.unsynced = [];
  };
  files.writes = [];
  files.undecodable = new Set();
  files.step = null;
  files.after = null;
  const os = () => require('react-native').Platform.OS;
  const missing = () => Object.assign(new Error('ENOENT: no such file'), {code: 'ENOENT'});
  const step = async (op, path) => {
    files.ops.push([op, path]);
    if (files.step) await files.step(op, path);
  };
  RNFS.readFile.mockImplementation(async path => {
    await step('readFile', path);
    if (!files.has(path) || files.failOpen.has(path) || files.hidden.has(path)) throw missing();
    if (files.undecodable.has(path)) throw new Error('Invalid continuation byte');
    const text = files.get(path);
    if (files.after) await files.after('readFile', path);
    return text;
  });
  RNFS.exists.mockImplementation(async path => {
    await step('exists', path);
    return files.has(path) && !files.hidden.has(path);
  });
  RNFS.writeFile.mockImplementation(async (path, data, options) => {
    await step('writeFile', path);
    files.writes.push([path, options]);
    if (files.failOpen.has(path)) throw missing();
    files.set(path, data);
    files.undecodable.delete(path);
    if (files.after) await files.after('writeFile', path);
  });
  // The not-UTF-8 flag follows the bytes of a move.
  const moveUndecodable = (from, to) => {
    if (files.undecodable.delete(from)) files.undecodable.add(to);
    else files.undecodable.delete(to);
  };
  RNFS.moveFile.mockImplementation(async (from, to, options) => {
    await step('moveFile', from);
    files.moves.push([from, to, options]);
    if (!files.has(from)) throw missing();
    if (os() !== 'android') {
      if (files.has(to)) throw Object.assign(new Error('The file exists'), {code: 'EUNSPECIFIED'});
      files.set(to, files.get(from));
      files.delete(from);
      moveUndecodable(from, to);
      if (files.after) await files.after('moveFile', from);
      return true;
    }
    // react-native-fs patch: {sync: true} is one rename (a failed rename rejects, no copy), then
    // an fsync of the directory: every rename in it so far survives a power loss.
    const synced = options?.sync === true && !files.ignoreSync;
    if (synced && files.renameFails) {
      await step('rename', to);
      throw new Error('rename failed: EACCES (Permission denied)');
    }
    if (!files.renameFails) {
      await step('rename', to);
      files.unsynced.push({from, to, data: files.get(from), hadTo: files.has(to), oldTo: files.get(to)});
      files.set(to, files.get(from));
      files.delete(from);
      moveUndecodable(from, to);
      if (synced) {
        await step('syncDir', to.slice(0, to.lastIndexOf('/')));
        files.unsynced = [];
      }
      if (files.after) await files.after('moveFile', from);
      return true;
    }
    // RNFSManager.moveFile: renameTo failed, CopyFileTask, then inFile.delete().
    const data = files.get(from);
    await step('copyTruncate', to);
    files.set(to, '');
    await step('copyHalf', to);
    files.set(to, data.slice(0, Math.floor(data.length / 2)));
    await step('copyDone', to);
    files.set(to, data);
    files.delete(from);
    moveUndecodable(from, to);
    if (files.after) await files.after('moveFile', from);
    return true;
  });
  RNFS.readDir.mockImplementation(async dir => {
    await step('readDir', dir);
    const prefix = `${dir}/`;
    return [...files.keys()]
      .filter(path => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
      .map(path => ({name: path.slice(prefix.length), path, isFile: () => true}));
  });
  RNFS.unlink.mockImplementation(async path => {
    await step('unlink', path);
    if (!files.has(path)) {
      throw os() === 'android' ? new Error('File does not exist') : missing();
    }
    files.delete(path);
    if (files.after) await files.after('unlink', path);
  });
  return files;
}

// accounts: [{name, password, biometry}] in list order. Each gets personal and service data
// encrypted with its password.
export async function seedAccounts(accounts) {
  await AsyncStorage.clear();
  installMemoryKeychain();
  installMemoryFiles();
  const personal = {};
  const service = {};
  for (const {name, password, biometry = false} of accounts) {
    await storeUser({userName: name, password, seeds: {electrum: seedOf(name)}, biometry}, []);
    personal[hashOf(name)] = {note: await encryptkey(password, personalOf(name))};
    service[hashOf(name)] = {token: await encryptkey(password, serviceOf(name))};
  }
  await SecureStorage.setItem(PERSONAL_DATA_STORAGE_INTERNAL_KEY, JSON.stringify(personal));
  await SecureStorage.setItem(SERVICE_STORAGE_INTERNAL_KEY, JSON.stringify(service));
}

export const storedUsers = async () =>
  JSON.parse(await SecureStorage.getItem(USER_DATA_STORAGE_INTERNAL_KEY)).users;

export const userNamed = async name => (await storedUsers()).find(u => u.id === name);

// Which of the passwords opens every record of the account (keys, personal, service), or null.
export async function passwordOfAccount(name, candidates = [P1, P2, Q]) {
  const user = await userNamed(name);
  const personal = JSON.parse(await SecureStorage.getItem(PERSONAL_DATA_STORAGE_INTERNAL_KEY));
  const service = JSON.parse(await SecureStorage.getItem(SERVICE_STORAGE_INTERNAL_KEY));
  for (const password of candidates) {
    if (
      decryptkey(password, user.encryptedKeys.electrum) === seedOf(name) &&
      decryptkey(password, personal[hashOf(name)].note) === personalOf(name) &&
      decryptkey(password, service[hashOf(name)].token) === serviceOf(name)
    ) {
      return password;
    }
  }
  return null;
}

// The store as after an unlock of `name` with `password`.
export async function signInAs(name, password) {
  store.dispatch(signOut());
  const users = await storedUsers();
  store.dispatch(setAccounts(users));
  const account = users.find(u => u.id === name);
  const sessionKey = await initSession(password);
  store.dispatch(authenticateUser({...account, keys: {}, seeds: account.encryptedKeys}, sessionKey));
  store.dispatch(signIntoAuthenticatedAccount());
  return account;
}

// The account loader at its boundary (network, chains, native): checks the password like
// validateLogin, then signs the account in as initializeAccountData does.
export const fakeAccountLoader = () =>
  jest.fn(async (account, password) => {
    if (decryptkey(password, account.encryptedKeys.electrum) !== seedOf(account.id)) {
      throw new Error(`Failed to validate and initialize account "${account.id}"`);
    }
    const sessionKey = await initSession(password);
    store.dispatch(authenticateUser({...account, keys: {}, seeds: account.encryptedKeys}, sessionKey));
    store.dispatch(signIntoAuthenticatedAccount());
  });

export {store};
