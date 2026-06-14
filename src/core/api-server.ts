import fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { MonitorOptions } from "./type.js";
import fs from "fs";
import type { Repo } from "./db-repo.js";
import type { ConsumptionTable, PricingTable, QuotaTable } from "./db/types.js";
import { resolveSecret } from "../utils/resolver.js";

const TOKEN_ENV_VAR = "LLM_MONITOR_API_SERVER_TOKEN";

const getToken = (options: MonitorOptions) => {
  let token = options?.api_server?.token ?? `env:${TOKEN_ENV_VAR}`;

  const result = resolveSecret(token);

  if (!result.found) {
    console.warn(
      "[LLM Monitor] Started without a token, it is recommended to config a token to restrict access to the API server",
    );

    return "";
  }

  return result.value;
};

const isObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const asString = (value: unknown) => {
  return typeof value === "string" ? value : undefined;
};

const asNumber = (value: unknown) => {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
};

const parseTimeRange = (query: unknown) => {
  if (!isObject(query)) {
    return;
  }

  const start = Number(query.start);
  const end = Number(query.end);

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return;
  }

  return { start, end };
};

const parseConsumptionBody = (body: unknown) => {
  if (!isObject(body)) {
    return;
  }

  const provider = asString(body.provider);
  const model = asString(body.model);
  const input_tokens = asNumber(body.input_tokens);
  const output_tokens = asNumber(body.output_tokens);
  const reasoning_tokens = asNumber(body.reasoning_tokens);
  const cache_read_tokens = asNumber(body.cache_read_tokens);
  const cache_write_tokens = asNumber(body.cache_write_tokens);
  const cost = asNumber(body.cost);
  const recordedAt =
    typeof body.recorded_at === "string" || typeof body.recorded_at === "number"
      ? new Date(body.recorded_at)
      : new Date();

  if (
    !provider ||
    !model ||
    input_tokens === undefined ||
    output_tokens === undefined ||
    reasoning_tokens === undefined ||
    cache_read_tokens === undefined ||
    cache_write_tokens === undefined ||
    cost === undefined ||
    Number.isNaN(recordedAt.getTime())
  ) {
    return;
  }

  return {
    provider,
    model,
    input_tokens,
    output_tokens,
    reasoning_tokens,
    cache_read_tokens,
    cache_write_tokens,
    cost,
    recorded_at: recordedAt,
  } satisfies Omit<ConsumptionTable, "id" | "estimated_cost" | "time"> & {
    recorded_at: Date;
  };
};

const parsePricingBody = (body: unknown) => {
  const rows = Array.isArray(body) ? body : [body];
  const pricing: PricingTable[] = [];

  for (const row of rows) {
    if (!isObject(row)) {
      return;
    }

    const provider = asString(row.provider);
    const model = asString(row.model);
    const input_token_count = asNumber(row.input_token_count);
    const input_token_price = asNumber(row.input_token_price);
    const output_token_count = asNumber(row.output_token_count);
    const output_token_price = asNumber(row.output_token_price);
    const cache_reed_token_count = asNumber(row.cache_reed_token_count);
    const cache_read_token_price = asNumber(row.cache_read_token_price);
    const cache_write_token_count = asNumber(row.cache_write_token_count);
    const cache_write_token_price = asNumber(row.cache_write_token_price);

    if (
      !provider ||
      !model ||
      input_token_count === undefined ||
      input_token_price === undefined ||
      output_token_count === undefined ||
      output_token_price === undefined ||
      cache_reed_token_count === undefined ||
      cache_read_token_price === undefined ||
      cache_write_token_count === undefined ||
      cache_write_token_price === undefined
    ) {
      return;
    }

    pricing.push({
      provider,
      model,
      input_token_count,
      input_token_price,
      output_token_count,
      output_token_price,
      cache_reed_token_count,
      cache_read_token_price,
      cache_write_token_count,
      cache_write_token_price,
    });
  }

  return pricing;
};

