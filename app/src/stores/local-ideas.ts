import type { IdeaLibrary } from "./idea-library";

// Web keeps its existing live RPCs. Metro resolves local-ideas.native on devices.
export function getIdeaLibrary(_host: string): IdeaLibrary | null {
  return null;
}
export function removeIdeaLibrary(_host: string) {}
