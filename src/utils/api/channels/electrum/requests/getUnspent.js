import { electrumRequest, getMerkleRoot, getBlockInfo } from '../callCreators'
import { getOneTransaction } from './getTransaction'
import { resolveSequentially } from '../../../../promises'
import { networks } from 'bitgo-utxo-lib'
import { coinsToSats, satsToCoins, kmdCalcInterest, truncateDecimal } from '../../../../math'
import { ELECTRUM } from '../../../../constants/intervalConstants'
import BigNumber from 'bignumber.js'
import { parseAndVerifyRawTransaction } from '../transactionId'

export const getUnspent = (coinObj, activeUser) => {
  const callType = 'listunspent'
  let params = {}

  if (
    activeUser.keys[coinObj.id] != null &&
    activeUser.keys[coinObj.id].electrum != null &&
    activeUser.keys[coinObj.id].electrum.addresses.length > 0
  ) {
    params.address = activeUser.keys[coinObj.id].electrum.addresses[0];
  } else {
    throw new Error(
      "getUnspent.js: Fatal mismatch error, " +
        activeUser.id +
        " user keys for active coin " +
        coinObj.display_ticker +
        " not found!"
    );
  }

  return new Promise((resolve, reject) => {
    electrumRequest(coinObj, callType, params)
    .then((response) => {
      if(response != false) {
        response.result.address = params.address
      }
      resolve(response)
    })
    .catch((err) => {
      console.error(err)
      reject(err)
    })
  });
}

/**
 * @param {Object} coinObj The coin object for the coin being used for getUnspent. Includes coin servers and coin id.
 * @param {Object} activeUser The current active user object. Includes public address.
 * @param {Boolean} verifyMerkle (Default: false) "High" verification. Checks a Merkle proof for each utxo against a
 * block header requested from a different electrum host. If no second host can be reached, the header of the
 * available server is used instead, the affected utxos keep verifiedMerkle = false and the result is flagged with
 * crossCheckDegraded = true. A proof that does not match its header still removes the utxo. Implies verifyTxid.
 * @param {Boolean} verifyTxid (Default: true) "Mid" verification. Fetches and hashes the previous transaction of each
 * utxo, and takes the spendable value from it. When false ("Low"), the server-reported txid and value are trusted.
 * (KMD always fetches previous transactions, as their locktime is needed to calculate interest.)
 */
