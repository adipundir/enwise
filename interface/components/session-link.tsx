"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

// The marketing pages are prerendered, so they can't read the session on the
// server. Render the signed-out link in the static HTML and upgrade it after
// hydration. /signin already redirects signed-in users to the dashboard, so
// the static link is correct either way; this only fixes the label.

let sessionPromise: Promise<boolean> | null = null;

function fetchSignedIn(): Promise<boolean> {
  sessionPromise ??= fetch("/api/auth/session", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((s: { user?: unknown } | null) => Boolean(s?.user))
    .catch(() => false);
  return sessionPromise;
}

function useSignedIn(): boolean {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    let live = true;
    fetchSignedIn().then((v) => {
      if (live) setSignedIn(v);
    });
    return () => {
      live = false;
    };
  }, []);
  return signedIn;
}

export function SessionLink({
  className,
  signedOutLabel,
  signedInLabel,
  umamiEvent,
  umamiLocation,
  children,
}: {
  className?: string;
  signedOutLabel: string;
  /** Defaults to `signedOutLabel` when the label shouldn't change. */
  signedInLabel?: string;
  /** Umami event name, sent with `location` and `signed_in` props. */
  umamiEvent?: string;
  umamiLocation?: string;
  children?: React.ReactNode;
}) {
  const signedIn = useSignedIn();
  return (
    <Link
      href={signedIn ? "/dashboard" : "/signin"}
      className={className}
      data-umami-event={umamiEvent}
      data-umami-event-location={umamiEvent ? umamiLocation : undefined}
      data-umami-event-signed_in={umamiEvent ? String(signedIn) : undefined}
    >
      {signedIn ? (signedInLabel ?? signedOutLabel) : signedOutLabel}
      {children}
    </Link>
  );
}
