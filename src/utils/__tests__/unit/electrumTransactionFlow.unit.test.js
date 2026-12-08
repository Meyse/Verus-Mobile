import BigNumber from "bignumber.js";
import coinSelect from "coinselect";
import {Transaction} from "bitgo-utxo-lib";
import {getUnspentFormatted} from "../../api/channels/electrum/requests/getUnspent";
import {getOneTransaction} from "../../api/channels/electrum/requests/getTransaction";
import {buildSignedTx} from "../../crypto/buildTx";
import {
  ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
  postElectrum,
} from "../../api/channels/electrum/callCreators";
import {
  ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS,
  pushTx,
  reconcileElectrumBroadcast,
  sendRawTx,
  txPreflight,
} from "../../api/channels/electrum/requests/pushTx";

jest.mock("../../api/channels/electrum/callCreators", () => ({
  ELECTRUM_AMBIGUOUS_BROADCAST_CODE: "ELECTRUM_AMBIGUOUS_BROADCAST",
  postElectrum: jest.fn(),
}));

jest.mock("../../api/channels/electrum/requests/getUnspent", () => ({
  getUnspentFormatted: jest.fn(),
}));

jest.mock("../../api/channels/electrum/requests/getTransaction", () => ({
  getOneTransaction: jest.fn(),
}));

jest.mock("../../crypto/buildTx", () => ({
  buildSignedTx: jest.fn(),
}));

jest.mock("../../auth/authBox", () => ({
  requestPrivKey: jest.fn(() => Promise.resolve("mock-wif")),
}));

