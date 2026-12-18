import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

// Enums

export const invoiceStatus = pgEnum("invoice_status", [
  "draft",
  "sent",
  "paid",
  "void",
]);

export const recurringInterval = pgEnum("recurring_interval", [
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "yearly",
]);

// Auth.js tables. shape dictated by @auth/drizzle-adapter

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", {
    mode: "date",
    withTimezone: true,
  }),
  image: text("image"),
  defaultBusinessId: uuid("default_business_id").references(
    (): AnyPgColumn => businesses.id,
    { onDelete: "set null" },
  ),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date", withTimezone: true }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// Businesses. the tenant unit. A user can own many. they bill clients
// from each one independently.

export const businesses = pgTable(
  "businesses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    legalName: text("legal_name"),
    taxId: text("tax_id"),
    // Optional human contact at the business — counterpart to clients.contactName.
    // Surfaced in the email footer / PDF letterhead when present.
    contactName: text("contact_name"),
    // Onchain payment addresses, one per supported chain family. All three
    // chains have native (Circle-issued) USDC. Format is enforced by per-
    // column CHECK constraints in migration 0028:
    //   evm:     0x + 40 hex, or *.eth ENS name
    //   starknet: 0x + 1..64 hex, or *.stark name
    //   aptos:   0x + 1..64 hex, or *.apt name
    // The Pay-with-USDC button reads evmWalletAddress specifically and only
    // fires on raw 0x; the other two render on the invoice as additional
    // payment-info rows (no client-side pay flow yet).
    evmWalletAddress: text("evm_wallet_address"),
    starknetWalletAddress: text("starknet_wallet_address"),
    aptosWalletAddress: text("aptos_wallet_address"),
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    country: char("country", { length: 2 }),
    invoiceNumberPrefix: text("invoice_number_prefix")
      .notNull()
      .default("INV-"),
    invoiceNumberNext: integer("invoice_number_next").notNull().default(1),
    logoUrl: text("logo_url"),
    brandColor: text("brand_color"),
    emailReplyTo: text("email_reply_to"),
    defaultPaymentTermsDays: integer("default_payment_terms_days").default(30),
    defaultNotes: text("default_notes"),
    // Bank payout details now live in business_bank_accounts (one row per
    // account, with an is_default flag). Use add_bank_account / set_default_bank_account
    // MCP tools to manage them.
    // Preferred EVM chain id for receiving USDC wallet payments. Acts as the
    // pre-selected chain in the payer's chain picker and the fallback when no
    // accepted_chain_ids set exists. NULL = use platform default
    // (NEXT_PUBLIC_DEFAULT_CHAIN_ID, currently Base mainnet).
    paymentChainId: integer("payment_chain_id"),
    // The set of EVM chains this business accepts USDC on. The payer picks one
    // from this list at pay time; all chains pay to the same evmWalletAddress
    // (Base and Arbitrum are both EVM). NULL = fall back to [paymentChainId ??
    // platform default]. Supported values are enumerated in lib/web3/chain.ts;
    // resolution lives in resolveAcceptedChainIds(). Read LIVE (not snapshot),
    // so changing it affects all outstanding invoices.
    acceptedChainIds: integer("accepted_chain_ids").array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("businesses_owner_idx").on(t.ownerUserId)],
);

// API tokens. issued from web dashboard, presented as Authorization: Bearer <raw>.
// User-scoped: `resolveBearer` returns the `userId` and the per-call business
// is resolved from the tool's `business_id` arg or the user's default business.

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    /** AES-256-GCM ciphertext as base64(nonce || ct || authTag), decrypted
     *  with the TOKEN_ENC_KEY env var (NOT in the DB). Only kept until the
     *  dashboard reveals the key once (then set to NULL); rotated keys are
     *  never stored this way. Authentication only uses tokenHash. */
    tokenEncrypted: text("token_encrypted"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Keys stop authenticating after this. NULL = no expiry (keys minted
     *  before expiry existed). */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("api_tokens_hash_idx").on(t.tokenHash)],
);

