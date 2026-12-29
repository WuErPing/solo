// The browser uses KaTeX and inert image URLs. Keep the native worker payload
// out of Metro's web graph.
export function PreviewRenderHost() {
  return null;
}
