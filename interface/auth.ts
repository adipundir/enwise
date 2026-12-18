import { DrizzleAdapter } from "@auth/drizzle-adapter";
import NextAuth from "next-auth";
import GitHub from "next-auth/providers/github";
import Google from "next-auth/providers/google";
import { db } from "@/lib/db";
import {
  accounts,
  sessions,
  users,
  verificationTokens,
} from "@/lib/db/schema";
import { createToken } from "@/lib/tokens";
import { trackServer } from "@/lib/umami-server";

export const { handlers, signIn, signOut, auth } = NextAuth({
  adapter: DrizzleAdapter(db, {
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
  }),
  providers: [Google, GitHub],
  session: { strategy: "database" },
  pages: { signIn: "/signin" },
  callbacks: {
    session({ session, user }) {
      // Expose the user's default business to client-side session consumers.
      session.user.id = user.id;
      // @ts-expect-error user is the full DB row; the extra column rides along
      session.user.defaultBusinessId = user.defaultBusinessId ?? null;
      return session;
    },
  },
  events: {
    signIn({ account, isNewUser }) {
      // Provider name only; never the user's email or id.
      trackServer(
        isNewUser ? "signup" : "signin-complete",
        { provider: account?.provider ?? "unknown" },
        "/api/auth/callback",
      );
    },
    async createUser({ user }) {
      if (!user.id) return;
      // Mint the user's API key at signup. It's kept encrypted only until
      // the user reveals it once on the dashboard (see revealTokenOnce);
      // after that only its hash remains.
      //
      // We deliberately do NOT auto-create a business here — the MCP
      // layer handles the "no businesses" case with a structured
      // `no_businesses` error that points Claude at `create_business`,
      // and auto-seeding a placeholder like "Aditya's Business" tends to
      // leak onto a real invoice when the user forgets to rename it.
      await createToken({ createdByUserId: user.id, name: "Default", retrievable: true });
    },
  },
});
