/**
 * POST /api/invoices/:slug/payment-intent
 *
 * Called by the share page when the payer clicks Pay, before the wallet
 * signs anything. Body: { chainId, payerAddress }.
 *
 * Creates a payment intent that pins the exact transfer this invoice will
 * accept: chain, stablecoin contract, recipient (the invoice's merchant
 * wallet), payer (the connected wallet) and an exact amount (outstanding
 * balance plus a random sub-cent reference). The page then sends exactly
 * that transfer and passes the intent id to confirm-payment. See
 * lib/payments/onchain.ts for how the transfer is matched.
 */

import { randomInt } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { RULES, ipSubject, rateLimit, tooManyRequests } from "@/lib/rateLimit";
import { paymentIntents } from "@/lib/db/schema";
import { loadPayableInvoice, pickChain } from "@/lib/payments/payable";
import {
  INTENT_TTL_MS,
  REFERENCE_MAX_UNITS,
  REFERENCE_MIN_UNITS,
  decimalToTokenUnits,
  isHexAddress,
} from "@/lib/payments/onchain";
import { resolveChain } from "@/lib/web3/chain";

export const runtime = "nodejs";

type Body = { chainId?: unknown; payerAddress?: unknown };

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  try {
    return await handle(req, await params);
  } catch (e) {
    console.error("[payment-intent] unhandled:", e);
    return NextResponse.json({ error: "internal error" }, { status: 500 });
  }
}

async function handle(
  req: NextRequest,
  { slug }: { slug: string },
): Promise<Response> {
  // Public endpoint: limit per client IP and per invoice link.
  const limited = await rateLimit([
    { rule: RULES.payIntentIp, subject: ipSubject(req.headers) },
    { rule: RULES.payIntentSlug, subject: slug.slice(0, 64) },
  ]);
  if (!limited.ok) return tooManyRequests(limited);

  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || !isHexAddress(body.payerAddress)) {
    return NextResponse.json({ error: "invalid payerAddress" }, { status: 400 });
  }
  const payer = body.payerAddress.toLowerCase();

  const loaded = await loadPayableInvoice(slug);
  if (!loaded.ok) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }
  if ("alreadyPaid" in loaded) {
    return NextResponse.json({ error: "invoice is already paid" }, { status: 409 });
  }
  const p = loaded.value;

  const chainId = pickChain(p, body.chainId);
  if (chainId === null) {
    return NextResponse.json(
      { error: "chain not accepted for this invoice", accepted_chain_ids: p.acceptedChainIds },
      { status: 409 },
    );
  }
  const resolved = resolveChain(chainId);
  const token = resolved.tokenAddress.toLowerCase();
  if (payer === p.merchantWallet) {
    return NextResponse.json({ error: "payer wallet is the merchant wallet" }, { status: 400 });
  }

  const outstandingUnits = decimalToTokenUnits(p.outstandingDecimal, resolved.tokenDecimals);
  if (outstandingUnits <= 0n) {
    return NextResponse.json({ error: "nothing outstanding on this invoice" }, { status: 409 });
  }

  // Pick a reference amount no other open intent to this wallet on this
  // chain is using, so two concurrent payers can never send look-alike
  // transfers. 9,999 slots; a few tries is plenty.
  const now = new Date();
  let amountUnits: bigint | null = null;
  for (let i = 0; i < 8 && amountUnits === null; i++) {
    const ref = BigInt(randomInt(Number(REFERENCE_MIN_UNITS), Number(REFERENCE_MAX_UNITS) + 1));
    const candidate = outstandingUnits + ref;
    const [clash] = await db
      .select({ id: paymentIntents.id })
      .from(paymentIntents)
      .where(
        and(
          eq(paymentIntents.chainId, chainId),
          eq(paymentIntents.recipientAddress, p.merchantWallet),
          eq(paymentIntents.amountUnits, candidate),
          isNull(paymentIntents.consumedTxHash),
          gt(paymentIntents.expiresAt, now),
        ),
      )
      .limit(1);
    if (!clash) amountUnits = candidate;
  }
  if (amountUnits === null) {
    return NextResponse.json({ error: "please try again" }, { status: 503 });
  }

  const [intent] = await db
    .insert(paymentIntents)
    .values({
      invoiceId: p.invoice.id,
      chainId,
      tokenAddress: token,
      recipientAddress: p.merchantWallet,
      payerAddress: payer,
      amountUnits,
      createdAt: now,
      expiresAt: new Date(now.getTime() + INTENT_TTL_MS),
    })
    .returning();

  return NextResponse.json(
    {
      intentId: intent!.id,
      chainId,
      tokenAddress: resolved.tokenAddress,
      recipient: p.merchantWallet,
      amountUnits: amountUnits.toString(),
      expiresAt: intent!.expiresAt.toISOString(),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