// Bank payout accounts. A business can have multiple — e.g. a USD account
// for international wires, an INR account for domestic, a EUR IBAN for
// Europe-based clients. The is_default flag (enforced unique-per-business
// via a partial index) controls which one new invoices auto-select.
//
// Soft-delete via deleted_at so existing invoices that snapshot one of
// these accounts still have a recoverable lineage.

export const businessBankAccounts = pgTable(
  "business_bank_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    /** Short human label the merchant uses to disambiguate accounts in MCP
     *  prompts and on the rendered invoice. e.g. "USD primary", "INR HDFC". */
    label: text("label").notNull(),
    accountHolder: text("account_holder"),
    /** Street address of the account holder (the beneficiary). US/EU sending
     *  banks require this on wire forms (OFAC screening) — distinct from
     *  branch_address, which is the receiving bank's address. */
    beneficiaryAddress: text("beneficiary_address"),
    bankName: text("bank_name"),
    accountNumber: text("account_number"),
    ifsc: text("ifsc"),
    /** India UPI virtual payment address (VPA), e.g. "name@okhdfcbank".
     *  Lets INR accounts surface an instant-payment rail alongside IFSC. */
    upiId: text("upi_id"),
    swift: text("swift"),
    iban: text("iban"),
    /** US ACH routing number (9 digits). Used for domestic US transfers
     *  initiated from another US bank account. */
    achRouting: text("ach_routing"),
    /** US Fedwire routing number (9 digits). Used for domestic US wire
     *  transfers — often different from the ACH routing number even for
     *  the same account at the same bank. */
    fedwireRouting: text("fedwire_routing"),
    branchAddress: text("branch_address"),
    /** Optional ISO 4217 hint — informational only, not enforced against
     *  invoice currency. Helps the merchant remember which account is for
     *  which rail. */
    currency: char("currency", { length: 3 }),
    isDefault: boolean("is_default").notNull().default(false),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("business_bank_accounts_business_idx").on(t.businessId),
    // At most one default per business. Partial index excludes both the
    // !default rows and the soft-deleted rows, so a deleted default doesn't
    // block setting a new one.
    uniqueIndex("business_bank_accounts_one_default_idx")
      .on(t.businessId)
      .where(sql`${t.isDefault} = true AND ${t.deletedAt} IS NULL`),
  ],
);

// Clients. Owned by the user (account-level, shared across all the user's
// businesses). Reads scope by ownerUserId.

export const clients = pgTable(
  "clients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Optional human contact at the client. If set, used as the email
    // greeting ("Hi Aditya,") instead of the entity name.
    contactName: text("contact_name"),
    // Normalized for fuzzy search. immutable_unaccent is defined by lib/db/migrate.ts
    // because the stock unaccent() is STABLE and can't be used in a generated column.
    nameNormalized: text("name_normalized").generatedAlwaysAs(
      sql`lower(immutable_unaccent(name))`,
    ),
    email: text("email"),
    phone: text("phone"),
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    country: char("country", { length: 2 }),
    taxId: text("tax_id"),
    notes: text("notes"),
    defaultCurrency: char("default_currency", { length: 3 }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("clients_owner_idx").on(t.ownerUserId),
    uniqueIndex("clients_owner_email_idx")
      .on(t.ownerUserId, sql`lower(${t.email})`)
      .where(sql`${t.email} is not null`),
  ],
);

// Products / services catalog. Owned by the user (account-level), reusable
// across every business they own.

export const products = pgTable(
  "products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").generatedAlwaysAs(
      sql`lower(immutable_unaccent(name))`,
    ),
    description: text("description"),
    unitPrice: numeric("unit_price", { precision: 14, scale: 2 }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    defaultTaxRate: numeric("default_tax_rate", { precision: 6, scale: 4 }),
    sku: text("sku"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("products_owner_idx").on(t.ownerUserId),
    uniqueIndex("products_owner_sku_idx")
      .on(t.ownerUserId, t.sku)
      .where(sql`${t.sku} is not null`),
  ],
);

