import { isAbsolutePath } from "./path";

function toWorkspaceRelative(path: string, workspaceRoot: string): string | null {
  const normalized = path.trim().replace(/\\/g, "/");
  if (!normalized) {
    return null;
  }
  if (!isAbsolutePath(normalized)) {
    return normalized.replace(/^\/+/, "");
  }
  const root = workspaceRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root) {
    return null;
  }
  if (normalized === root) {
    return "";
  }
  return normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : null;
}

function joinWorkspacePath(directory: string, relative: string): string | null {
  const segments: string[] = [];
  for (const segment of `${directory}/${relative}`.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length === 0) {
        return null;
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join("/") : null;
}

function cleanReference(src: string): string | null {
  const trimmed = src?.trim();
  if (!trimmed) {
    return null;
  }
  // Any URI scheme (http, https, data, file, windows drive) is not a
  // workspace-relative reference.
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }
  const withoutSuffix = trimmed.split("#")[0]?.split("?")[0] ?? "";
  let decoded = withoutSuffix;
  try {
    decoded = decodeURIComponent(withoutSuffix);
  } catch {
    // Malformed percent-encoding: fall back to the raw reference.
  }
  const normalized = decoded.trim().replace(/\\/g, "/");
  return normalized || null;
}

/**
 * Resolve a Markdown link or image against the document's own directory,
 * returning a workspace-relative path for `exploreFileSystem`, or `null` when
 * the reference is a URL or escapes the workspace root.
 */
export function resolveMarkdownFilePath(
  filePath: string,
  src: string,
  workspaceRoot: string,
): string | null {
  const reference = cleanReference(src);
  if (!reference) {
    return null;
  }
  if (isAbsolutePath(reference)) {
    const relative = toWorkspaceRelative(reference, workspaceRoot);
    return relative ? joinWorkspacePath("", relative) : null;
  }
  const documentPath = toWorkspaceRelative(filePath, workspaceRoot);
  if (documentPath == null) {
    return null;
  }
  const lastSlash = documentPath.lastIndexOf("/");
  const directory = lastSlash >= 0 ? documentPath.slice(0, lastSlash) : "";
  return joinWorkspacePath(directory, reference);
}
