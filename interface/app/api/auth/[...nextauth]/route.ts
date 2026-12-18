import type { NextRequest } from "next/server";
import { handlers } from "@/auth";
import { RULES, ipSubject, rateLimit, tooManyRequests } from "@/lib/rateLimit";

// Sign-in and sign-up both go through an OAuth start (POST /signin/<id>)
// and a callback (GET /callback/<id>, where new accounts are created).
// Limit those per client IP; session/csrf/provider reads are not counted.
const LIMITED = /^\/api\/auth\/(signin|callback)\//;

async function limited(req: NextRequest): Promise<Response | null> {
  if (!LIMITED.test(req.nextUrl.pathname)) return null;
  const r = await rateLimit([{ rule: RULES.authIp, subject: ipSubject(req.headers) }]);
  return r.ok ? null : tooManyRequests(r);
}

export async function GET(req: NextRequest): Promise<Response> {
  return (await limited(req)) ?? handlers.GET(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return (await limited(req)) ?? handlers.POST(req);
}
