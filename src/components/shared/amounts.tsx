import type { ReactNode } from "react";

// A number next to a currency symbol ("$19", "US$0.30", "R$ 1.234,56", "2,5 mil US$") or, as
// Intl writes currencies without a symbol, to a code after a no-break space ("CHF 10.00").
const NUMBER = String.raw`\d(?:[\d.,]*\d)?`;
const AMOUNT = new RegExp(
  String.raw`([-−+]?(?:[A-Z]{0,3}\p{Sc}\s?|\b[A-Z]{3}[\u00a0\u202f])${NUMBER}(?:[KMB]\b)?`
    + String.raw`|[-−+]?${NUMBER}(?:\s(?:mil|[KMB]))?(?:\s?[A-Z]{0,3}\p{Sc}|[\u00a0\u202f][A-Z]{3}\b))`,
  "u",
);

/**
 * Text with money in it. Browser translators swap the currency symbol (₹547.00 was shown as
 * R$ 547,00), so every amount is marked as not translatable and the words around it still
 * translate. Text without an amount ("Free", "Unavailable") comes out exactly as it came in.
 */
export function Amounts({ children }: { children: ReactNode }) {
  if (typeof children !== "string") return children;
  // One capture group: the amounts are the odd pieces.
  const pieces = children.split(AMOUNT);
  if (pieces.length === 1) return children;
  // Nothing to translate around them ("$19.00", "R$100.00 · $20.00", "10% + $0.30").
  if (pieces.every((piece, index) => index % 2 === 1 || !/\p{L}/u.test(piece))) {
    return <span translate="no">{children}</span>;
  }
  // One element for the whole sentence: in a flex parent each piece would become a column.
  return (
    <span>
      {pieces.map((piece, index) => (index % 2 ? <span key={index} translate="no">{piece}</span> : piece))}
    </span>
  );
}
