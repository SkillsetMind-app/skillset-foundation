import type { ReactNode } from "react";

// A number next to a currency symbol ("$19", "US$0.30", "R$ 1.234,56", "2,5 mil US$") or, as
// Intl writes currencies without a symbol, to a code after a no-break space ("CHF 10.00").
const NUMBER = String.raw`\d(?:[\d.,]*\d)?`;
const AMOUNT = new RegExp(
  String.raw`([-−+]?(?:[A-Z]{0,3}\p{Sc}\s?|\b[A-Z]{3}[\u00a0\u202f])${NUMBER}(?:[KMB]\b)?`
    + String.raw`|[-−+]?${NUMBER}(?:\s(?:mil|[KMB]))?(?:\s?[A-Z]{0,3}\p{Sc}(?!\s?\d)|[\u00a0\u202f][A-Z]{3}\b))`,
  "u",
);

/**
 * The spaces at the ends as text nodes of their own. The translator trims the text it replaces, so
 * "then $9/month" came out as "depois$9/mês"; a node with nothing but a space is left alone.
 */
const withLooseSpaces = (words: string) => words.split(/^(\s+)|(\s+)$/).filter(Boolean);

/**
 * Text with money in it. Browser translators swap the currency symbol (₹547.00 was shown as
 * R$ 547,00), so every amount is marked as not translatable and the words around it still
 * translate.
 *
 * Always one element, keyed by its text: the translator takes React's text nodes out of the page,
 * so words that changed in place ("$19 / month" to "$190 / year", "Enroll" to "Enroll — $149")
 * would keep the old translation next to the new price. A new key replaces the whole element.
 */
export function Amounts({ children }: { children: ReactNode }) {
  if (typeof children !== "string" || !children) return children;
  // One capture group: the amounts are the odd pieces.
  const pieces = children.split(AMOUNT);
  // Nothing to translate around them ("$19.00", "R$100.00 · $20.00", "10% + $0.30").
  if (pieces.length > 1 && pieces.every((piece, index) => index % 2 === 1 || !/\p{L}/u.test(piece))) {
    return <span key={children} translate="no">{children}</span>;
  }
  return (
    <span key={children}>
      {pieces.map((piece, index) => (index % 2 ? <span key={index} translate="no">{piece}</span> : withLooseSpaces(piece)))}
    </span>
  );
}
