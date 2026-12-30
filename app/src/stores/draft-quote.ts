import type { AttachmentMetadata } from "@/attachments/types";
import { create } from "zustand";

// Deliver to the keyed composer after hydration. A hidden or newly mounted
// composer must not replace an existing draft or consume another tab's quote.
export type PreviewDraft = (filePath: string, quote?: string, image?: AttachmentMetadata) => void;

interface Quote {
  text: string;
  images: AttachmentMetadata[];
}

export const useDraftQuotes = create<Record<string, Quote>>(() => ({}));

export function queueQuote(key: string, text: string, image?: AttachmentMetadata) {
  useDraftQuotes.setState((quotes) => ({
    [key]: {
      text: [quotes[key]?.text, text].filter(Boolean).join("\n\n"),
      images: [...(quotes[key]?.images ?? []), ...(image ? [image] : [])],
    },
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
