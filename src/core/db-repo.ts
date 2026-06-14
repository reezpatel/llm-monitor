import { sql, type Kysely } from "kysely";
import type {
  ConsumptionTable,
  Database,
  PricingTable,
  QuotaTable,
  StoreTable,
} from "./db/types.js";
import type { ConsumptionAggregate, MonitorOptions } from "./type.js";

export const createRepo = (db: Kysely<Database>, opt: MonitorOptions) => {
  const getTime = (d: Date) => {
    return Number(
      [
        d.getFullYear(),
        d.getMonth(),
        d.getDate(),
        opt.consumption?.bucket === "hourly" ? d.getHours() : 0,
      ]
        .map((t) => t.toString().padStart(2, "0"))
        .join(""),
    );
  };

  return {
    consumption: {
      upsert: (
        res: Omit<ConsumptionTable, "estimated_cost" | "time"> & {
          recorded_at: Date;
        },
      ) => {
        const estimatedCost = res.cost;

        const time = getTime(new Date(res.recorded_at));

        return db
          .insertInto("consumption")
          .values({
            ...res,
            estimated_cost: estimatedCost,
            time,
          })
          .onConflict((oc) =>
            oc.columns(["provider", "model", "time"]).doUpdateSet((eb) => ({
              input_tokens: sql`${eb.ref(`input_tokens`)} + ${res.input_tokens}`,
              output_tokens: sql`${eb.ref(`output_tokens`)} + ${res.output_tokens}`,
              reasoning_tokens: sql`${eb.ref(`reasoning_tokens`)} + ${res.reasoning_tokens}`,
              cache_read_tokens: sql`${eb.ref(`cache_read_tokens`)} + ${res.cache_read_tokens}`,
              cache_write_tokens: sql`${eb.ref(`cache_write_tokens`)} + ${res.cache_write_tokens}`,
              cost: sql`${eb.ref(`cost`)} + ${res.cost}`,
              estimated_cost: sql`${eb.ref(`estimated_cost`)} + ${estimatedCost}`,
            })),
          )
          .execute();
      },
      getAggregateInBetween: async (start: number, end: number) => {
        const s = getTime(new Date(start));
        const e = getTime(new Date(end));

        const res: Array<ConsumptionAggregate> = await db
          .selectFrom("consumption")
          .select(({ fn }) => [
            "provider",
            fn.sum("input_tokens").as("input_tokens"),
            fn.sum("output_tokens").as("output_tokens"),
            fn.sum("reasoning_tokens").as("reasoning_tokens"),
            fn.sum("cache_read_tokens").as("cache_read_tokens"),
            fn.sum("cache_write_tokens").as("cache_write_tokens"),
            fn.sum("cost").as("cost"),
            fn.sum("estimated_cost").as("estimated_cost"),
          ])
          .where("time", ">=", s)
          .where("time", "<=", e)
          .groupBy(["provider"])
          .execute();

        return res;
      },
      getAggregateInBetweenByModel: async (start: number, end: number) => {
        const s = getTime(new Date(start));
        const e = getTime(new Date(end));

        const res: Array<ConsumptionAggregate> = await db
          .selectFrom("consumption")
          .select(({ fn }) => [
            "provider",
            "model",
            fn.sum("input_tokens").as("input_tokens"),
            fn.sum("output_tokens").as("output_tokens"),
            fn.sum("reasoning_tokens").as("reasoning_tokens"),
            fn.sum("cache_read_tokens").as("cache_read_tokens"),
            fn.sum("cache_write_tokens").as("cache_write_tokens"),
            fn.sum("cost").as("cost"),
            fn.sum("estimated_cost").as("estimated_cost"),
          ])
          .where("time", ">=", s)
          .where("time", "<=", e)
          .groupBy(["provider", "model"])
          .execute();

        return res;
      },
    },
    pricing: {
      updateInBulk: async (pricing: Array<PricingTable>) => {
        await db
          .insertInto("pricing")
          .values(pricing)
          .onConflict((oc) =>
            oc.columns(["provider", "model"]).doUpdateSet({
              input_token_count: sql`excluded.input_token_count`,
              input_token_price: sql`excluded.input_token_price`,
              output_token_count: sql`excluded.output_token_count`,
              output_token_price: sql`excluded.output_token_price`,
              cache_reed_token_count: sql`excluded.cache_reed_token_count`,
              cache_read_token_price: sql`excluded.cache_read_token_price`,
              cache_write_token_count: sql`excluded.cache_write_token_count`,
              cache_write_token_price: sql`excluded.cache_write_token_price`,
            }),
          )
          .execute();
      },
      getAll: async () => {
        return await db.selectFrom("pricing").selectAll().execute();
      },
      getByProvider: async (provider: string) => {
        return await db
          .selectFrom("pricing")
          .selectAll()
          .where("provider", "=", provider)
          .execute();
      },
      getByProviderAndModel: async (provider: string, model: string) => {
        return await db
          .selectFrom("pricing")
          .selectAll()
          .where("provider", "=", provider)
          .where("model", "=", model)
          .execute();
      },
    },
    quota: {
      update: async (quota: QuotaTable) => {
        await db
          .insertInto("quotaTable")
          .values({
            ...quota,
            captured_at: quota.captured_at.toISOString(),
            reset_at: quota.reset_at?.toISOString() ?? null,
          } as unknown as QuotaTable)
          .onConflict((oc) =>
            oc.columns(["provider", "quota_type", "group"]).doUpdateSet({
              quota_total: sql`excluded.quota_total`,
              quota_used: sql`excluded.quota_used`,
              unit: sql`excluded.unit`,
              captured_at: sql`excluded.captured_at`,
              reset_at: sql`excluded.reset_at`,
            }),
          )
          .execute();
      },
      getAll: async () => {
        return await db.selectFrom("quotaTable").selectAll().execute();
      },
      getByProvider: async (provider: string) => {
        return await db
          .selectFrom("quotaTable")
          .selectAll()
          .where("provider", "=", provider)
          .execute();
      },
    },
    store: {
      get: async (key: string) => {
        const result = await db
          .selectFrom("store")
          .selectAll()
          .where("key", "=", key)
          .executeTakeFirst();

        return {
          found: !!result,
          value: result?.value,
          expires_at: result?.expires_at,
        };
      },
      set: async (key: string, value: string, ttl: number = -1) => {
        const expiry =
          ttl === -1
            ? new Date(`3000-01-01T00:00:00.000Z`)
            : new Date(Date.now() + ttl * 1000);
        const expiryIso = expiry.toISOString();
        const createdAtIso = new Date().toISOString();

        await db
          .insertInto("store")
          .values({
            key,
            value,
            created_at: createdAtIso,
            expires_at: expiryIso,
          } as unknown as StoreTable)
          .onConflict((oc) =>
            oc.columns(["key"]).doUpdateSet({
              value: value,
              expires_at: expiryIso as unknown as Date,
            }),
          )
          .execute();
      },
    },
  };
};

export type Repo = ReturnType<typeof createRepo>;
