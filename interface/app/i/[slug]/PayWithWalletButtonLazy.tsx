"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import { RainbowButton } from "./RainbowButton";

// wagmi + viem + react-query are most of this page's JavaScript. Load them in
// a separate chunk after the invoice itself has rendered and hydrated; the
// placeholder is the button's idle state, so nothing shifts when it swaps in.
const PayWithWalletButton = dynamic(
  () => import("./PayWithWalletButton").then((m) => m.PayWithWalletButton),
  {
    ssr: false,
    loading: () => (
      <div className="flex flex-col items-end gap-1.5">
        <RainbowButton onClick={() => {}}>Connect wallet to pay</RainbowButton>
      </div>
    ),
  },
);

export function PayWithWalletButtonLazy(
  props: ComponentProps<typeof PayWithWalletButton>,
) {
  return <PayWithWalletButton {...props} />;
}
