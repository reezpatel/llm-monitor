import type { Kysely } from "kysely";
import type { Database } from "./types.js";

export const migrate = async (db: Kysely<Database>) => {
  await db.schema
    .createTable("store")
    .ifNotExists()
    .addColumn("key", "text", (col) => col.primaryKey())
    .addColumn("value", "text", (col) => col.notNull())
    .addColumn("created_at", "text", (col) => col.notNull())
    .addColumn("expires_at", "text", (col) => col.notNull())
    .execute();

  await db.schema
    .createTable("consumption")
    .ifNotExists()
    .addColumn("provider", "text", (col) => col.notNull())
    .addColumn("model", "text", (col) => col.notNull())
    .addColumn("input_tokens", "integer", (col) => col.notNull())
    .addColumn("output_tokens", "integer", (col) => col.notNull())
    .addColumn("reasoning_tokens", "integer", (col) => col.notNull())
    .addColumn("cache_read_tokens", "integer", (col) => col.notNull())
    .addColumn("cache_write_tokens", "integer", (col) => col.notNull())
    .addColumn("time", "integer", (col) => col.notNull())
    .addColumn("cost", "real", (col) => col.notNull())
    .addColumn("estimated_cost", "real", (col) => col.notNull())
    .addPrimaryKeyConstraint("consumption_pk", ["provider", "model", "time"])
    .execute();

  await db.schema
    .createTable("pricing")
    .ifNotExists()
    .addColumn("provider", "text", (col) => col.notNull())
    .addColumn("model", "text", (col) => col.notNull())
    .addColumn("input_token_count", "integer", (col) => col.notNull())
    .addColumn("input_token_price", "real", (col) => col.notNull())
    .addColumn("output_token_count", "integer", (col) => col.notNull())
    .addColumn("output_token_price", "real", (col) => col.notNull())
    .addColumn("cache_reed_token_count", "integer", (col) => col.notNull())
    .addColumn("cache_read_token_price", "real", (col) => col.notNull())
    .addColumn("cache_write_token_count", "integer", (col) => col.notNull())
    .addColumn("cache_write_token_price", "real", (col) => col.notNull())
    .addPrimaryKeyConstraint("pricing_pk", ["provider", "model"])
    .execute();

  await db.schema
    .createTable("quotaTable")
    .ifNotExists()
    .addColumn("provider", "text", (col) => col.notNull())
    .addColumn("quota_type", "text", (col) => col.notNull())
    .addColumn("group", "text", (col) => col.notNull())
    .addColumn("quota_total", "real", (col) => col.notNull())
    .addColumn("quota_used", "real", (col) => col.notNull())
    .addColumn("unit", "text", (col) => col.notNull())
    .addColumn("captured_at", "text", (col) => col.notNull())
    .addColumn("reset_at", "text", (col) => col.notNull())
    .addPrimaryKeyConstraint("quota_pk", ["provider", "quota_type", "group"])
    .execute();
};
