import { useState } from "react";

type CopyValueProps = {
  value: string;
  className?: string;
  label?: string;
};

/** Subtle inline copy button — no surrounding box chrome. */
export function CopyValue({ value, className, label = "Copy" }: CopyValueProps) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  return (
    <button
      type="button"
      className={["inline-copy", copied ? "is-copied" : "", className].filter(Boolean).join(" ")}
      onClick={() => void copy()}
      title={copied ? "Copied" : "Copy full value"}
      aria-label={copied ? "Copied" : "Copy full value"}
    >
      {copied ? (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" />
          <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
        </svg>
      )}
      <span className="inline-copy-text">{copied ? "Copied" : label}</span>
    </button>
  );
}