// Recurring invoice templates. Owned by the user; businessId is the
// "render under this business" pointer for generated invoices, mutable.

export const recurringInvoiceTemplates = pgTable(
  "recurring_invoice_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "restrict" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    name: text("name"),
    lineItems: jsonb("line_items").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    notes: text("notes"),
    terms: text("terms"),
    paymentTermsDays: integer("payment_terms_days"),
    interval: recurringInterval("interval").notNull(),
    anchorDay: integer("anchor_day"),
    nextRunAt: date("next_run_at").notNull(),
    lastRunAt: date("last_run_at"),
    active: boolean("active").notNull().default(true),
    autoSend: boolean("auto_send").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("recurring_owner_idx").on(t.ownerUserId),
    index("recurring_business_idx").on(t.businessId),
    index("recurring_due_idx").on(t.nextRunAt, t.active),
  ],
);

// Invoices. Owned by the user; businessId is the "render under this
// business" pointer (which letterhead, address, logo, numbering scheme).
// Mutable on drafts, frozen on sent/paid via snapshots below.

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    invoiceNumber: text("invoice_number").notNull(),
    status: invoiceStatus("status").notNull().default("draft"),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date"),
    currency: char("currency", { length: 3 }).notNull(),
    subtotal: numeric("subtotal", { precision: 14, scale: 2 })
      .notNull()
      .default("0"),
    taxTotal: numeric("tax_total", { precision: 14, scale: 2 })
      .notNull()
      .default("0"),
    total: numeric("total", { precision: 14, scale: 2 })
      .notNull()
      .default("0"),
    amountPaid: numeric("amount_paid", { precision: 14, scale: 2 })
      .notNull()
      .default("0"),
    notes: text("notes"),
    terms: text("terms"),
    shareSlug: text("share_slug").notNull().unique(),
    shareEnabled: boolean("share_enabled").notNull().default(true),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // Last recipient email the invoice was delivered to (the `to[0]` from
    // sendInvoiceByEmail; ignores cc/bcc). Used to notify the recipient when
    // the invoice is voided. Distinct from clientEmailSnapshot, which is
    // frozen at finalize — sent_to_email tracks send-time overrides.
    sentToEmail: text("sent_to_email"),
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    clientRequestId: text("client_request_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    recurringTemplateId: uuid("recurring_template_id").references(
      () => recurringInvoiceTemplates.id,
      { onDelete: "set null" },
    ),
    // Snapshots. captured at finalize so later edits to client/business don't mutate sent invoices
    clientNameSnapshot: text("client_name_snapshot"),
    clientContactNameSnapshot: text("client_contact_name_snapshot"),
    clientEmailSnapshot: text("client_email_snapshot"),
    clientAddressSnapshot: jsonb("client_address_snapshot"),
    businessNameSnapshot: text("business_name_snapshot"),
    businessLegalNameSnapshot: text("business_legal_name_snapshot"),
    businessTaxIdSnapshot: text("business_tax_id_snapshot"),
    businessContactNameSnapshot: text("business_contact_name_snapshot"),
    businessEvmWalletAddressSnapshot: text("business_evm_wallet_address_snapshot"),
    businessStarknetWalletAddressSnapshot: text("business_starknet_wallet_address_snapshot"),
    businessAptosWalletAddressSnapshot: text("business_aptos_wallet_address_snapshot"),
    businessAddressSnapshot: jsonb("business_address_snapshot"),
    businessLogoUrlSnapshot: text("business_logo_url_snapshot"),
    /** Frozen at finalize: an array of {id?, label, account_holder,
     *  beneficiary_address, bank_name, account_number, ifsc, upi_id, swift,
     *  iban, ach_routing, fedwire_routing, branch_address, currency} objects
     *  representing the bank accounts to surface on this specific invoice.
     *  Renderers prefer this over live business_bank_accounts when present. */
    businessBankAccountsSnapshot: jsonb("business_bank_accounts_snapshot"),
    // Per-invoice atomic overrides for displayed business / client fields.
    // Partial JSON; key presence = override (including null = explicit hide),
    // missing key = fall through to snapshot / live value. See
    // lib/invoices/displayResolver.ts for shape + resolution order.
    displayOverrides: jsonb("display_overrides"),
    // Per-invoice payment method gate. NULL = show everything configured
    // (current behavior). Non-null = only show methods listed here. Values:
    // 'bank', 'crypto_wallet'.
    acceptedPaymentMethods: text("accepted_payment_methods").array(),
    /** Per-invoice picker for which bank accounts to surface. NULL = use
     *  the merchant's default account (or all accounts if no default).
     *  [] = explicitly hide the bank panel even if accepted_payment_methods
     *  permits it. Otherwise: render exactly these accounts in order. */
    acceptedBankAccountIds: uuid("accepted_bank_account_ids").array(),
    /** Per-invoice override for which EVM chains the payer may pay on. NULL =
     *  use the business's accepted_chain_ids (or its payment_chain_id
     *  fallback). Non-null = exactly these chains for this invoice. Read live,
     *  not snapshotted — mirrors how payment_chain_id behaves. Resolution in
     *  resolveAcceptedChainIds(). */
    acceptedChainIds: integer("accepted_chain_ids").array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("invoices_owner_idx").on(t.ownerUserId),
    // Partial: a soft-deleted invoice must not reserve its number. Hard
    // delete is the norm now, but legacy soft-deleted rows (and any future
    // ones) should free their number for reuse.
    uniqueIndex("invoices_business_number_idx")
      .on(t.businessId, t.invoiceNumber)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("invoices_idempotency_idx")
      .on(t.ownerUserId, t.clientRequestId)
      .where(sql`${t.clientRequestId} is not null`),
    index("invoices_owner_status_date_idx").on(
      t.ownerUserId,
      t.status,
      t.issueDate,
    ),
    index("invoices_owner_client_date_idx").on(
      t.ownerUserId,
      t.clientId,
      t.issueDate,
    ),
  ],
);

