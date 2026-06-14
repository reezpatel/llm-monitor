import SQLite from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import type { Database } from "./types.js";

export const createDb = (path: string) => {
  console.log(`Using the database at ${path}`);

  const dialect = new SqliteDialect({
    database: new SQLite(path),
  });

  return new Kysely<Database>({
    dialect,
  });
};