jest.mock("coinselect", () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock("bitgo-utxo-lib", () => ({
  address: {toOutputScript: recipient => Buffer.from(recipient)},
  networks: {
    default: {coin: "default"},
    ltc: {coin: "litecoin"},
  },
  Transaction: {
    fromHex: jest.fn(),
  },
}));

const TXID = "b".repeat(64);
const NETWORK = {coin: "litecoin"};
const COIN = {
  id: "LTC",
  decimals: 8,
  display_ticker: "LTC",
  electrum_endpoints: ["electrum.example:50001:t"],
  fee: 10000,
};
const USER = {
  id: "profile",
  accountHash: "profile",
  keys: {
    LTC: {
      electrum: {
        addresses: ["LTC-address"],
      },
    },
  },
};
const VERIFIED_UTXO = {
  txid: TXID,
  vout: 0,
  amountSats: 100000,
  reportedValueSats: 100000,
  verifiedValueSats: 100000,
  verifiedTxid: true,
  verifiedMerkle: true,
  interestSats: 0,
};
const REVIEWED_PAYMENT = {
  fromAddress: USER.keys.LTC.electrum.addresses[0],
  toAddress: "destination",
  value: "0.0009",
  fee: "0.0001",
};

const NO_RECONCILIATION_DELAY = {propagationDelayMs: 0};

describe("Electrum transaction flow security", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    getUnspentFormatted.mockResolvedValue({
      utxoList: [VERIFIED_UTXO],
      unshieldedFunds: BigNumber(0),
    });
    coinSelect.mockImplementation(inputs => ({
      inputs,
      outputs: [{value: 100000}],
      fee: 0,
    }));
    buildSignedTx.mockReturnValue("00");
    getOneTransaction.mockRejectedValue(new Error("transaction not found"));
    Transaction.fromHex.mockReturnValue({
      getId: () => TXID,
      get outs() {
        const recipient = buildSignedTx.mock.lastCall?.[0] || "destination";
        return [{value: 90000, script: Buffer.from(recipient)}];
      },
      byteLength: () => 192,
    });
  });

  it("verifies previous transactions with cross-server checks disabled", async () => {
    const result = await txPreflight(
      COIN,
      USER,
      "destination",
      BigNumber("0.0009"),
      {
        ...REVIEWED_PAYMENT,
        defaultFee: COIN.fee,
        network: NETWORK,
        verifyMerkle: false,
      },
      true,
    );

    expect(getUnspentFormatted).toHaveBeenCalledWith(
      COIN,
      USER,
      false,
      true,
    );
    expect(coinSelect.mock.calls[0][0][0].value).toBe(100000);
    expect(buildSignedTx.mock.calls[0][4][0]).toEqual(
      expect.objectContaining({
        value: 100000,
        verifiedValueSats: 100000,
      }),
    );
    expect(result.err).toBe(false);
    expect(result.result.fee).toBe("0.0001");
  });

  it("rejects unverified inputs even when no cross-server check is requested", async () => {
    getUnspentFormatted.mockResolvedValue({
      utxoList: [
        {
          ...VERIFIED_UTXO,
          verifiedTxid: false,
          verifiedMerkle: false,
          verifiedValueSats: undefined,
        },
      ],
      unshieldedFunds: BigNumber(0),
    });

    await expect(txPreflight(
      COIN, USER, "destination", BigNumber("0.0009"),
      {...REVIEWED_PAYMENT, defaultFee: COIN.fee, network: NETWORK, verifyMerkle: false},
      true,
    )).rejects.toThrow("hash-verified previous transactions");

    expect(buildSignedTx).not.toHaveBeenCalled();
    expect(coinSelect).not.toHaveBeenCalled();
  });

  it("builds and sends from server-reported inputs at the lowest verification level", async () => {
    getUnspentFormatted.mockResolvedValue({
      utxoList: [
        {
          ...VERIFIED_UTXO,
          verifiedTxid: false,
          verifiedMerkle: false,
          verifiedValueSats: undefined,
        },
      ],
      unshieldedFunds: BigNumber(0),
    });
    postElectrum.mockResolvedValue({msg: "success", result: TXID});
    const settings = {
      ...REVIEWED_PAYMENT,
      defaultFee: COIN.fee,
      network: NETWORK,
      verifyMerkle: false,
      verifyTxid: false,
    };

    const review = await txPreflight(COIN, USER, "destination", BigNumber("0.0009"), settings, "electrum");
    expect(review).toMatchObject({err: false, result: {fee: "0.0001", value: "0.0009"}});
    expect(getUnspentFormatted).toHaveBeenLastCalledWith(COIN, USER, false, false);

    await expect(sendRawTx(
      COIN, USER, "destination", BigNumber("0.0009"), {...settings, ...review.result}, NO_RECONCILIATION_DELAY,
    )).resolves.toMatchObject({result: {txid: TXID, utxoCrossChecked: false}});
    expect(buildSignedTx.mock.calls[0][4][0]).toEqual(expect.objectContaining({value: 100000}));
  });

  it("only requests signing on final submission, even when the router passes its channel", async () => {
    const result = await txPreflight(
      COIN, USER, "destination", BigNumber("0.0009"),
      {defaultFee: COIN.fee, network: NETWORK}, "electrum",
    );

    expect(result.result.value).toBe("0.0009");
    expect(buildSignedTx).not.toHaveBeenCalled();
  });

  it("preserves the reviewed send-max payment and returns KMD interest as change", async () => {
    const coin = {...COIN, id: "KMD"};
    const user = {accountHash: USER.accountHash, keys: {KMD: {electrum: {addresses: ["wallet"]}}}};
    const settings = {defaultFee: COIN.fee, network: {coin: "kmd"}, verifyMerkle: false};

    getUnspentFormatted.mockResolvedValue({
      utxoList: [{...VERIFIED_UTXO, interestSats: 5000, verifiedMerkle: false}],
      unshieldedFunds: BigNumber(0),
    });
    const {result: review} = await txPreflight(coin, user, "destination", BigNumber("0.001"), settings);
    expect(review.value).toBe("0.0009");
    expect(review.params.change).toBe(5000);

    Transaction.fromHex.mockReturnValue({
      getId: () => TXID,
      outs: [
        {value: 90000, script: Buffer.from("destination")},
        {value: 5000, script: Buffer.from("wallet")},
      ],
      byteLength: () => 226,
    });
    postElectrum.mockResolvedValue({result: TXID});

    const sent = await sendRawTx(
      coin, user, "destination", BigNumber(review.value), {...settings, ...review}, NO_RECONCILIATION_DELAY,
    );
    expect(sent.result).toMatchObject({value: review.value, fee: review.fee, utxoCrossChecked: false});
  });

  it.each([
    {fee: "0.00009"},
    {value: "0.001"},
    {toAddress: "previous-destination"},
    {fromAddress: "previous-wallet"},
  ])("requires a fresh review when the rebuilt payment differs from %j", async changed => {
    const review = {...REVIEWED_PAYMENT, ...changed, defaultFee: COIN.fee, network: NETWORK};

    await expect(sendRawTx(
      COIN, USER, "destination", BigNumber(review.value), review, NO_RECONCILIATION_DELAY,
    )).rejects.toThrow("Review the transaction again");

    expect(buildSignedTx).not.toHaveBeenCalled();
    expect(postElectrum).not.toHaveBeenCalled();
  });

  it.each([
    {value: 80000, script: Buffer.from("destination")},
    {value: 90000, script: Buffer.from("wrong-destination")},
  ])("rejects a signed output that differs in amount or destination", async output => {
    Transaction.fromHex.mockReturnValue({
      getId: () => TXID,
      outs: [output],
      byteLength: () => 192,
    });

    await expect(
      txPreflight(
        COIN,
        USER,
        "destination",
        BigNumber("0.0009"),
        {
          ...REVIEWED_PAYMENT,
          defaultFee: COIN.fee,
          network: NETWORK,
          verifyMerkle: false,
        },
        true,
      ),
    ).rejects.toThrow("signed outputs do not match");
  });

  it("fails before coin selection when Electrum under-reports an input", async () => {
    getUnspentFormatted.mockResolvedValue({
      utxoList: [
        {
          ...VERIFIED_UTXO,
          amountSats: 100000,
          reportedValueSats: 1000,
        },
      ],
      unshieldedFunds: BigNumber(0),
    });

    await expect(
      txPreflight(
        COIN,
        USER,
        "destination",
        BigNumber("0.0009"),
        {
          ...REVIEWED_PAYMENT,
          defaultFee: COIN.fee,
          network: NETWORK,
          verifyMerkle: false,
        },
        false,
      ),
    ).rejects.toThrow("does not match the hash-verified previous transaction");
    expect(coinSelect).not.toHaveBeenCalled();
  });

  it("keeps a proxy error without a node rejection code ambiguous", async () => {
    postElectrum.mockResolvedValue({msg: "error", result: "connection timed out"});

    const result = await pushTx(COIN, "00", NO_RECONCILIATION_DELAY);

    expect(result).toMatchObject({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      err: true,
      localTxid: TXID,
      result: {detail: "connection timed out"},
    });
    expect(result.result.message).toBe(
      "The broadcast status of this transaction is unknown. It may or may not have been sent." +
      `\n\nTransaction ID: ${TXID}` +
      "\n\nCheck your transaction history before sending again." +
      "\n\nDetails: connection timed out",
    );
    // The signed transaction is looked up exactly once.
    expect(getOneTransaction).toHaveBeenCalledTimes(1);
    expect(postElectrum).toHaveBeenCalledTimes(1);
  });

  it("recognizes a structured RPC rejection as definite", async () => {
    postElectrum.mockResolvedValue({
      result: {code: -26, message: "txn-mempool-conflict"},
    });

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      ambiguous: false,
      code: -26,
      err: true,
      result: {message: "txn-mempool-conflict"},
    });
  });

  it("reconciles an already-known transaction returned inside a rejection envelope", async () => {
    postElectrum.mockResolvedValue({result: {code: -26, message: "txn-already-in-mempool"}});
    getOneTransaction.mockResolvedValue({result: "00"});

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      reconciled: true, result: {txid: TXID},
    });
  });

  it("returns an ambiguous state when a success response has no txid", async () => {
    postElectrum.mockResolvedValue({msg: "success", result: "not-a-txid"});

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      err: true,
      localTxid: TXID,
    });
  });

  it("rejects a server txid that does not match the locally signed transaction", async () => {
    const wrongTxid = "c".repeat(64);
    postElectrum.mockResolvedValue({msg: "success", result: wrongTxid});

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      err: true,
      localTxid: TXID,
      serverTxid: wrongTxid,
    });
  });

  it("returns an ambiguous state when the response is lost after dispatch", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      err: true,
      localTxid: TXID,
    });
  });

  it("safely reconciles response loss only when exact local tx lookup succeeds", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);
    getOneTransaction.mockResolvedValue({result: "00"});

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toEqual({
      err: false,
      reconciled: true,
      result: {
        params: {reconciled: true},
        txid: TXID,
      },
    });
    expect(getOneTransaction).toHaveBeenCalledWith(COIN, TXID);
  });

  it("keeps response loss ambiguous when lookup returns a different transaction", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);
    getOneTransaction.mockResolvedValue({result: "different-raw-transaction"});
    Transaction.fromHex.mockImplementation(rawTransaction => ({
      getId: () =>
        rawTransaction === "different-raw-transaction"
          ? "e".repeat(64)
          : TXID,
      outs: [{value: 90000}],
      byteLength: () => 192,
    }));

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      err: true,
      localTxid: TXID,
    });
  });

  it("bounds an unavailable exact-transaction reconciliation lookup", async () => {
    jest.useFakeTimers();
    getOneTransaction.mockReturnValue(new Promise(() => {}));

    try {
      const reconciliation = reconcileElectrumBroadcast(
        COIN,
        TXID,
        NETWORK,
        {
          requestTimeoutMs: 25,
          propagationDelayMs: 0,
        },
      );
      jest.advanceTimersByTime(25);

      await expect(reconciliation).resolves.toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("waits only a few seconds for propagation before the single lookup", async () => {
    let releaseDelay;
    const wait = jest.fn(
      () => new Promise(resolve => {
        releaseDelay = resolve;
      }),
    );
    getOneTransaction.mockResolvedValue({result: "00"});
    const onReconciliationStatus = jest.fn();

    const reconciliation = reconcileElectrumBroadcast(
      COIN,
      TXID,
      NETWORK,
      {wait, onReconciliationStatus},
    );

    await Promise.resolve();
    expect(wait).toHaveBeenCalledWith(
      ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS,
    );
    expect(ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS).toBeLessThanOrEqual(5000);
    expect(getOneTransaction).not.toHaveBeenCalled();

    releaseDelay();

    await expect(reconciliation).resolves.toBe(true);
    expect(getOneTransaction).toHaveBeenCalledWith(COIN, TXID);
    expect(onReconciliationStatus.mock.calls).toEqual([
      [
        expect.objectContaining({
          phase: 'waiting',
          delayMs: ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS,
          txid: TXID,
          coinId: COIN.id,
        }),
      ],
      [
        expect.objectContaining({
          phase: 'checking',
          delayMs: ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS,
          txid: TXID,
          coinId: COIN.id,
        }),
      ],
    ]);
  });

  it("reads reconciliation options from params when the router passes channelId sixth", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);
    getOneTransaction.mockResolvedValue({result: "00"});
    const onReconciliationStatus = jest.fn();

    await expect(
      sendRawTx(
        COIN,
        USER,
        "destination",
        BigNumber("0.0009"),
        {
          ...REVIEWED_PAYMENT,
          defaultFee: COIN.fee,
          network: NETWORK,
          verifyMerkle: false,
          reconciliationOptions: {
            propagationDelayMs: 0,
            onReconciliationStatus,
          },
        },
        "electrum",
      ),
    ).resolves.toMatchObject({
      reconciled: true,
      result: {txid: TXID},
    });
    expect(onReconciliationStatus.mock.calls).toEqual([
      [expect.objectContaining({phase: 'waiting', delayMs: 0, txid: TXID})],
      [expect.objectContaining({phase: 'checking', delayMs: 0, txid: TXID})],
    ]);
  });

  it("reports an unknown broadcast status with the txid when the lookup finds nothing", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);

    const failure = await sendRawTx(
      COIN,
      USER,
      "destination",
      BigNumber("0.0009"),
      {
        ...REVIEWED_PAYMENT,
        defaultFee: COIN.fee,
        network: NETWORK,
        verifyMerkle: false,
      },
      NO_RECONCILIATION_DELAY,
    ).catch(e => e);

    expect(failure).toMatchObject({
      ambiguousBroadcast: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      localTxid: TXID,
    });
    expect(failure.message).toContain("broadcast status of this transaction is unknown");
    expect(failure.message).toContain(`Transaction ID: ${TXID}`);
    expect(failure.message).toContain("Check your transaction history before sending again.");
    expect(getOneTransaction).toHaveBeenCalledTimes(1);
    expect(postElectrum).toHaveBeenCalledTimes(1);
  });

  it("treats the send as successful when the lookup finds the signed transaction", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);
    getOneTransaction.mockResolvedValue({result: "00"});

    await expect(
      sendRawTx(
        COIN,
        USER,
        "destination",
        BigNumber("0.0009"),
        {
          ...REVIEWED_PAYMENT,
          defaultFee: COIN.fee,
          network: NETWORK,
          verifyMerkle: false,
        },
        NO_RECONCILIATION_DELAY,
      ),
    ).resolves.toMatchObject({
      err: false,
      result: {txid: TXID, toAddress: "destination", value: "0.0009", fee: "0.0001"},
    });
    expect(postElectrum).toHaveBeenCalledTimes(1);
  });

  it("does not block a new send right after an ambiguous failure", async () => {
    const responseLoss = new Error("connection reset");
    responseLoss.ambiguousBroadcast = true;
    postElectrum
      .mockRejectedValueOnce(responseLoss)
      .mockResolvedValueOnce({msg: "success", result: TXID});
    const params = {
      ...REVIEWED_PAYMENT,
      defaultFee: COIN.fee,
      network: NETWORK,
      verifyMerkle: false,
    };

    await expect(
      sendRawTx(
        COIN,
        USER,
        "destination",
        BigNumber("0.0009"),
        params,
        NO_RECONCILIATION_DELAY,
      ),
    ).rejects.toMatchObject({ambiguousBroadcast: true, localTxid: TXID});

    // Nothing was recorded, so a different payment is built, signed and sent.
    await expect(
      sendRawTx(
        COIN,
        USER,
        "different-destination",
        BigNumber("0.0009"),
        {...params, toAddress: "different-destination"},
        NO_RECONCILIATION_DELAY,
      ),
    ).resolves.toMatchObject({result: {txid: TXID, toAddress: "different-destination"}});

    expect(getUnspentFormatted).toHaveBeenCalledTimes(2);
    expect(buildSignedTx).toHaveBeenCalledTimes(2);
    expect(postElectrum).toHaveBeenCalledTimes(2);
    expect(postElectrum).toHaveBeenNthCalledWith(
      2,
      COIN.electrum_endpoints,
      "pushtx",
      {rawtx: "00"},
    );
  });

  it("reports a definite node rejection as the node's error and allows another send", async () => {
    postElectrum
      .mockResolvedValueOnce({
        msg: "error",
        error: {code: -26, message: "mandatory-script-verify-flag-failed"},
      })
      .mockResolvedValueOnce({msg: "success", result: TXID});
    const params = {
      ...REVIEWED_PAYMENT,
      defaultFee: COIN.fee,
      network: NETWORK,
      verifyMerkle: false,
    };

    await expect(
      sendRawTx(
        COIN,
        USER,
        "destination",
        BigNumber("0.0009"),
        params,
        NO_RECONCILIATION_DELAY,
      ),
    ).rejects.toMatchObject({
      ambiguousBroadcast: false,
      code: -26,
      message: "mandatory-script-verify-flag-failed",
    });
    // A definite rejection needs no lookup.
    expect(getOneTransaction).not.toHaveBeenCalled();

    await expect(
      sendRawTx(
        COIN,
        USER,
        "different-destination",
        BigNumber("0.0009"),
        {...params, toAddress: "different-destination"},
        NO_RECONCILIATION_DELAY,
      ),
    ).resolves.toMatchObject({result: {txid: TXID}});

    expect(buildSignedTx).toHaveBeenCalledTimes(2);
    expect(postElectrum).toHaveBeenCalledTimes(2);
  });

  it("accepts only a valid transaction id as broadcast success", async () => {
    const wait = jest.fn(() => Promise.resolve());
    const onReconciliationStatus = jest.fn();
    postElectrum.mockResolvedValue({msg: "success", result: TXID});

    await expect(
      pushTx(COIN, "00", {wait, onReconciliationStatus}),
    ).resolves.toEqual({
      err: false,
      result: {params: {}, txid: TXID},
    });
    expect(wait).not.toHaveBeenCalled();
    expect(onReconciliationStatus).not.toHaveBeenCalled();
  });
});
