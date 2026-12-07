import { electrumRequest } from '../callCreators'
import {
  parseBlockHeader,
  electrumMerkleRoot,
} from '../../../../agama-wallet-lib/block'
import { networks } from 'bitgo-utxo-lib';
import store from '../../../../../store/index';
import { saveBlockHeader } from '../../../../../actions/actionCreators';
import { ELECTRUM_PROTOCOL_CHANGE } from '../../../../constants/constants';
import { MIN_HEADER_CACHE_CONFS } from '../../../../../../env/index'

export const getBlockInfo = (coinObj, blockheight, proofServer, useCache = true) => {
  const callType = 'getblockinfo'
  let params = { height: blockheight }
  let blockHeaders = store.getState().headers.headers;

  // A cached header is usable for a proof only if its source was independent.
  const stored = blockHeaders[`${coinObj.id}.${blockheight}`];
  if (useCache && stored) {
    const cached = JSON.parse(stored);
    const cachedServer = cached.electrumUsed?.ip?.toLowerCase();
    if (!proofServer || (cachedServer && cachedServer !== proofServer)) {
      return Promise.resolve(cached);
    }
  }

  const toSkip = proofServer
    ? coinObj.electrum_endpoints.filter(endpoint => endpoint.split(':')[0].toLowerCase() === proofServer)
    : undefined;

  return new Promise((resolve, reject) => {
    electrumRequest(coinObj, callType, params, toSkip)
    .then((res) => {
      const headerServer = res?.electrumUsed?.ip?.toLowerCase();
      if (proofServer && (!headerServer || headerServer === proofServer)) {
        throw new Error("Unable to verify the block header using an independent Electrum server.");
      }

      if (res !== false && res.electrumVersion >= ELECTRUM_PROTOCOL_CHANGE) {
        let blockInfo = res

        let parsedBlock = parseBlockHeader(
          res.result,
          networks[coinObj.id.toLowerCase()] || networks.default
        );
        if (parsedBlock.merkleRoot) {
          parsedBlock.merkle_root = electrumMerkleRoot(parsedBlock);
        }

        blockInfo.result = parsedBlock

        res = blockInfo
      } 

      if (Number(res.blockHeight) - blockheight > MIN_HEADER_CACHE_CONFS && res) {
        return Promise.all([res, saveBlockHeader(res, blockheight, coinObj.id, store)])
      }

      return res
    })
    .then(res => {
      resolve(Array.isArray(res) ? res[0] : res)
    })
    .catch((err) => {
      console.log("Caught error in getBlockInfo.js")
      console.error(err)
      reject(err)
    })
  });
}
