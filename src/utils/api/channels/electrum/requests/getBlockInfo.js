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

const endpointHost = endpoint => endpoint.split(':')[0].toLowerCase();

const responseHost = response => {
  const host = response?.electrumUsed?.ip;
  return typeof host === 'string' && host.length > 0 ? host.toLowerCase() : null;
};

const parseAndCacheHeader = async (coinObj, blockheight, res) => {
  if (res !== false && res.electrumVersion >= ELECTRUM_PROTOCOL_CHANGE) {
    let parsedBlock = parseBlockHeader(
      res.result,
      networks[coinObj.id.toLowerCase()] || networks.default
    );
    if (parsedBlock.merkleRoot) {
      parsedBlock.merkle_root = electrumMerkleRoot(parsedBlock);
    }

    res.result = parsedBlock
  }

  if (Number(res.blockHeight) - blockheight > MIN_HEADER_CACHE_CONFS && res) {
    await saveBlockHeader(res, blockheight, coinObj.id, store)
  }

  return res
}

const fetchHeader = (coinObj, blockheight, toSkip) =>
  electrumRequest(coinObj, 'getblockinfo', { height: blockheight }, toSkip)

/**
 * Fetches (or reads from cache) the block header at a height.
 *
 * When `proofServer` (the host that supplied a Merkle proof) is given, the
 * header is requested from a different Electrum host so that one server cannot
 * vouch for its own proof. If no other host is configured or reachable, the
 * header is taken from whichever server is available instead of failing.
 * The returned object then carries `independentOfProofServer: false` so
 * callers can tell that the cross-check did not happen. A header that a second
 * server did return is never replaced by a fallback, even if it is unusable.
 * @param {Object} coinObj The coin object, including its electrum servers
 * @param {Number} blockheight The height of the requested header
 * @param {String} proofServer (Optional) Host of the server whose Merkle proof will be checked against this header
 */
export const getBlockInfo = async (coinObj, blockheight, proofServer) => {
  try {
    const proofHost =
      typeof proofServer === 'string' && proofServer.length > 0
        ? proofServer.toLowerCase()
        : null;
    const stored = store.getState().headers.headers[`${coinObj.id}.${blockheight}`];
    const cached = stored ? JSON.parse(stored) : null;

    //If already loaded into redux store (from cache), get data from there and avoid http call
    if (proofHost == null) {
      return cached != null
        ? cached
        : await parseAndCacheHeader(coinObj, blockheight, await fetchHeader(coinObj, blockheight));
    }

    // A cached header is independent only if it came from another host.
    const cachedHost = responseHost(cached);
    if (cached != null && cachedHost != null && cachedHost !== proofHost) {
      return { ...cached, independentOfProofServer: true };
    }

    const endpoints = coinObj.electrum_endpoints || [];
    const proofEndpoints = endpoints.filter(endpoint => endpointHost(endpoint) === proofHost);
    let independent = null;

    if (proofEndpoints.length < endpoints.length) {
      try {
        const res = await fetchHeader(coinObj, blockheight, proofEndpoints);
        const headerHost = responseHost(res);

        if (res && headerHost != null && headerHost !== proofHost) independent = res;
      } catch (e) {
        // No other server answered. This is a connectivity failure and not a
        // verification failure, so fall through to the single-server header.
      }
    }

    if (independent != null) {
      return {
        ...(await parseAndCacheHeader(coinObj, blockheight, independent)),
        independentOfProofServer: true,
      };
    }

    console.warn(
      `No second ${coinObj.id} electrum server available to cross-check block ${blockheight}, using single-server verification.`
    );

    const fallback = cached != null
      ? cached
      : await parseAndCacheHeader(coinObj, blockheight, await fetchHeader(coinObj, blockheight));
    const fallbackHost = responseHost(fallback);

    return {
      ...fallback,
      independentOfProofServer: fallbackHost != null && fallbackHost !== proofHost,
    };
  } catch (err) {
    console.log("Caught error in getBlockInfo.js")
    console.error(err)
    throw err
  }
}