const parseQuotaBody = (body: unknown) => {
  if (!isObject(body)) {
    return;
  }

  const provider = asString(body.provider);
  const quota_type = asString(body.quota_type);
  const group = asString(body.group);
  const quota_total = asNumber(body.quota_total);
  const quota_used = asNumber(body.quota_used);
  const unit = asString(body.unit);
  const captured_at =
    typeof body.captured_at === "string" || typeof body.captured_at === "number"
      ? new Date(body.captured_at)
      : new Date();
  const reset_at =
    typeof body.reset_at === "string" || typeof body.reset_at === "number"
      ? new Date(body.reset_at)
      : undefined;

  if (
    !provider ||
    !quota_type ||
    !group ||
    quota_total === undefined ||
    quota_used === undefined ||
    !unit ||
    Number.isNaN(captured_at.getTime()) ||
    !reset_at ||
    Number.isNaN(reset_at.getTime())
  ) {
    return;
  }

  return {
    provider,
    quota_type,
    group,
    quota_total,
    quota_used,
    unit,
    captured_at,
    reset_at,
  } satisfies QuotaTable;
};

const registerRoutes = (app: FastifyInstance, repo: Repo) => {
  app.get("/health", async () => ({ ok: true }));

  app.get("/consumption", async (req: FastifyRequest, res: FastifyReply) => {
    const range = parseTimeRange(req.query);

    if (!range) {
      return res.status(400).send({ error: "start and end are required" });
    }

    return repo.consumption.getAggregateInBetween(range.start, range.end);
  });

  app.get(
    "/consumption/models",
    async (req: FastifyRequest, res: FastifyReply) => {
      const range = parseTimeRange(req.query);

      if (!range) {
        return res.status(400).send({ error: "start and end are required" });
      }

      return repo.consumption.getAggregateInBetweenByModel(
        range.start,
        range.end,
      );
    },
  );

  app.post("/consumption", async (req: FastifyRequest, res: FastifyReply) => {
    const body = parseConsumptionBody(req.body);

    if (!body) {
      return res.status(400).send({ error: "invalid consumption payload" });
    }

    await repo.consumption.upsert(body);

    return res.status(201).send({ ok: true });
  });

  app.get("/pricing", async (req: FastifyRequest) => {
    const query = isObject(req.query) ? req.query : {};
    const provider = asString(query.provider);
    const model = asString(query.model);

    if (provider && model) {
      return repo.pricing.getByProviderAndModel(provider, model);
    }

    if (provider) {
      return repo.pricing.getByProvider(provider);
    }

    return repo.pricing.getAll();
  });

  app.post("/pricing", async (req: FastifyRequest, res: FastifyReply) => {
    const pricing = parsePricingBody(req.body);

    if (!pricing || pricing.length === 0) {
      return res.status(400).send({ error: "invalid pricing payload" });
    }

    await repo.pricing.updateInBulk(pricing);

    return res.status(201).send({ ok: true });
  });

  app.get("/quota", async (req: FastifyRequest) => {
    const query = isObject(req.query) ? req.query : {};
    const provider = asString(query.provider);

    if (provider) {
      return repo.quota.getByProvider(provider);
    }

    return repo.quota.getAll();
  });

  app.post("/quota", async (req: FastifyRequest, res: FastifyReply) => {
    const quota = parseQuotaBody(req.body);

    if (!quota) {
      return res.status(400).send({ error: "invalid quota payload" });
    }

    await repo.quota.update(quota);

    return res.status(201).send({ ok: true });
  });

  app.get("/store/:key", async (req: FastifyRequest) => {
    const { key } = req.params as { key: string };

    return repo.store.get(key);
  });

  app.post("/store/:key", async (req: FastifyRequest, res: FastifyReply) => {
    const { key } = req.params as { key: string };

    if (!isObject(req.body) || typeof req.body.value !== "string") {
      return res.status(400).send({ error: "value is required" });
    }

    await repo.store.set(key, req.body.value);

    return res.status(201).send({ ok: true });
  });
};

export const createServer = async (repo: Repo, options: MonitorOptions) => {
  const app = fastify({
    logger: true,
  });

  const token = getToken(options);

  if (token) {
    app.addHook("onRequest", async (req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.status(401).send({ error: "Unauthorized" });
        return;
      }
    });
  }

  registerRoutes(app, repo);

  app.listen(
    {
      port: Number(options.api_server?.port || 7734),
      host: options.api_server?.host ?? "",
    },
    (err, address) => {
      if (err) {
        console.error(err);
      } else {
        console.log(`[LLM Monitor] API server listening at ${address}`);
      }
    },
  );
};
