// The native adapter uses expo-sqlite. Tests run the same SQL against Node's SQLite.
interface Database {
  execSync(sql: string): void;
  runSync(sql: string, ...values: string[]): void;
  getFirstSync(sql: string, ...values: string[]): { value: string } | null | undefined;
}

export function createIdeaStorage(db: Database) {
  db.execSync(`PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS idea_cache_v1 (
      host TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (host, kind)
    )`);
  return {
    read<T>(host: string, kind: string): T | undefined {
      const row = db.getFirstSync("SELECT value FROM idea_cache_v1 WHERE host=? AND kind=?", host, kind);
      return row ? JSON.parse(row.value) : undefined;
    },
    // Commit a changed snapshot, its outstanding operations and any consumed
    // draft together. Keystrokes never rewrite server history.
    write(host: string, patch: object) {
      db.execSync("BEGIN IMMEDIATE");
      try {
        for (const [kind, value] of Object.entries(patch)) {
          db.runSync(
            "INSERT OR REPLACE INTO idea_cache_v1 VALUES (?,?,?)",
            host,
            kind,
            JSON.stringify(value),
          );
        }
        db.execSync("COMMIT");
      } catch (error) {
        db.execSync("ROLLBACK");
        throw error;
      }
    },
    remove(host: string) {
      db.runSync("DELETE FROM idea_cache_v1 WHERE host=?", host);
    },
  };
}

export type IdeaStorage = ReturnType<typeof createIdeaStorage>;
