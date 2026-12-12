// Credential file safety (Codex leads A to I, 2026-12-12): the attestation file of all accounts
// under failed opens, stops, interrupted copies, account removal, password changes and the old
// screens. Real storage, dispatchers, cipher and store; the file system (as react-native-fs acts on
// Android and iOS), the Keychain and AsyncStorage are in-memory fakes at their boundary.
jest.setTimeout(180000);

import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import RNFS from 'react-native-fs';
import {ATTESTATION_DATA_STORAGE_INTERNAL_KEY} from '../../../../env/index';
import {
  P1,
  P2,
  fakeAccountLoader,
  hashOf,
  installMemoryFiles,
  passwordOfAccount,
  seedAccounts,
  seedOf,
  signInAs,
  store,
  storedUsers,
} from '../../../tests/helpers/accountFixtures';
import {
  clearAllAttestationData,
  clearCorruptedAttestationDataForUser,
  loadAttestationData,
  storeAttestationDataForUser,
} from '../../../utils/nativeStore/attestationDataStorage';
import {
  recoverPasswordMigration,
  resetPasswordForAllAccounts,
} from '../../../utils/asyncStore/authDataStorage';
import {modifyAttestationDataForUser} from '../../../actions/actions/attestations/dispatchers/attestations';
import {addUser, resetPwd} from '../../../actions/actions/UserData';
import {decryptkey} from '../../../utils/seedCrypt';
import {PASSWORD_MIGRATION_STORAGE_INTERNAL_KEY, SecureStorage} from '../../../utils/keychain/secureStore';
import {ATTESTATIONS_PROVISIONED} from '../../../utils/constants/attestations';
import {AttestationService} from '../../../containers/Services/ServiceComponents/AttestationService/AttestationService';
import {clearAccountLeftovers, switchAccount} from '../accountActions';
import {openRequests, rememberRequest, rememberShare, useSharedActivity} from '../../credentials/credentialRequests';

const TYPE = 'fixture_attestations';
const LIVE = `${RNFS.DocumentDirectoryPath}/${ATTESTATION_DATA_STORAGE_INTERNAL_KEY}.txt`;
const TEMP = `${RNFS.DocumentDirectoryPath}/${ATTESTATION_DATA_STORAGE_INTERNAL_KEY}.tmp`;
const CREDENTIAL = {license: 'credential of Main wallet'};

