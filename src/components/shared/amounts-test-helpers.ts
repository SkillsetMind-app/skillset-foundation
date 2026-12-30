// Matchers for getByText and friends on screens that show money through <Amounts>, which puts
// each amount of a sentence in an element of its own.

/** The innermost element whose whole text matches: a sentence with an amount in the middle. */
export function wholeText(expected: string | RegExp) {
  const matches = (element: Element | null) => {
    const text = element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    return typeof expected === "string" ? text === expected : expected.test(text);
  };
  return (_text: string, element: Element | null) =>
    matches(element) && !Array.from(element?.children ?? []).some(matches);
}

/** An amount shown by itself, such as the price of a card, not the one inside "Enroll — $149.00". */
export function amountAlone(expected: string) {
  return (text: string, element: Element | null) =>
    text === expected
    && !Array.from(element?.parentElement?.childNodes ?? [])
      .some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
}
