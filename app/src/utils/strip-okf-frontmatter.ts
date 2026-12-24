import { parseDocument } from "yaml";

/** Hide OKF concept and bundle metadata only in rendered file previews. */
export function stripOkfFrontmatter(source: string): string {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(source);
  if (!opening) return source;

  const rest = source.slice(opening[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) return source;

  // Horizontal rules can enclose ordinary Markdown. Skip YAML parsing when possible.
  const header = rest.slice(0, closing.index);
  if (!header.includes("type") && !header.includes("okf_version")) return source;

  // Only inspect the first value for each key. Checking every pair for duplicates
  // would make previewing large generated headers quadratic.
  const metadata = parseDocument(header, { prettyErrors: false, uniqueKeys: false });
  if (metadata.errors.length > 0) return source;

  const type = metadata.get("type");
  const version = metadata.get("okf_version");
  const isConcept = typeof type === "string" && type.trim().length > 0;
  const isBundle =
    typeof version === "number" || (typeof version === "string" && version.trim().length > 0);
  return isConcept || isBundle ? rest.slice(closing.index + closing[0].length) : source;
}
