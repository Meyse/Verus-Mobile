import {Buffer} from 'buffer';
import {crypto as bcrypto} from '@bitgo/utxo-lib';

export const UNVERIFIED_PARENT = 'Unable to verify funding transaction.';
export const MISMATCHED_PARENT = 'Funding transaction does not match its output.';

const OVERWINTER_GROUP = 0x03c48270;
const SAPLING_GROUP = 0x892f2085;

// Fixed serialized sizes of the shielded records that follow the transparent part.
const SPEND_SIZE = 384;
const OUTPUT_SIZE = 948;
const SPROUT_JOINSPLIT_SIZE = 1802;
const SAPLING_JOINSPLIT_SIZE = 1698;
const JOINSPLIT_SIGNATURE_SIZE = 32 + 64;
const BINDING_SIGNATURE_SIZE = 64;

const fail = () => {
  throw new Error(UNVERIFIED_PARENT);
};

/** Bounds-checked reader that only accepts minimally encoded sizes. */
const reader = bytes => {
  let offset = 0;

  const take = length => {
    if (!Number.isSafeInteger(length) || length < 0 || length > bytes.length - offset) fail();
    offset += length;

    return bytes.subarray(offset - length, offset);
  };
  const uint32 = () => take(4).readUInt32LE(0);
  const varint = () => {
    const first = take(1)[0];
    if (first < 0xfd) return first;

    if (first === 0xfd) {
      const value = take(2).readUInt16LE(0);
      if (value < 0xfd) fail();

      return value;
    }

    if (first === 0xfe) {
      const value = uint32();
      if (value <= 0xffff) fail();

      return value;
    }

    // Nothing that fits in a transaction needs a 64-bit count.
    return fail();
  };

  return {
    take,
    uint32,
    varint,
    remaining: () => bytes.length - offset,
    // Each record has a minimum size, so an impossible count fails before any loop.
    count: minimumSize => {
      const total = varint();
      if (total * minimumSize > bytes.length - offset) fail();

      return total;
    },
    records: size => {
      const total = varint();
      take(total * size);

      return total;
    },
  };
};

/**
 * Read the transparent inputs and outputs of a transaction that carries
 * shielded components. The shielded records are not interpreted, but the
 * layout must account for every byte so no other encoding can be mistaken for it.
 */
const parseTransparentParts = bytes => {
  const read = reader(bytes);
  const header = read.uint32();
  const overwintered = header >>> 31 === 1;
  const version = header & 0x7fffffff;
  let group;

  if (overwintered) {
    group = read.uint32();
    const known = (version === 3 && group === OVERWINTER_GROUP) ||
      (version === 4 && group === SAPLING_GROUP);
    if (!known) fail();
  } else if (version !== 1 && version !== 2) {
    fail();
  }

  const ins = [];
  for (let i = read.count(41); i > 0; i--) {
    ins.push({
      hash: Buffer.from(read.take(32)),
      index: read.uint32(),
      script: Buffer.from(read.take(read.varint())),
      sequence: read.uint32(),
    });
  }

  const outs = [];
  for (let i = read.count(9); i > 0; i--) {
    const amount = read.take(8);
    const value = amount.readUInt32LE(4) * 0x100000000 + amount.readUInt32LE(0);
    // The transaction library represents amounts as exact numbers, as do its callers.
    if (value > Number.MAX_SAFE_INTEGER) fail();

    outs.push({value, script: Buffer.from(read.take(read.varint()))});
  }

  const locktime = read.uint32();
  const expiryHeight = overwintered ? read.uint32() : undefined;
  let shielded = 0;

  if (version === 4) {
    read.take(8);
    shielded = read.records(SPEND_SIZE) + read.records(OUTPUT_SIZE);
  }

  if (version >= 2) {
    const joinSplits = read.records(version === 4 ? SAPLING_JOINSPLIT_SIZE : SPROUT_JOINSPLIT_SIZE);
    if (joinSplits > 0) read.take(JOINSPLIT_SIGNATURE_SIZE);
  }

  if (shielded > 0) read.take(BINDING_SIGNATURE_SIZE);
  if (read.remaining() !== 0) fail();

  return {version, ins, outs, locktime, expiryHeight};
};

/** Transaction ids are the reversed double SHA-256 of the exact serialized bytes. */
export const hashTransactionId = bytes => Buffer.from(bcrypto.hash256(bytes)).reverse().toString('hex');

/**
 * Authenticate a parent transaction the transaction library cannot decode
 * because it has shielded spends, outputs or JoinSplits. The requested id
 * commits to every byte, so the transparent outputs read here are the real ones.
 */
export const readShieldedParentTransaction = (txid, hex) => {
  if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(hex)) fail();

  const bytes = Buffer.from(hex, 'hex');
  if (hashTransactionId(bytes) !== txid) throw new Error(MISMATCHED_PARENT);

  const parsed = parseTransparentParts(bytes);
  const canonical = hex.toLowerCase();

  return {
    ...parsed,
    getId: () => txid,
    toHex: () => canonical,
  };
};
