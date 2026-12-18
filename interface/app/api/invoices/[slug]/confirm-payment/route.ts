/**
 * POST /api/invoices/:slug/confirm-payment
 *
 * Body: { txHash, chainId, intentId }.
 *
 * Called by the share page after the payer's wallet sent the transfer that a
 * payment intent (POST ./payment-intent) asked for. We verify on-chain, via
 * our own RPC, that the transaction:
 *   - succeeded on the intent's chain,
 *   - contains a Transfer log from the intent's stablecoin contract, from the
 *     intent's payer wallet, to the intent's recipient (the invoice's
 *     merchant wallet), for exactly the intent's amount (outstanding balance
 *     plus a random sub-cent reference),
 *   - was mined after the invoice was created and inside the intent's window
 *     (not before the intent existed, not after it expired),
 *   - covers the invoice's current outstanding balance,
 *   - and that the hash isn't already credited to another invoice and the
 *     intent wasn't consumed by a different hash.
 * Only then is the payment recorded and the invoice marked paid. See
 * lib/payments/onchain.ts. Idempotent per (chainId, txHash) for this invoice.
 */

import { NextResponse, type NextRequest } from "next/server";
import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { createPublicClient } from "viem";
import { db } from "@/lib/db";
import { RULES, ipSubject, rateLimit, tooManyRequests } from "@/lib/rateLimit";
import { invoicePayments, paymentIntents } from "@/lib/db/schema";
import { recordOnchainPayment } from "@/lib/invoices";
import { sendPaymentReceivedEmails } from "@/lib/email/sendPaymentReceived";
import { loadPayableInvoice } from "@/lib/payments/payable";
import {
  MATCH_ERRORS,
  decimalToTokenUnits,
  isTxHash,
  matchTransferToIntent,
  tokenUnitsToDecimal,
  type Hex,
} from "@/lib/payments/onchain";
import { isSupportedChainId, resolveChain, transportFor } from "@/lib/web3/chain";

const REQUIRED_CONFIRMATIONS = 1;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const runtime = "nodejs";

type Body = { txHash?: unknown; chainId?: unknown; intentId?: unknown };

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  try {
    return await handle(req, await params);
  } catch (e) {
    console.error("[confirm-payment] unhandled:", e);
    return NextResponse.json({ error: "internal error" }, { status: 500 });
  }
}

function fail(status: number, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error, ...extra }, { status });
}

async function handle(
  req: NextRequest,
  { slug }: { slug: string },
): Promise<Response> {
  // Public endpoint: limit per client IP and per invoice link.
  const limited = await rateLimit([
    { rule: RULES.payConfirmIp, subject: ipSubject(req.headers) },
    { rule: RULES.payConfirmSlug, subject: slug.slice(0, 64) },
  ]);
  if (!limited.ok) return tooManyRequests(limited);

  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || !isTxHash(body.txHash)) return fail(400, "invalid txHash");
  const txHash = body.txHash.toLowerCase() as Hex;
  if (typeof body.intentId !== "string" || !UUID_RE.test(body.intentId)) {
    // Older page builds confirmed without an intent. Those can't be bound
    // to this invoice, so they're refused; a reload gets the current page.
    return fail(409, "payment request missing. Reload the invoice page and try again.");
  }
  const intentId = body.intentId;

  const loaded = await loadPayableInvoice(slug);
  if (!loaded.ok) return fail(loaded.status, loaded.error);
  if ("alreadyPaid" in loaded) {
    return NextResponse.json({ ok: true, alreadyPaid: true });
  }
  const { invoice, outstandingDecimal } = loaded.value;

  const [intent] = await db
    .select()
    .from(paymentIntents)
    .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.invoiceId, invoice.id)));
  if (!intent || !isSupportedChainId(intent.chainId)) {
    return fail(404, "unknown payment request");
  }
  if (body.chainId !== undefined && body.chainId !== intent.chainId) {
    return fail(409, "chain does not match the payment request");
  }
  if (intent.consumedTxHash && intent.consumedTxHash !== txHash) {
    return fail(409, "this payment request was already completed by another transaction");
  }

  // Cheap pre-check before touching the RPC: one hash pays one invoice.
  const [used] = await db
    .select({ invoiceId: invoicePayments.invoiceId })
    .from(invoicePayments)
    .where(and(eq(invoicePayments.chainId, intent.chainId), eq(invoicePayments.txHash, txHash)));
  if (used && used.invoiceId !== invoice.id) {
    return fail(409, "this transaction has already been used to pay another invoice");
  }

  const resolved = resolveChain(intent.chainId);
  if (resolved.tokenAddress.toLowerCase() !== intent.tokenAddress) {
    return fail(409, "payment request token no longer matches this chain");
  }
  const publicClient = createPublicClient({
    chain: resolved.chain,
    transport: transportFor(resolved),
  });

  let receipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      confirmations: REQUIRED_CONFIRMATIONS,
      timeout: 60_000,
    });
  } catch (e) {
    console.error("[confirm-payment] waitForTransactionReceipt failed:", e);
    return fail(502, "transaction not found or timed out");
  }
  if (receipt.status !== "success") {
    return fail(409, "transaction reverted on-chain");
  }

  let blockTime: Date;
  try {
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    blockTime = new Date(Number(block.timestamp) * 1000);
  } catch (e) {
    console.error("[confirm-payment] getBlock failed:", e);
    return fail(502, "could not read the transaction's block");
  }

  const match = matchTransferToIntent({
    intent: {
      tokenAddress: intent.tokenAddress,
      recipientAddress: intent.recipientAddress,
      payerAddress: intent.payerAddress,
      amountUnits: intent.amountUnits,
      createdAt: intent.createdAt,
      expiresAt: intent.expiresAt,
    },
    logs: receipt.logs,
    blockTime,
    invoiceIssuedAt: invoice.createdAt,
  });
  if (!match.ok) return fail(409, MATCH_ERRORS[match.reason]);

  const outstandingUnits = decimalToTokenUnits(outstandingDecimal, resolved.tokenDecimals);
  if (match.value < outstandingUnits) {
    return fail(409, "transferred amount is less than outstanding", {
      outstanding_units: outstandingUnits.toString(),
      transferred_units: match.value.toString(),
    });
  }

  const result = await recordOnchainPayment({
    invoiceId: invoice.id,
    chainId: resolved.chainId,
    txHash,
    paymentMethod: "direct_transfer",
    // On-chain Transfer.from (== the intent's payer) is the canonical payer.
    payerAddress: match.from.toLowerCase(),
    amount: tokenUnitsToDecimal(match.value, resolved.tokenDecimals),
    currency: "USD",
    paidAt: blockTime,
    intentId: intent.id,
  });
  if (!result.ok) {
    return fail(result.code === "intent_invalid" ? 404 : 409, result.message);
  }

  if (!result.alreadyRecorded) {
    const credited = result.credited;
    after(async () => {
      try {
        await sendPaymentReceivedEmails({
          invoiceId: invoice.id,
          amount: credited,
          currency: "USD",
          txHash,
          chainId: resolved.chainId,
        });
      } catch (err) {
        console.error("[confirm-payment] email send threw:", err);
      }
    });
  }

  return NextResponse.json({
    ok: true,
    alreadyRecorded: result.alreadyRecorded,
    invoiceStatus: result.invoiceStatus,
  });
}
