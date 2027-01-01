import { openDatabaseSync } from "expo-sqlite";
import { IdeaLibrary } from "./idea-library";
import { createIdeaStorage, type IdeaStorage } from "./idea-storage";

const books = new Map<string, IdeaLibrary>();
let storage: IdeaStorage | undefined;

function database() {
  return (storage ??= createIdeaStorage(openDatabaseSync("solo-ideas.db")));
}

export function getIdeaLibrary(host: string, lightweight = false): IdeaLibrary | null {
  if (!host) return null;
  try {
    let book = books.get(host);
    if (!book) {
      book = new IdeaLibrary(host, database());
      books.set(host, book);
    }
    if (!lightweight || book.hasPending()) book.snapshot();
    return book;
  } catch {
    // Do not replace unreadable pending operations with a new empty snapshot.
    return null;
  }
}

export function removeIdeaLibrary(host: string) {
  const book = books.get(host);
  books.delete(host);
  if (book) book.remove();
  else database().remove(host);
}
