import { unpackOutput } from "@bitgo/utxo-lib/dist/src/smart_transactions";
import { networks, Transaction } from "@bitgo/utxo-lib";
import { GetRawTransactionRequest } from "verus-typescript-primitives";
import { identityOutputAmounts, decodeVerifiedTransaction } from "../../../../identityManagement/identityFunds";
import { satsToCoins } from "../../../../math";
import VrpcProvider from "../../../../vrpc/vrpcInterface"

export const getAddressUtxos = (systemId, addresses, includeFriendlyNames) => {
  return VrpcProvider.getEndpoint(systemId).getAddressUtxos({
    addresses,
    friendlynames: includeFriendlyNames,
  });
}

export const getSpendableUtxos = async (systemId, currency, addresses) => {
  const response = await getAddressUtxos(systemId, addresses);
  if (response.error) throw new Error(response.error.message);

  // The address index returns all currencies together, including native fee inputs.
  const currencies = new Set(Array.isArray(currency) ? currency : [currency]);
  return response.result.filter(input => {
    if (!input.isspendable) return false;
    if (input.satoshis == 0 && !Object.keys(input.currencyvalues || {}).some(id => currencies.has(id))) {
      return false;
    }

    try {
      unpackOutput({value: input.satoshis, script: Buffer.from(input.script, 'hex')}, systemId, true);
      return true;
    } catch (error) {
      console.warn(error.message);
      return false;
    }
  });
};

/** Match funding candidates to the transaction's actual inputs, in signing order. */
export const getUsedUtxos = (txHex, candidates) => {
  const tx = Transaction.fromHex(txHex, networks.verus);

  return tx.ins.map(input => {
    const txid = Buffer.from(input.hash).reverse().toString('hex');
    const found = candidates.find(utxo => utxo.txid === txid && utxo.outputIndex === input.index);
    if (!found) throw new Error(`Cannot find transaction input ${txid}:${input.index}`);

    return found;
  });
};

/** Read the real script and native amount for each selected outpoint. */
export const getFundingPrevouts = async (systemId, candidates) => {
  // Group selected outpoints into one RPC batch, fetching each parent only once.
  const txids = [...new Set(candidates.map(input => input.txid))];
  const responses = await VrpcProvider.getEndpoint(systemId).requestMany(
    txids.map(txid => new GetRawTransactionRequest(systemId, txid, 0)),
  );

  const parents = new Map(txids.map((txid, i) => [
    txid,
    decodeVerifiedTransaction(txid, responses[i]),
  ]));
  const outpoints = new Set();

  return candidates.map(candidate => {
    const outpoint = `${candidate.txid}:${candidate.outputIndex}`;
    if (outpoints.has(outpoint)) throw new Error('Duplicate funding input.');
    outpoints.add(outpoint);

    const output = parents.get(candidate.txid).outs[candidate.outputIndex];
    if (!output) throw new Error(`Missing funding output ${outpoint}`);

    return {
      ...candidate,
      script: output.script.toString('hex'),
      satoshis: output.value,
    };
  });
};

/** Bind every verified output to the chosen payer before planning or signing. */
export const getVerifiedFundingUtxos = async (systemId, candidates, source) => {
  const inputs = await getFundingPrevouts(systemId, candidates);

  return inputs.map(input => {
    const output = {script: Buffer.from(input.script, 'hex'), value: input.satoshis};
    const amounts = identityOutputAmounts(output, systemId, source);

    // Reserve amounts live in the source script. Keep the same units as the index.
    const currencyvalues = {};
    for (const [currency, value] of amounts) {
      if (currency !== systemId) currencyvalues[currency] = satsToCoins(value).toFixed();
    }

    return {...input, address: source, currencyvalues};
  });
};
