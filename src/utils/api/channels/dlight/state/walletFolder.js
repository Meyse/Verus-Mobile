import { getSynchronizerInstance, makeSynchronizer, Synchronizer, Tools } from 'react-native-verus'
import { NativeEventEmitter, NativeModules } from 'react-native'
import { saplingActivationHeight } from '../birthday'

const DLIGHT_NATIVE_EVENTS = [
  'BalanceEvent',
  'StatusEvent',
  'TransactionEvent',
  'UpdateEvent',
]
const DLIGHT_EVENT_LISTENER_RELEASE_DELAY = 3000

let dlightEventEmitter = null
let dlightEventSubscriptions = []
let dlightEventListenerReleaseTimeout = null
const dlightEventListenerOwners = new Set()

const getDlightListenerOwner = (coinId, accountHash) => `${accountHash}:${coinId}`

const getDlightEventEmitter = () => {
  if (dlightEventEmitter == null && NativeModules.VerusLightClient != null) {
    dlightEventEmitter = new NativeEventEmitter(NativeModules.VerusLightClient)
  }

  return dlightEventEmitter
}

const retainDlightEventListeners = owner => {
  dlightEventListenerOwners.add(owner)

  if (dlightEventListenerReleaseTimeout != null) {
    clearTimeout(dlightEventListenerReleaseTimeout)
    dlightEventListenerReleaseTimeout = null
  }

  if (dlightEventSubscriptions.length > 0) return

  const eventEmitter = getDlightEventEmitter()

  if (eventEmitter == null) return

  dlightEventSubscriptions = DLIGHT_NATIVE_EVENTS.map(eventName =>
    eventEmitter.addListener(eventName, () => {}),
  )
}

const releaseDlightEventListeners = owner => {
  dlightEventListenerOwners.delete(owner)

  if (dlightEventListenerOwners.size > 0) return

  if (dlightEventListenerReleaseTimeout != null) {
    clearTimeout(dlightEventListenerReleaseTimeout)
  }

  dlightEventListenerReleaseTimeout = setTimeout(() => {
    if (dlightEventListenerOwners.size > 0) return

    dlightEventSubscriptions.forEach(subscription => subscription.remove())
    dlightEventSubscriptions = []
    dlightEventListenerReleaseTimeout = null
  }, DLIGHT_EVENT_LISTENER_RELEASE_DELAY)
}

/**
 * Initializes a wallet for the first time
 * @param {String} coinId The chainticker to create a light wallet client for
 * @param {String} coinProto The protocol the coin is based on (e.g. 'btc' || 'vrsc')
 * @param {String} accountHash The account hash of the user account to create the wallet for
 * @param {String} host The host address for the lightwalletd server to connect to
 * @param {Integer} port The port of the lightwalletd server to connect to
 * @param {Integer} numAddresses The number of addresses (address accounts) to initialize this wallet with
 * @param {String} seed The HDSeed for the wallet in question
 * @param {Integer} birthday The first block to scan (dlightBirthdayFor); the Sapling activation when absent
 */
export const initializeWallet = async (coinId, coinProto, accountHash, host, port, seed, extsk, birthday) => {
  const listenerOwner = getDlightListenerOwner(coinId, accountHash)
  retainDlightEventListeners(listenerOwner)

  try {
    const config = await setConfig(coinId, coinProto, accountHash, host, port, seed, extsk, true, birthday);
    const sync = await makeSynchronizer(config);
    return sync;
  } catch (error) {
    releaseDlightEventListeners(listenerOwner)
    throw error;
  }
};

export const setConfig = async (coinId, coinProto, accountHash, host, port, seed, extsk, newWallet, birthdayHeight) => {
    // The account's birthday from dlightBirthdayFor. Without one, the Sapling activation.
    const birthday = Number.isSafeInteger(birthdayHeight) ? birthdayHeight : saplingActivationHeight(coinId);
    const config = {
      mnemonicSeed: seed,
      extsk: extsk ? await Tools.bech32Decode(extsk) : extsk,
      defaultHost: host,
      defaultPort: port,
      wif: "",
      networkName: coinId,
      alias: accountHash,
      birthdayHeight: birthday,
      newWallet: newWallet
    }
    return config;
}

/**
 * Opens a wallet that has been created before
 * @param {String} coinId The chainticker to create a light wallet client for
 * @param {String} coinProto The protocol the coin is based on (e.g. 'btc' || 'vrsc')
 * @param {String} accountHash The account hash of the user account to create the wallet for
 */
export const openWallet = async (coinId, coinProto, accountHash, host, port, seed, extsk, birthday) => {
  const listenerOwner = getDlightListenerOwner(coinId, accountHash)
  retainDlightEventListeners(listenerOwner)

  try {
    const config = await setConfig(coinId, coinProto, accountHash, host, port, seed, extsk, false, birthday);
    const sync = await makeSynchronizer(config);
    return sync;

  } catch (error) {
    releaseDlightEventListeners(listenerOwner)
    throw error
  }
}

/**
 * Closes a wallet that is no longer in use, without deleting its database data (blocks, etc.)
 * @param {String} coinId The chainticker to create a light wallet client for
 * @param {String} coinProto The protocol the coin is based on (e.g. 'btc' || 'vrsc')
 * @param {String} accountHash The account hash of the user account to create the wallet for
 */
export const closeWallet = (coinId, accountHash, coinProto) => {
  return new Promise((resolve, reject) => {
    try {
      // Its own instance: a late stop must not point the shared one, which
      // may already serve the next profile, back at this wallet.
      const synchronizer = new Synchronizer(accountHash, coinId);
      synchronizer.stop()
        .then(result => {
          releaseDlightEventListeners(getDlightListenerOwner(coinId, accountHash))
          resolve(result)
        })
        .catch(reject)
    } catch (error) {
      reject(error);
    }
  });
};

/**
 * Deletes a wallet by closing it and deleting all of its data 
 * @param {String} coinId The chainticker to create a light wallet client for
 * @param {String} coinProto The protocol the coin is based on (e.g. 'btc' || 'vrsc')
 * @param {String} accountHash The account hash of the user account to create the wallet for
 */
export const eraseWallet = (coinId, accountHash, coinProto) => {
  return new Promise((resolve, reject) => {
     try {
       const synchronizer = getSynchronizerInstance(accountHash, coinId);
       synchronizer.stopAndDeleteWallet(accountHash, coinId)
        .then(result => {
          releaseDlightEventListeners(getDlightListenerOwner(coinId, accountHash))
          resolve(result)
        })
        .catch(reject)
     } catch (error) {
       reject(error);
     }
  });
};

/**
 * Rewinds an open wallet to its birthday, so it scans the chain again from
 * there. The wallet stays open and keeps its keys (PR 266 F12).
 * @param {String} coinId The chainticker of the light wallet client
 * @param {String} accountHash The account hash of the user account
 */
export const rescanWallet = (coinId, accountHash) =>
  getSynchronizerInstance(accountHash, coinId).rescan();