export const invoiceLineItems = pgTable(
  "invoice_line_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    productId: uuid("product_id").references(() => products.id, {
      onDelete: "set null",
    }),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 14, scale: 4 }).notNull(),
    unitPrice: numeric("unit_price", { precision: 14, scale: 2 }).notNull(),
    taxRate: numeric("tax_rate", { precision: 6, scale: 4 })
      .notNull()
      .default("0"),
    // Per-item context: conversion math, reference IDs, dates, source invoice
    // numbers. Whole-invoice context lives on invoices.notes instead.
    note: text("note"),
    lineSubtotal: numeric("line_subtotal", {
      precision: 14,
      scale: 2,
    }).notNull(),
    lineTax: numeric("line_tax", { precision: 14, scale: 2 }).notNull(),
    lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
    // Supporting docs: receipts, photo proofs, spec links etc. Rendered as
    // clickable links on the public invoice page and in the PDF.
    attachments: jsonb("attachments")
      .$type<Array<{ label: string; url: string }>>()
      .notNull()
      .default([]),
  },
  (t) => [index("line_items_invoice_idx").on(t.invoiceId)],
);

// Append-only audit trail for invoice lifecycle events

export const invoiceEvents = pgTable(
  "invoice_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    actor: text("actor"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("invoice_events_invoice_idx").on(t.invoiceId)],
);

// Payment intents. The share page creates one when the payer clicks Pay,
// before the wallet signs anything. It fixes the exact transfer we will
// accept for this invoice: chain, token contract, recipient wallet, payer
// wallet and an exact amount in token base units. The amount is the
// outstanding balance plus a random sub-cent "reference" (1..9999 units of
// a 6-decimal stablecoin, i.e. under $0.01) so an unrelated transfer to the
// merchant's public wallet can't match it by accident or by design.
// confirm-payment then only accepts a Transfer log that matches the intent
// exactly and was mined inside the intent's time window. See
// lib/payments/onchain.ts.

