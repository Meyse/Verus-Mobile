import BigNumber from "bignumber.js";
import coinSelect from "coinselect";
import {Transaction} from "bitgo-utxo-lib";
import {getUnspentFormatted} from "../../api/channels/electrum/requests/getUnspent";
import {getOneTransaction} from "../../api/channels/electrum/requests/getTransaction";
import {buildSignedTx} from "../../crypto/buildTx";
import {modifyServiceStoredDataForUser} from "../../../actions/actions/services/dispatchers/services";
import {
  ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
  getBlockInfo,
  getMerkleRoot,
  getOneTransactionList,
  postElectrum,
} from "../../api/channels/electrum/callCreators";
import {
  ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS,
  resolvePendingElectrumPayment,
  pushTx,
  reconcileElectrumBroadcast,
  sendRawTx,
  txPreflight,
} from "../../api/channels/electrum/requests/pushTx";

jest.mock("../../../store", () => ({
  getState: () => ({authentication: {activeAccount: {accountHash: "profile"}}}),
}));

jest.mock("../../../actions/actions/services/dispatchers/services", () => ({
  modifyServiceStoredDataForUser: jest.fn(),
}));

jest.mock("../../api/channels/electrum/callCreators", () => ({
  ELECTRUM_AMBIGUOUS_BROADCAST_CODE: "ELECTRUM_AMBIGUOUS_BROADCAST",
  getBlockInfo: jest.fn(),
  getMerkleRoot: jest.fn(),
  getOneTransactionList: jest.fn(),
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
  let storedPayments;

  beforeEach(() => {
    jest.clearAllMocks();
    storedPayments = "{}";
    modifyServiceStoredDataForUser.mockImplementation(async change => {
      const next = change(JSON.parse(storedPayments));
      storedPayments = JSON.stringify(next);
      return next;
    });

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

    await expect(pushTx(COIN, "00", NO_RECONCILIATION_DELAY)).resolves.toMatchObject({
      ambiguous: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      err: true,
      result: {message: "connection timed out"},
    });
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

  it("waits 30 seconds for propagation before querying another backend", async () => {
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
    expect(ELECTRUM_RECONCILIATION_PROPAGATION_DELAY_MS).toBe(30000);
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

  it("preserves ambiguous status and local txid through sendRawTx", async () => {
    const error = new Error("connection reset");
    error.ambiguousBroadcast = true;
    postElectrum.mockRejectedValue(error);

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
    ).rejects.toMatchObject({
      ambiguousBroadcast: true,
      code: ELECTRUM_AMBIGUOUS_BROADCAST_CODE,
      localTxid: TXID,
    });
  });

  it("blocks a same-tick duplicate before it can preflight or broadcast", async () => {
    postElectrum.mockResolvedValue({msg: "success", result: TXID});
    const params = {
      ...REVIEWED_PAYMENT,
      defaultFee: COIN.fee,
      network: NETWORK,
      verifyMerkle: false,
    };

    const firstSend = sendRawTx(
      COIN,
      USER,
      "destination",
      BigNumber("0.0009"),
      params,
      NO_RECONCILIATION_DELAY,
    );
    const duplicateSend = sendRawTx(
      COIN,
      USER,
      "destination",
      BigNumber("0.0009"),
      params,
      NO_RECONCILIATION_DELAY,
    );

    await expect(duplicateSend).rejects.toMatchObject({
      ambiguousBroadcast: true,
      pendingTraditionalSend: true,
    });
    await expect(firstSend).resolves.toMatchObject({
      result: {txid: TXID},
    });

    expect(getUnspentFormatted).toHaveBeenCalledTimes(1);
    expect(buildSignedTx).toHaveBeenCalledTimes(1);
    expect(postElectrum).toHaveBeenCalledTimes(1);

    await expect(
      sendRawTx(
        COIN,
        USER,
        "next-destination",
        BigNumber("0.0009"),
        {...params, toAddress: "next-destination"},
        NO_RECONCILIATION_DELAY,
      ),
    ).resolves.toMatchObject({result: {txid: TXID}});
    expect(postElectrum).toHaveBeenCalledTimes(2);
  });

  it("retries only the exact signed transaction after an ambiguous broadcast", async () => {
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
    ).rejects.toMatchObject({
      ambiguousBroadcast: true,
      pendingTraditionalSend: true,
      localTxid: TXID,
    });

    const confirmRetry = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(resolvePendingElectrumPayment(COIN, USER, confirmRetry)).resolves.toMatchObject({
      status: "canceled", receipt: {txid: TXID},
    });
    expect(postElectrum).toHaveBeenCalledTimes(1);

    await expect(resolvePendingElectrumPayment(COIN, USER, confirmRetry)).resolves.toMatchObject({
      status: "accepted", receipt: {txid: TXID},
    });
    expect(confirmRetry).toHaveBeenCalledWith(expect.objectContaining({
      txid: TXID, description: "0.0009 LTC to destination (fee 0.0001 LTC)",
    }));

    expect(getUnspentFormatted).toHaveBeenCalledTimes(1);
    expect(buildSignedTx).toHaveBeenCalledTimes(1);
    expect(postElectrum).toHaveBeenCalledTimes(2);
    expect(postElectrum).toHaveBeenNthCalledWith(
      2,
      COIN.electrum_endpoints,
      "pushtx",
      {rawtx: "00"},
      undefined,
      expect.any(Number),
      expect.any(Function),
    );
  });

  it("blocks a changed intent while an earlier broadcast remains unresolved", async () => {
    const responseLoss = new Error("connection reset");
    responseLoss.ambiguousBroadcast = true;
    postElectrum.mockRejectedValueOnce(responseLoss);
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

    await expect(
      sendRawTx(
        COIN,
        USER,
        "different-destination",
        BigNumber("0.0009"),
        {...params, toAddress: "different-destination"},
        NO_RECONCILIATION_DELAY,
      ),
    ).rejects.toMatchObject({
      ambiguousBroadcast: true,
      pendingTraditionalSend: true,
      localTxid: TXID,
    });

    expect(buildSignedTx).toHaveBeenCalledTimes(1);
    expect(postElectrum).toHaveBeenCalledTimes(1);
  });

  it.each(["destination", "different-destination"])(
    "does not credit a previously accepted transaction to a new payment to %s", async toAddress => {
      const responseLoss = new Error("connection reset");
      responseLoss.ambiguousBroadcast = true;
      postElectrum.mockRejectedValueOnce(responseLoss);
      getOneTransaction
        .mockRejectedValueOnce(new Error("transaction not found"))
        .mockResolvedValueOnce({result: "00"});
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
      ).rejects.toMatchObject({ambiguousBroadcast: true});

      await expect(
        sendRawTx(
          COIN,
          USER,
          toAddress,
          BigNumber("0.0009"),
          {...params, toAddress},
          NO_RECONCILIATION_DELAY,
        ),
      ).rejects.toThrow("check the earlier payment");

      const confirmRetry = jest.fn();
      await expect(resolvePendingElectrumPayment(COIN, USER, confirmRetry)).resolves.toMatchObject({
        status: "accepted", receipt: {txid: TXID},
      });
      expect(confirmRetry).not.toHaveBeenCalled();
      expect(JSON.parse(storedPayments)).toEqual({});
      expect(buildSignedTx).toHaveBeenCalledTimes(1);
      expect(postElectrum).toHaveBeenCalledTimes(1);
    },
  );

  it("clears the guard after a definitive first-attempt rejection", async () => {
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
    });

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

  it("retains an earlier ambiguous guard when its exact retry is rejected", async () => {
    const responseLoss = new Error("connection reset");
    responseLoss.ambiguousBroadcast = true;
    postElectrum
      .mockRejectedValueOnce(responseLoss)
      .mockResolvedValueOnce({
        msg: "error",
        error: {code: -26, message: "transaction rejected"},
      });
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

    await expect(
      resolvePendingElectrumPayment(COIN, USER, async () => true),
    ).rejects.toMatchObject({
      ambiguousBroadcast: true,
      pendingTraditionalSend: true,
      localTxid: TXID,
    });

    await expect(
      sendRawTx(
        COIN,
        USER,
        "different-destination",
        BigNumber("0.0009"),
        {...params, toAddress: "different-destination"},
        NO_RECONCILIATION_DELAY,
      ),
    ).rejects.toMatchObject({
      ambiguousBroadcast: true,
      pendingTraditionalSend: true,
      localTxid: TXID,
    });

    expect(buildSignedTx).toHaveBeenCalledTimes(1);
    expect(postElectrum).toHaveBeenCalledTimes(2);
  });

  it("recovers a payment from storage after restart, even when its inputs are already spent", async () => {
    // Nothing in this process signed the original transaction.
    storedPayments = JSON.stringify({
      "electrum.LTC.LTC-address": {
        txid: TXID,
        rawTx: "00",
        description: "0.0009 LTC to destination (fee 0.0001 LTC)",
      },
    });
    getOneTransaction.mockResolvedValue({result: "00"});
    getUnspentFormatted.mockRejectedValue(new Error("No funds left"));

    const confirmRetry = jest.fn();
    await expect(resolvePendingElectrumPayment(COIN, USER, confirmRetry)).resolves.toMatchObject({
      status: "accepted", receipt: {txid: TXID},
    });

    // Re-entering recovery after this receipt was resolved can never build a payment.
    await expect(resolvePendingElectrumPayment(COIN, USER, confirmRetry)).resolves.toBeNull();
    expect(confirmRetry).not.toHaveBeenCalled();
    expect(getUnspentFormatted).not.toHaveBeenCalled();
    expect(buildSignedTx).not.toHaveBeenCalled();
    expect(postElectrum).not.toHaveBeenCalled();
  });

  it.each([
    [0, true, true, false],
    [20, false, true, false],
    [20, true, false, false],
    [20, true, true, true],
  ])("retires a saved payment only for a proven confirmed conflict (%j, %j, %j)", async (
    height, sameInput, validProof, shouldClear,
  ) => {
    const conflictingTxid = "c".repeat(64);
    const root = "d".repeat(64);
    const saved = {txid: TXID, rawTx: "00", description: "0.0009 LTC to destination"};
    storedPayments = JSON.stringify({"electrum.LTC.LTC-address": saved});

    Transaction.fromHex.mockImplementation(raw => ({
      getId: () => raw === "00" ? TXID : conflictingTxid,
      ins: [{index: raw === "00" || sameInput ? 0 : 1, hash: Buffer.alloc(32, 1)}],
    }));
    postElectrum.mockResolvedValue({error: {code: -25, message: "Missing inputs"}});
    getOneTransactionList.mockResolvedValue({result: [{height, raw: "01"}]});
    getMerkleRoot.mockResolvedValue({result: {root, height, index: 1}, electrumUsed: {ip: "proof"}});
    getBlockInfo.mockResolvedValue({blockHeight: 25, result: {merkle_root: validProof ? root : "bad"}});

    const recovery = resolvePendingElectrumPayment(COIN, USER, async () => true);
    if (shouldClear) {
      await expect(recovery).resolves.toMatchObject({status: "conflicted", conflictingTxid, receipt: saved});
      expect(getBlockInfo).toHaveBeenCalledWith(COIN, height, "proof", false);
      expect(JSON.parse(storedPayments)).toEqual({});
    } else {
      await expect(recovery).rejects.toMatchObject({ambiguousBroadcast: true, localTxid: TXID});
      expect(JSON.parse(storedPayments)["electrum.LTC.LTC-address"]).toEqual(saved);
    }

    expect(buildSignedTx).not.toHaveBeenCalled();
    expect(postElectrum).toHaveBeenCalledTimes(1);
  });

  it("requires a durable copy of the signed payment before relay", async () => {
    modifyServiceStoredDataForUser
      .mockImplementationOnce(async read => read({}))
      .mockRejectedValueOnce(new Error("storage unavailable"));

    await expect(sendRawTx(
      COIN, USER, "destination", BigNumber("0.0009"),
      {...REVIEWED_PAYMENT, network: NETWORK, defaultFee: COIN.fee},
    )).rejects.toThrow("storage unavailable");

    expect(buildSignedTx).toHaveBeenCalledTimes(1);
    expect(postElectrum).not.toHaveBeenCalled();
  });

  it("reports acceptance when cleaning up the receipt fails after relay", async () => {
    postElectrum.mockImplementationOnce(async () => {
      expect(JSON.parse(storedPayments)["electrum.LTC.LTC-address"]).toMatchObject({txid: TXID, rawTx: "00"});
      modifyServiceStoredDataForUser.mockRejectedValueOnce(new Error("storage unavailable"));
      return {msg: "success", result: TXID};
    });

    await expect(sendRawTx(
      COIN, USER, "destination", BigNumber("0.0009"),
      {...REVIEWED_PAYMENT, network: NETWORK, defaultFee: COIN.fee},
    )).resolves.toMatchObject({result: {txid: TXID}});

    expect(JSON.parse(storedPayments)["electrum.LTC.LTC-address"]).toMatchObject({txid: TXID, rawTx: "00"});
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
