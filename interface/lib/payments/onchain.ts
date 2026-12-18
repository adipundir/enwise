/**
 * Pure helpers for binding an on-chain stablecoin transfer to one invoice.
 *
 * How a wallet payment is matched (see also app/api/invoices/[slug]/
 * payment-intent and confirm-payment):
 *
 *  1. When the payer clicks Pay, the share page creates a payment intent for
 *     the invoice. The server fixes the chain, the stablecoin contract, the
 *     recipient (the invoice's merchant wallet), the payer (the wallet the
 *     page is connected to) and an exact amount: the outstanding balance plus
 *     a random reference of 1..9999 base units (under one cent for 6-decimal
 *     stablecoins). The page sends exactly that transfer.
 *  2. confirm-payment accepts a transaction only if one of its Transfer logs
 *     is emitted by that contract, goes from that payer to that recipient for
 *     exactly that amount, and the block was mined inside the intent's time
 *     window (not before the intent was created, not after it expired).
 *  3. A transaction hash can be recorded against one invoice only (unique
 *     index on invoice_payments(chain_id, tx_hash), hashes stored lowercase,
 *     plus an explicit check), and an intent can be consumed by one hash only.
 *
 * An unrelated transfer to the merchant's public wallet doesn't carry the
 * intent's random reference amount and wasn't mined after the intent was
 * created, so it can't be used to mark an invoice paid.
 */

import { decodeEventLog, erc20Abi } from "viem";

/** Reference ("dust") range, in token base units. 6-decimal tokens: 1 cent
 *  is 10_000 units, so the reference never changes the credited cents. */
export const REFERENCE_MIN_UNITS = 1n;
export const REFERENCE_MAX_UNITS = 9_999n;

/** How long a payer has between clicking Pay and the transfer being mined. */
export const INTENT_TTL_MS = 2 * 60 * 60 * 1000;

/** Tolerance for clock differences between this server and block
 *  timestamps when comparing against the intent's creation time. */
export const BLOCK_TIME_SKEW_MS = 2 * 60 * 1000;

export type Hex = `0x${string}`;

export function isHexAddress(s: unknown): s is Hex {
  return typeof s === "string" && /^0x[a-fA-F0-9]{40}$/.test(s);
}

export function isTxHash(s: unknown): s is Hex {
  return typeof s === "string" && /^0x[a-fA-F0-9]{64}$/.test(s);
}

export function decimalToTokenUnits(decimal: string, decimals: number): bigint {
  const negative = decimal.startsWith("-");
  const body = negative ? decimal.slice(1) : decimal;
  const [intPart, decPart = ""] = body.split(".");
  const padded = decPart.padEnd(decimals, "0").slice(0, decimals);
  const units =
    BigInt(intPart || "0") * 10n ** BigInt(decimals) + BigInt(padded || "0");
  return negative ? -units : units;
}

/** Base units → 2-decimal string, truncating (we only credit whole cents,
 *  which also drops the sub-cent payment reference). */
export function tokenUnitsToDecimal(units: bigint, decimals: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = units / divisor;
  const fractional = units % divisor;
  const centsDivisor = divisor / 100n;
  const cents = fractional / centsDivisor;
  return `${whole}.${cents.toString().padStart(2, "0")}`;
}

export type IntentTerms = {
  tokenAddress: string;
  recipientAddress: string;
  payerAddress: string;
  amountUnits: bigint;
  createdAt: Date;
  expiresAt: Date;
};

export type ReceiptLog = {
  address: string;
  data: Hex;
  topics: readonly Hex[] | [Hex, ...Hex[]] | [];
};

export type MatchResult =
  | { ok: true; from: Hex; value: bigint }
  | {
      ok: false;
      reason:
        | "no_matching_transfer"
        | "mined_before_intent"
        | "mined_after_intent_expiry"
        | "mined_before_invoice";
    };

/**
 * Check a mined, successful transaction's logs against an intent.
 * `blockTime` is the block's timestamp; `invoiceIssuedAt` the earliest time a
 * payment for this invoice could legitimately exist.
 */
export function matchTransferToIntent(params: {
  intent: IntentTerms;
  logs: readonly ReceiptLog[];
  blockTime: Date;
  invoiceIssuedAt: Date;
}): MatchResult {
  const { intent, logs, blockTime, invoiceIssuedAt } = params;
  const t = blockTime.getTime();
  if (t < invoiceIssuedAt.getTime() - BLOCK_TIME_SKEW_MS) {
    return { ok: false, reason: "mined_before_invoice" };
  }
  if (t < intent.createdAt.getTime() - BLOCK_TIME_SKEW_MS) {
    return { ok: false, reason: "mined_before_intent" };
  }
  if (t > intent.expiresAt.getTime()) {
    return { ok: false, reason: "mined_after_intent_expiry" };
  }

  const token = intent.tokenAddress.toLowerCase();
  const recipient = intent.recipientAddress.toLowerCase();
  const payer = intent.payerAddress.toLowerCase();
  for (const log of logs) {
    if (log.address.toLowerCase() !== token) continue;
    let decoded;
    try {
      decoded = decodeEventLog({
        abi: erc20Abi,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
    } catch {
      continue; // not an ERC-20 event we understand
    }
    if (decoded.eventName !== "Transfer") continue;
    const { from, to, value } = decoded.args as {
      from: Hex;
      to: Hex;
      value: bigint;
    };
    if (
      to.toLowerCase() === recipient &&
      from.toLowerCase() === payer &&
      value === intent.amountUnits
    ) {
      return { ok: true, from, value };
    }
  }
  return { ok: false, reason: "no_matching_transfer" };
}

/** Payer-facing messages for each mismatch reason. */
export const MATCH_ERRORS: Record<
  Extract<MatchResult, { ok: false }>["reason"],
  string
> = {
  no_matching_transfer:
    "transaction does not contain the transfer requested for this payment (wrong payer, recipient, token or amount)",
  mined_before_intent: "transaction was mined before this payment was started",
  mined_after_intent_expiry: "transaction was mined after this payment request expired",
  mined_before_invoice: "transaction predates this invoice",
};