export const paymentIntents = pgTable(
  "payment_intents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    /** Lowercased 0x address of the stablecoin contract. */
    tokenAddress: text("token_address").notNull(),
    /** Lowercased 0x address the transfer must go to (merchant wallet). */
    recipientAddress: text("recipient_address").notNull(),
    /** Lowercased 0x address the transfer must come from (connected wallet). */
    payerAddress: text("payer_address").notNull(),
    /** Exact token base units the transfer must carry. */
    amountUnits: bigint("amount_units", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The transfer must be mined before this time. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedTxHash: text("consumed_tx_hash"),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    index("payment_intents_invoice_idx").on(t.invoiceId, t.createdAt),
    uniqueIndex("payment_intents_consumed_tx_idx")
      .on(t.chainId, t.consumedTxHash)
      .where(sql`${t.consumedTxHash} is not null`),
  ],
);

// Onchain payments against an invoice. One row per confirmed payment; an
// invoice can have multiple if partial payments come in. Records direct
// ERC-20 transfers from a payer's wallet to the merchant's wallet address.
//
// tx_hash is always stored lowercased (CHECK below) so the unique index on
// (chain_id, tx_hash) can't be sidestepped by resubmitting the same hash in
// a different letter case: one transaction pays at most one invoice.

export const invoicePayments = pgTable(
  "invoice_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    txHash: text("tx_hash").notNull(),
    // "private_unshield" | "direct_transfer" | "manual"
    paymentMethod: text("payment_method").notNull(),
    payerAddress: text("payer_address"),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The payment intent this transfer satisfied. Null for rows recorded
     *  before intents existed. */
    intentId: uuid("intent_id").references(() => paymentIntents.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    uniqueIndex("invoice_payments_tx_idx").on(t.chainId, t.txHash),
    index("invoice_payments_invoice_idx").on(t.invoiceId),
    check("invoice_payments_tx_hash_lower", sql`${t.txHash} = lower(${t.txHash})`),
  ],
);

// Idempotency cache for one-shot operations (send_invoice, etc.)

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    clientRequestId: text("client_request_id").notNull(),
    responseJson: jsonb("response_json"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("idempotency_lookup_idx").on(
      t.businessId,
      t.toolName,
      t.clientRequestId,
    ),
    index("idempotency_expiry_idx").on(t.expiresAt),
  ],
);

// Fixed-window rate-limit counters (lib/rateLimit.ts). key is
// "<rule>:<subject>" (account id, invoice slug or IP bucket); one row per
// key per window. Old windows are swept periodically.

export const rateLimitHits = pgTable(
  "rate_limit_hits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limit_hits_window_idx").on(t.windowStart),
  ],
);

// Type exports. consumers should import inferred types from here

export type User = typeof users.$inferSelect;
export type PaymentIntent = typeof paymentIntents.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Business = typeof businesses.$inferSelect;
export type NewBusiness = typeof businesses.$inferInsert;
export type ApiToken = typeof apiTokens.$inferSelect;
export type NewApiToken = typeof apiTokens.$inferInsert;
export type BusinessBankAccount = typeof businessBankAccounts.$inferSelect;
export type NewBusinessBankAccount = typeof businessBankAccounts.$inferInsert;
export type Client = typeof clients.$inferSelect;
export type NewClient = typeof clients.$inferInsert;
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
export type Invoice = typeof invoices.$inferSelect;
export type NewInvoice = typeof invoices.$inferInsert;
export type InvoiceLineItem = typeof invoiceLineItems.$inferSelect;
export type NewInvoiceLineItem = typeof invoiceLineItems.$inferInsert;
export type RecurringInvoiceTemplate =
  typeof recurringInvoiceTemplates.$inferSelect;
export type NewRecurringInvoiceTemplate =
  typeof recurringInvoiceTemplates.$inferInsert;
export type InvoiceEvent = typeof invoiceEvents.$inferSelect;
export type NewInvoiceEvent = typeof invoiceEvents.$inferInsert;
export type InvoicePayment = typeof invoicePayments.$inferSelect;
export type NewInvoicePayment = typeof invoicePayments.$inferInsert;
