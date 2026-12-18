import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { businesses, invoices, type Invoice } from "@/lib/db/schema";
import { addAmounts } from "@/lib/money";
import {
  paymentMethodEnabled,
  type DisplayOverrides,
} from "@/lib/invoices/displayResolver";
import {
  defaultSelectedChainId,
  isSupportedChainId,
  resolveAcceptedChainIds,
  type SupportedChainId,
} from "@/lib/web3/chain";
import { isHexAddress, type Hex } from "@/lib/payments/onchain";

export type PayableInvoice = {
  invoice: Invoice;
  /** Lowercased merchant wallet for this invoice (snapshot, else live). */
  merchantWallet: Hex;
  acceptedChainIds: SupportedChainId[];
  preferredChainId: number | null;
  /** total - amount_paid, as a 2-decimal string. */
  outstandingDecimal: string;
};

export type LoadResult =
  | { ok: true; value: PayableInvoice }
  | { ok: true; alreadyPaid: true; invoice: Invoice }
  | { ok: false; status: number; error: string };

/**
 * Load an invoice by its share slug for the public wallet-payment routes,
 * with the same visibility rules as the share page: sharing must be enabled
 * and the invoice not deleted. Only finalized ("sent") USD invoices with a
 * merchant EVM wallet can be paid; drafts and void invoices are refused.
 */
export async function loadPayableInvoice(slug: string): Promise<LoadResult> {
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.shareSlug, slug),
        eq(invoices.shareEnabled, true),
        isNull(invoices.deletedAt),
      ),
    );
  if (!invoice) return { ok: false, status: 404, error: "invoice not found" };
  if (invoice.status === "paid") return { ok: true, alreadyPaid: true, invoice };
  if (invoice.status === "void") {
    return { ok: false, status: 409, error: "invoice is void" };
  }
  if (invoice.status !== "sent") {
    return { ok: false, status: 409, error: "invoice has not been issued yet" };
  }
  if (invoice.currency.toUpperCase() !== "USD") {
    return { ok: false, status: 409, error: "invoice currency is not USD" };
  }
  if (!paymentMethodEnabled(invoice, "crypto_wallet")) {
    return { ok: false, status: 409, error: "wallet payments are not enabled for this invoice" };
  }

  const [biz] = await db
    .select({
      wallet: businesses.evmWalletAddress,
      paymentChainId: businesses.paymentChainId,
      acceptedChainIds: businesses.acceptedChainIds,
    })
    .from(businesses)
    .where(eq(businesses.id, invoice.businessId));

  // Wallet: the same resolution the share page uses for the Pay button.
  // A per-invoice display override (set by the merchant) wins, including an
  // explicit null; else the finalize-time snapshot (a finalized invoice
  // always reads its snapshot, as the page does); else the live wallet.
  const overrides = (invoice.displayOverrides ?? {}) as DisplayOverrides;
  const bizOv = overrides.business;
  const baseWallet = invoice.businessNameSnapshot
    ? invoice.businessEvmWalletAddressSnapshot
    : (biz?.wallet ?? null);
  const walletCandidate =
    bizOv && "evm_wallet_address" in bizOv
      ? (bizOv.evm_wallet_address ?? null)
      : baseWallet;
  const merchantWallet: Hex | null = isHexAddress(walletCandidate)
    ? (walletCandidate.toLowerCase() as Hex)
    : null;
  if (!merchantWallet) {
    return { ok: false, status: 409, error: "merchant wallet not configured on this invoice" };
  }

  const acceptedChainIds = resolveAcceptedChainIds({
    invoiceAccepted: invoice.acceptedChainIds,
    businessAccepted: biz?.acceptedChainIds ?? null,
    businessPreferred: biz?.paymentChainId ?? null,
  });

  return {
    ok: true,
    value: {
      invoice,
      merchantWallet,
      acceptedChainIds,
      preferredChainId: biz?.paymentChainId ?? null,
      outstandingDecimal: addAmounts(invoice.total, `-${invoice.amountPaid}`),
    },
  };
}

/** Validate the payer's chain choice against the invoice's accepted set.
 *  A missing chainId falls back to the merchant's preferred chain. */
export function pickChain(
  p: PayableInvoice,
  requested: unknown,
): SupportedChainId | null {
  if (requested === undefined || requested === null) {
    const id = defaultSelectedChainId(p.acceptedChainIds, p.preferredChainId);
    return isSupportedChainId(id) ? id : null;
  }
  if (isSupportedChainId(requested) && p.acceptedChainIds.includes(requested)) {
    return requested;
  }
  return null;
}