const setOS = os => {
  require('react-native').Platform.OS = os;
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const contents = files => Object.fromEntries([...files.entries()]);
const restore = (files, saved) => {
  files.clear();
  for (const [path, text] of saved) files.set(path, text);
};

// Main wallet (open) holds a credential encrypted with its password; Daily holds an entry too.
const twoAccountsWithCredentials = async () => {
  await seedAccounts([
    {name: 'Main wallet', password: P1},
    {name: 'Daily', password: P1},
  ]);
  await signInAs('Main wallet', P1);
  const files = installMemoryFiles();
  await modifyAttestationDataForUser(CREDENTIAL, TYPE, hashOf('Main wallet'));
  await storeAttestationDataForUser({claim: 'of Daily'}, hashOf('Daily'));
  return files;
};

const credentialOfMain = async (password = P1) => {
  const value = decryptkey(password, (await loadAttestationData())[hashOf('Main wallet')][TYPE]);
  return value === false ? false : JSON.parse(value);
};
const entryOf = async name => (await loadAttestationData())[hashOf(name)];

afterEach(() => {
  setOS('ios');
  jest.restoreAllMocks();
});

describe('A: a failed open is never "no file"', () => {
  for (const os of ['android', 'ios']) {
    it(`${os}: while the live file cannot be opened, no save writes and every account keeps its data`, async () => {
      setOS(os);
      const files = await twoAccountsWithCredentials();
      const before = contents(files);
      // Android: "too many open files" and other open failures are reported as ENOENT.
      files.failOpen.add(LIVE);

      await expect(storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily'))).rejects.toThrow();
      await expect(modifyAttestationDataForUser({more: 'x'}, TYPE, hashOf('Main wallet'))).rejects.toThrow();

      expect(contents(files)).toEqual(before);
      files.failOpen.clear();
      expect(await credentialOfMain()).toEqual(CREDENTIAL);
      expect(await entryOf('Daily')).toEqual({claim: 'of Daily'});
    });
  }
});

describe('B: durable write order', () => {
  it('android: a save replaces the live file with one rename of a checked temporary file, never removes it first', async () => {
    setOS('android');
    const files = await twoAccountsWithCredentials();
    files.ops.length = 0;

    await storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily'));

    const ops = files.ops.map(([op, path]) => `${op} ${path === LIVE ? 'live' : path === TEMP ? 'temp' : path}`);
    expect(ops).not.toContain('unlink live');
    const written = ops.indexOf('writeFile temp');
    const checked = ops.indexOf('readFile temp', written);
    const renamed = ops.indexOf('rename live');
    expect(written).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(written);
    expect(renamed).toBeGreaterThan(checked);
    expect(await entryOf('Daily')).toEqual({claim: 'new of Daily'});
    expect(files.has(TEMP)).toBe(false);
  });

  it('android: after a power loss that kept the rename but not the data (empty live file, no copy), no save writes', async () => {
    setOS('android');
    const files = await twoAccountsWithCredentials();
    files.set(LIVE, '');
    expect(files.has(TEMP)).toBe(false);

    await expect(loadAttestationData()).rejects.toMatchObject({code: 'ATTESTATION_PARSE_ERROR'});
    await expect(storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily'))).rejects.toThrow();
    expect(contents(files)).toEqual({[LIVE]: ''});
  });

  // The app stops at each step of a save in turn (nothing runs after the stop), then starts again.
  for (const variant of ['android', 'android rename fails (copy)', 'ios']) {
    it(`${variant}: a stop at any step of a save keeps every account, and the next save too`, async () => {
      setOS(variant.startsWith('android') ? 'android' : 'ios');
      const files = await twoAccountsWithCredentials();
      files.renameFails = variant.includes('copy');
      const saved = new Map(files);
      const oldAll = await loadAttestationData();
      files.ops.length = 0;
      await storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily'));
      const newAll = await loadAttestationData();
      const steps = files.ops.length;
      expect(steps).toBeGreaterThan(3);

      for (let k = 0; k < steps; k++) {
        restore(files, saved);
        let count = 0;
        let stopped = false;
        files.step = async () => {
          if (stopped || count++ === k) {
            stopped = true;
            throw new Error('app stopped');
          }
        };
        await storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily')).catch(() => {});
        files.step = null;
        files.renameFails = false;

        const all = await loadAttestationData();
        expect([JSON.stringify(oldAll), JSON.stringify(newAll)]).toContain(JSON.stringify(all));
        await storeAttestationDataForUser({claim: 'later of Daily'}, hashOf('Daily'));
        expect(await credentialOfMain()).toEqual(CREDENTIAL);
        expect(await entryOf('Daily')).toEqual({claim: 'later of Daily'});
        files.renameFails = variant.includes('copy');
      }
    });
  }
});

describe('C: an interrupted Android copy', () => {
  for (const cut of ['copyHalf', 'copyDone']) {
    it(`reads the complete temporary file, and the next save keeps it (stop at ${cut})`, async () => {
      setOS('android');
      const files = await twoAccountsWithCredentials();
      files.renameFails = true;
      files.step = async op => {
        if (op === cut) throw new Error('app stopped');
      };
      await storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily')).catch(() => {});
      files.step = null;
      files.renameFails = false;
      // The live file is empty or cut; the temporary file is complete.
      expect(files.get(LIVE).length).toBeLessThan(files.get(TEMP).length);

      expect(await credentialOfMain()).toEqual(CREDENTIAL);
      expect(await entryOf('Daily')).toEqual({claim: 'new of Daily'});
      await modifyAttestationDataForUser({more: 'kept'}, TYPE, hashOf('Main wallet'));

      expect(await credentialOfMain()).toEqual({...CREDENTIAL, more: 'kept'});
      expect(await entryOf('Daily')).toEqual({claim: 'new of Daily'});
    });
  }
});

describe('D: account removal and a new account with the same name', () => {
  it('ios: the cleanup of a removed account removes its entry also while a save of another account moves the file', async () => {
    setOS('ios');
    const files = await twoAccountsWithCredentials();
    // Daily was removed; Main wallet saves. The cleanup reads while the save is between the
    // removal of the live file and the end of the move.
    let cleanup = null;
    let moved;
    const movedPromise = new Promise(resolve => (moved = resolve));
    files.step = async (op, path) => {
      if (op === 'moveFile' && cleanup == null) {
        const mark = files.ops.length;
        cleanup = clearAccountLeftovers(hashOf('Daily'));
        for (let i = 0; i < 30 && !files.ops.slice(mark).some(([o, p]) => o === 'readFile' && p === LIVE); i++) {
          await delay(10);
        }
      } else if (op === 'readFile' && path === TEMP && cleanup != null) {
        await Promise.race([movedPromise, delay(300)]);
      }
    };
    files.after = async op => {
      if (op === 'moveFile') moved();
    };

    await modifyAttestationDataForUser({more: 'saved'}, TYPE, hashOf('Main wallet'));
    await cleanup;
    files.step = null;
    files.after = null;

    expect(await entryOf('Daily')).toBeUndefined();
    expect(await credentialOfMain()).toEqual({...CREDENTIAL, more: 'saved'});
  });

  it('old screens: a new account never gets the entry left under its name; a taken name changes nothing', async () => {
    await seedAccounts([{name: 'Main wallet', password: P1}]);
    await signInAs('Main wallet', P1);
    installMemoryFiles();
    await modifyAttestationDataForUser(CREDENTIAL, TYPE, hashOf('Main wallet'));
    await storeAttestationDataForUser({claim: 'of the removed Bob'}, hashOf('Bob'));

    await addUser('Bob', {electrum: seedOf('Bob')}, P1, await storedUsers());
    expect(await entryOf('Bob')).toBeUndefined();

    await expect(addUser('Main wallet', {electrum: seedOf('Main wallet')}, P1, await storedUsers())).rejects.toThrow();
    expect(await credentialOfMain()).toEqual(CREDENTIAL);
  });

  it('old screens: when the entry cannot be removed, the account is not made', async () => {
    await seedAccounts([{name: 'Main wallet', password: P1}]);
    await signInAs('Main wallet', P1);
    const files = installMemoryFiles();
    await storeAttestationDataForUser({claim: 'of the removed Bob'}, hashOf('Bob'));
    files.failOpen.add(LIVE);

    await expect(addUser('Bob', {electrum: seedOf('Bob')}, P1, await storedUsers())).rejects.toThrow();
    expect((await storedUsers()).map(u => u.id)).toEqual(['Main wallet']);
  });
});

describe('E: recovery of a stopped password change', () => {
  it('a save between the read and the write of the recovery never leaves credentials the restored password cannot open', async () => {
    setOS('ios');
    const files = await twoAccountsWithCredentials();
    const set = SecureStorage.setItem.bind(SecureStorage);
    let prepared = null;
    jest.spyOn(SecureStorage, 'setItem').mockImplementation(async (key, value) => {
      if (key === PASSWORD_MIGRATION_STORAGE_INTERNAL_KEY && prepared == null) prepared = value;
      return set(key, value);
    });
    expect(await resetPasswordForAllAccounts(hashOf('Main wallet'), P2, P1)).toBeTruthy();
    jest.restoreAllMocks();
    // The app stopped after the attestation file was written, before the committed marker.
    await SecureStorage.setItem(PASSWORD_MIGRATION_STORAGE_INTERNAL_KEY, prepared);

    // A save of Daily has read the file; the recovery runs before it writes.
    let recovery = null;
    files.after = async (op, path) => {
      if (op === 'readFile' && path === LIVE && recovery == null) {
        recovery = recoverPasswordMigration();
        await Promise.race([recovery, delay(500)]);
      }
    };
    await Promise.allSettled([storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily'))]);
    await Promise.allSettled([recovery]);
    files.after = null;

    expect(await passwordOfAccount('Main wallet')).toBe(P1);
    expect(await credentialOfMain(P1)).toEqual(CREDENTIAL);
  });
});

describe('F: the old password change screen', () => {
  it('re-encrypts the credentials of the account: the new password opens them', async () => {
    await twoAccountsWithCredentials();

    expect(await resetPwd(hashOf('Main wallet'), P2, P1)).toBeTruthy();

    expect(await passwordOfAccount('Main wallet')).toBe(P2);
    expect(await credentialOfMain(P2)).toEqual(CREDENTIAL);
    expect(JSON.parse(decryptkey(P2, store.getState().attestation[TYPE]))).toEqual(CREDENTIAL);
    // The other account keeps its own entry.
    expect(await entryOf('Daily')).toEqual({claim: 'of Daily'});
  });
});

describe('G: reset and repair helpers', () => {
  it('the repair helper never writes over a file it cannot parse', async () => {
    const files = await twoAccountsWithCredentials();
    files.set(LIVE, files.get(LIVE).slice(0, 20));
    const before = contents(files);

    await expect(clearCorruptedAttestationDataForUser(hashOf('Main wallet'))).resolves.toBe(false);

    expect(contents(files)).toEqual(before);
  });

  it('the reset helper runs in turn with the saves (under the lock)', async () => {
    const files = await twoAccountsWithCredentials();
    files.ops.length = 0;
    const save = storeAttestationDataForUser({claim: 'new of Daily'}, hashOf('Daily'));
    const reset = clearAllAttestationData();
    const after = storeAttestationDataForUser({claim: 'after the reset'}, hashOf('Daily'));
    await Promise.all([save, reset, after]);

    expect(await loadAttestationData()).toEqual({[hashOf('Daily')]: {claim: 'after the reset'}});
  });
});

describe('H: old credential list', () => {
  it('a delete from a list opened before another credential was accepted keeps that credential', async () => {
    await twoAccountsWithCredentials();
    await modifyAttestationDataForUser({one: {name: 'first', timestamp: 1}}, ATTESTATIONS_PROVISIONED, hashOf('Main wallet'));
    const screen = new AttestationService({
      navigation: {setOptions: () => {}},
      dispatch: () => {},
      activeAccount: store.getState().authentication.activeAccount,
    });
    screen.setState = update => Object.assign(screen.state, update);
    await screen.getAttestations();
    screen.getAttestations = jest.fn();
    expect(Object.keys(screen.state.attestations)).toEqual(['one']);

    // Accepted while the list is open.
    await modifyAttestationDataForUser({two: {name: 'second', timestamp: 2}}, ATTESTATIONS_PROVISIONED, hashOf('Main wallet'));
    screen.showDeleteModal(screen.state.attestations.one);
    await screen.deleteAttestation();

    const stored = JSON.parse(
      decryptkey(P1, (await entryOf('Main wallet'))[ATTESTATIONS_PROVISIONED]),
    );
    expect(stored).toEqual({two: {name: 'second', timestamp: 2}});
    expect(screen.state.attestations).toEqual(stored);
    expect(await credentialOfMain()).toEqual(CREDENTIAL);
  });
});

describe('I: Home activity after an account switch', () => {
  it('the Shared rows and open requests of the closed account are gone', async () => {
    await seedAccounts([
      {name: 'Alice QA', password: P1},
      {name: 'Bob QA', password: P1},
    ]);
    await signInAs('Alice QA', P1);
    let shared = null;
    const Probe = () => {
      shared = useSharedActivity();
      return null;
    };
    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(<Probe />);
    });
    await act(async () => {
      rememberRequest('00aa', {kind: 'share', title: 'Request of Alice'});
      rememberShare('00bb00bb00bb00bb00bb', 'Valu Login');
    });
    expect(shared).toHaveLength(1);

    await act(async () => {
      await switchAccount(hashOf('Bob QA'), {
        deps: {initializeAccountData: fakeAccountLoader(), clearActiveAccountLifecycles: jest.fn(async () => {})},
      });
    });

    expect(store.getState().authentication.activeAccount.accountHash).toBe(hashOf('Bob QA'));
    expect(openRequests()).toEqual([]);
    expect(shared).toEqual([]);
    act(() => renderer.unmount());
  });
});
