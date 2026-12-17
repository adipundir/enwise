"use client";

import { useEffect } from "react";
import { track } from "@/lib/umami";

/** Fires one `invoice-view` event per mount. Props are the invoice status and
 *  whether the wallet Pay button is shown: never the slug, amount or names.
 *  The URL itself is redacted to /i/[slug] by the Umami before-send hook. */
export function TrackView({ status, payable }: { status: string; payable: boolean }) {
  useEffect(() => {
    // The tracker loads afterInteractive; give it a moment if it isn't there yet.
    if (window.umami) {
      track("invoice-view", { status, payable });
      return;
    }
    const t = setTimeout(() => track("invoice-view", { status, payable }), 1500);
    return () => clearTimeout(t);
  }, [status, payable]);
  return null;
}
