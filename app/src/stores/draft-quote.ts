import { create } from "zustand";

// Deliver to the keyed composer after hydration. A hidden or newly mounted
// composer must not replace an existing draft or consume another tab's quote.
export const useDraftQuotes = create<Record<string, string>>(() => ({}));

export function queueQuote(key: string, text: string) {
  useDraftQuotes.setState((quotes) => ({
    [key]: [quotes[key], text].filter(Boolean).join("\n\n"),
  }));
}

export function takeQuote(key: string) {
  const quotes = useDraftQuotes.getState();
  const text = quotes[key];
  if (text) {
    const rest = { ...quotes };
    delete rest[key];
    useDraftQuotes.setState(rest, true);
  }
  return text;
}
