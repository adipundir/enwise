import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, erc20Abi } from "viem";
import {
  decimalToTokenUnits,
  matchTransferToIntent,
  tokenUnitsToDecimal,
  type Hex,
  type ReceiptLog,
} from "./onchain";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const OTHER_TOKEN = "0x1111111111111111111111111111111111111111";
const MERCHANT = "0x2222222222222222222222222222222222222222";
const PAYER = "0x3333333333333333333333333333333333333333";
const STRANGER = "0x4444444444444444444444444444444444444444";

function transferLog(token: string, from: string, to: string, value: bigint): ReceiptLog {
  return {
    address: token,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: "Transfer",
      args: { from: from as Hex, to: to as Hex },
    }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
  };
}

const invoiceIssuedAt = new Date("2026-12-01T10:00:00Z");
const intentCreated = new Date("2026-12-10T12:00:00Z");
const intent = {
  tokenAddress: USDC,
  recipientAddress: MERCHANT,
  payerAddress: PAYER,
  amountUnits: 5_000_000_000n + 4_217n, // $5,000 + sub-cent reference
  createdAt: intentCreated,
  expiresAt: new Date(intentCreated.getTime() + 2 * 3600_000),
};
const minedJustAfter = new Date(intentCreated.getTime() + 30_000);

test("accepts the exact transfer the intent asked for", () => {
  const r = matchTransferToIntent({
    intent,
    logs: [transferLog(USDC, PAYER, MERCHANT, intent.amountUnits)],
    blockTime: minedJustAfter,
    invoiceIssuedAt,
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.value, intent.amountUnits);
});

test("rejects an unrelated transfer of the full amount (no reference)", () => {
  const r = matchTransferToIntent({
    intent,
    logs: [transferLog(USDC, PAYER, MERCHANT, 5_000_000_000n)],
    blockTime: minedJustAfter,
    invoiceIssuedAt,
  });
  assert.deepEqual(r, { ok: false, reason: "no_matching_transfer" });
});

test("rejects a larger unrelated transfer to the merchant", () => {
  const r = matchTransferToIntent({
    intent,
    logs: [transferLog(USDC, STRANGER, MERCHANT, 9_000_000_000n)],
    blockTime: minedJustAfter,
    invoiceIssuedAt,
  });
  assert.equal(r.ok, false);
});

test("rejects a transaction mined before the intent existed (older tx)", () => {
  const r = matchTransferToIntent({
    intent,
    logs: [transferLog(USDC, PAYER, MERCHANT, intent.amountUnits)],
    blockTime: new Date(intentCreated.getTime() - 60 * 60_000),
    invoiceIssuedAt,
  });
  assert.deepEqual(r, { ok: false, reason: "mined_before_intent" });
});

test("rejects a transaction that predates the invoice", () => {
  const r = matchTransferToIntent({
    intent,
    logs: [transferLog(USDC, PAYER, MERCHANT, intent.amountUnits)],
    blockTime: new Date("2026-11-01T00:00:00Z"),
    invoiceIssuedAt,
  });
  assert.deepEqual(r, { ok: false, reason: "mined_before_invoice" });
});

test("rejects a transaction mined after the intent expired", () => {
  const r = matchTransferToIntent({
    intent,
    logs: [transferLog(USDC, PAYER, MERCHANT, intent.amountUnits)],
    blockTime: new Date(intent.expiresAt.getTime() + 1000),
    invoiceIssuedAt,
  });
  assert.deepEqual(r, { ok: false, reason: "mined_after_intent_expiry" });
});

test("rejects the right amount from a different payer, token or recipient", () => {
  for (const log of [
    transferLog(USDC, STRANGER, MERCHANT, intent.amountUnits),
    transferLog(OTHER_TOKEN, PAYER, MERCHANT, intent.amountUnits),
    transferLog(USDC, PAYER, STRANGER, intent.amountUnits),
  ]) {
    const r = matchTransferToIntent({ intent, logs: [log], blockTime: minedJustAfter, invoiceIssuedAt });
    assert.equal(r.ok, false);
  }
});

test("address comparison is case-insensitive", () => {
  const r = matchTransferToIntent({
    intent: { ...intent, tokenAddress: USDC.toUpperCase().replace("0X", "0x") },
    logs: [transferLog(USDC, PAYER, MERCHANT, intent.amountUnits)],
    blockTime: minedJustAfter,
    invoiceIssuedAt,
  });
  assert.equal(r.ok, true);
});

test("unit conversion credits whole cents only", () => {
  assert.equal(decimalToTokenUnits("5000.00", 6), 5_000_000_000n);
  assert.equal(decimalToTokenUnits("236.5", 6), 236_500_000n);
  assert.equal(tokenUnitsToDecimal(5_000_004_217n, 6), "5000.00");
  assert.equal(tokenUnitsToDecimal(236_509_999n, 6), "236.50");
});
