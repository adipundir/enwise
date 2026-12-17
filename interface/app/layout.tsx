import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import Script from "next/script";
import {
  UMAMI_BEFORE_SEND,
  UMAMI_BEFORE_SEND_SCRIPT,
  UMAMI_DOMAINS,
  UMAMI_SRC,
  UMAMI_WEBSITE_ID,
} from "@/lib/umami";
import "./globals.css";

const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
  axes: ["opsz"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

const title = "enwise | invoicing from inside Claude";
const description =
  "An MCP server that runs your entire invoicing business through natural language in Claude. Clients, invoices, emails, PDFs, all by conversation.";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.PUBLIC_BASE_URL || "https://enwise.app"),
  title,
  description,
  openGraph: {
    title,
    description,
    url: "/",
    siteName: "enwise",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable} h-full antialiased dark`}
    >
      <head>
        {/* Umami's data-before-send hook. Must exist before the tracker runs:
            it strips query strings and replaces invoice slugs / ids in every
            URL (see lib/umami.ts). */}
        <script
          id="umami-before-send"
          dangerouslySetInnerHTML={{ __html: UMAMI_BEFORE_SEND_SCRIPT }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-[#0a0a0a] text-zinc-100 font-sans">
        {children}
        <Script
          src={UMAMI_SRC}
          data-website-id={UMAMI_WEBSITE_ID}
          data-domains={UMAMI_DOMAINS}
          data-before-send={UMAMI_BEFORE_SEND}
          data-exclude-search="true"
          data-exclude-hash="true"
          strategy="afterInteractive"
        />
      </body>
    </html>
  );
}
