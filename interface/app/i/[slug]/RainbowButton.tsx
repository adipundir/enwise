// Shared by the wallet pay button and its lazy-load placeholder, so the
// placeholder can match it without importing the wallet bundle.
export function RainbowButton({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={
        "inline-block rounded-lg bg-[linear-gradient(120deg,#f43f5e,#f59e0b,#84cc16,#06b6d4,#8b5cf6,#f43f5e)] bg-[length:300%_100%] p-[2px] transition-[background-position] duration-700 ease-out [background-position:0%_0%] hover:[background-position:100%_0%]" +
        (disabled ? " opacity-60" : "")
      }
    >
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className="rounded-[6px] bg-zinc-900 px-4 py-1.5 text-sm font-medium text-zinc-50 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed"
      >
        {children}
      </button>
    </span>
  );
}