export const getUnspentFormatted = (coinObj, activeUser, verifyMerkle = false, verifyTxid = true) => {
  const network = networks[coinObj.id.toLowerCase()] ? networks[coinObj.id.toLowerCase()] : networks['default']
  
  let formattedUtxos = []
  let currentHeight
  let unshieldedFunds = BigNumber(0)
  let crossCheckDegraded = false
  const verifyParents = verifyTxid !== false || verifyMerkle === true || coinObj.id === 'KMD'

  return new Promise((resolve, reject) => {
    getUnspent(coinObj, activeUser)
    .then(getUnspentRes => {
      currentHeight = getUnspentRes.blockHeight
      let _utxoList = getUnspentRes.result
      const previousTransactions = new Map()

      if (!_utxoList.length) throw new Error("No valid UTXO")

      _utxoList.forEach((_utxoItem) => {
        if(Number(currentHeight) - Number(_utxoItem.height) !== 0) {
          formattedUtxos.push({
            txid: _utxoItem["tx_hash"],
            vout: _utxoItem["tx_pos"],
            address:
              activeUser.keys[coinObj.id][ELECTRUM].addresses[0],
            amountSats: _utxoItem.value,
            reportedValueSats: _utxoItem.value,
            blockHeight: _utxoItem.height,
            interestSats: 0,
            confirmed: Number(_utxoItem.height) === 0 ? false : true,
            verifiedMerkle: false,
            verifiedTxid: false,
            merkleRoot: null,
          });

          // Several outpoints can share a parent. Fetch, parse and hash it once.
          if (verifyParents && !previousTransactions.has(_utxoItem.tx_hash)) {
            const txid = _utxoItem.tx_hash;
            const parent = getOneTransaction(coinObj, txid).then(response =>
              parseAndVerifyRawTransaction(response?.result, txid, network),
            );
            previousTransactions.set(txid, parent);
          }
        }
      })

      if (formattedUtxos.length === 0) throw new Error("No confirmed UTXOs. If you just sent a transaction, try waiting a few minutes and sending again.")

      return verifyParents
        ? Promise.all(formattedUtxos.map(utxo => previousTransactions.get(utxo.txid)))
        : []
    })
    .then(parents => {
      let getMerkleArr = []

      formattedUtxos.forEach((formattedUtxo, index) => {
        // At the lowest verification level the server-reported values stand.
        if (!verifyParents) return;

        const previousTransaction = parents[index];
        const previousOutput = previousTransaction.outs[formattedUtxo.vout];

        if (
          previousOutput == null ||
          !Number.isSafeInteger(previousOutput.value) ||
          previousOutput.value < 0
        ) {
          throw new Error(
            "Mismatch error! Unable to verify the referenced previous transaction output value.",
          );
        }

        // Keep the index value for comparison during coin selection. The
        // hash-verified previous output supplies the amount used for signing.
        formattedUtxo.verifiedTxid = true;
        formattedUtxo.verifiedValueSats = previousOutput.value;
        formattedUtxo.amountSats = previousOutput.value;

        // KMD interest uses the locktime of the same verified transaction.
        if (
          coinObj.id === 'KMD' &&
          previousTransaction.locktime > 0 &&
          satsToCoins(BigNumber(previousOutput.value)).isGreaterThanOrEqualTo(10)
        ) {
          const interest = kmdCalcInterest(
            previousTransaction.locktime,
            previousOutput.value,
            formattedUtxo.blockHeight,
          );
          formattedUtxo.interestSats = coinsToSats(
            BigNumber(truncateDecimal(interest, 8))
          ).toNumber();
        }

        if (verifyMerkle) {
          getMerkleArr.push(
            getMerkleRoot(
              coinObj,
              formattedUtxo.txid,
              formattedUtxo.blockHeight
            )
          )
        }
      })

      return resolveSequentially(getMerkleArr)
    })
    .then(getMerkleRes => {
      let blockInfoArr = []

      let i = 0
      while (i < getMerkleRes.length) {
        if(formattedUtxos[i] && getMerkleRes[i] && formattedUtxos.length === getMerkleRes.length) {
          if (
            getMerkleRes[i].result && 
            getMerkleRes[i].result.root && 
            Number(getMerkleRes[i].result.index) > 0) {
            formattedUtxos[i].merkleRoot = getMerkleRes[i].result.root

            const proofServer = getMerkleRes[i].electrumUsed?.ip?.toLowerCase();
            if (!proofServer) throw new Error("Missing Electrum Merkle proof server.");

            // Compare the proof with a header obtained from a different host.
            blockInfoArr.push(getBlockInfo(coinObj, getMerkleRes[i].result.height, proofServer))
            i++
          } else {
            if (coinObj.id === "VRSC")
              unshieldedFunds = unshieldedFunds.plus(
                BigNumber(formattedUtxos[i].amountSats)
              ); 

            getMerkleRes.splice(i, 1);
            formattedUtxos.splice(i, 1);
          } 
        }
        else if (!getMerkleRes[i]) {
          throw new Error("Fatal mismatch error, no UTXO list found for verified merkle root. If you just sent a transaction, try waiting a few minutes and sending again.")
        } else {
          throw new Error("Server error, unable to crosscheck merkle root across multiple electrum servers.")
        }
      }

      return resolveSequentially(blockInfoArr)
    })
    .then(blockInfoRes => {
      let i = 0
      while (i < blockInfoRes.length) {
        if(formattedUtxos[i] && blockInfoRes[i] && formattedUtxos.length === blockInfoRes.length) {
          if (
            blockInfoRes[i].result && 
            blockInfoRes[i].result.merkle_root && 
            blockInfoRes[i].result.merkle_root === formattedUtxos[i].merkleRoot) {
            // Only a header from a second server counts as a cross-check. A
            // matching header from the proof's own server leaves the utxo at
            // single-server verification.
            if (blockInfoRes[i].independentOfProofServer === false) {
              formattedUtxos[i].merkleSingleServer = true
              crossCheckDegraded = true
            } else {
              formattedUtxos[i].verifiedMerkle = true
            }
            i++
          } else {
            if (__DEV__) {
              console.log("Couldnt verify UTXO merkle root, splicing from array:")
              console.log(formattedUtxos[i])
              console.log("Tried to prove with merkle root:")
              console.log(blockInfoRes[i])
            }
            
            blockInfoRes.splice(i, 1);
            formattedUtxos.splice(i, 1);
          }
        }
        else {
          throw new Error("getUnspent.js: Fatal mismatch error, no utxo list item found for blockInfo or blockinfo array does not match length of uspent transaction array")
        }
      }

      if (crossCheckDegraded) {
        console.warn(
          `${coinObj.id} utxos were verified against a single electrum server because no second server was available for the cross-check.`
        )
      }

      resolve({
        utxoList: formattedUtxos,
        unshieldedFunds: unshieldedFunds, //This will always be zero if verifyMerkle is false
        crossCheckDegraded
      })
    })
    .catch(err => {
      console.log(err)
      reject(err)
    })
  });
}
