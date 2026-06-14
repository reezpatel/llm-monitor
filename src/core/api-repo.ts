import { resolveSecret } from "../utils/resolver.js";
import type { Repo } from "./db-repo.js";
import type { MonitorOptions } from "./type.js";

export const createApiRepo = (opt: MonitorOptions) => {
  const host = opt.client?.api_server_url ?? "";
  const tokenReq = resolveSecret(
    opt.client?.token ?? "env:${LLM_MONITOR_API_TOKEN}",
  );

  if (!host) {
    throw new Error("api_server_url is not set");
  }

  if (!tokenReq.found) {
    console.warn(
      "[LLM Monitor] There is not token provided to send to server for connection, this is insecure, it is highly recommended to set a token",
    );
  }

  const token = tokenReq.value;

  const request = async <T>(
    path: string,
    init: RequestInit = {},
    query?: Record<string, string | number>,
  ) => {
    const url = new URL(path, host);

    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, String(value));
    }

    const headers = new Headers(init.headers);

    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }

    if (init.body) {
      headers.set("content-type", "application/json");
    }

    const response = await fetch(url, { ...init, headers });

    if (!response.ok) {
      throw new Error(
        `API request failed: ${response.status} ${response.statusText}`,
      );
    }

    return (await response.json()) as T;
  };

  const repo: Repo = {
    consumption: {
      upsert: async (res) => {
        return request<Awaited<ReturnType<Repo["consumption"]["upsert"]>>>(
          "/consumption",
          {
            method: "POST",
            body: JSON.stringify({
              ...res,
              recorded_at: res.recorded_at.toISOString(),
            }),
          },
        );
      },
      getAggregateInBetween: async (start, end) => {
        return request<
          Awaited<ReturnType<Repo["consumption"]["getAggregateInBetween"]>>
        >("/consumption", {}, { start, end });
      },
      getAggregateInBetweenByModel: async (start, end) => {
        return request<
          Awaited<
            ReturnType<Repo["consumption"]["getAggregateInBetweenByModel"]>
          >
        >("/consumption/models", {}, { start, end });
      },
    },
    pricing: {
      updateInBulk: async (pricing) => {
        await request("/pricing", {
          method: "POST",
          body: JSON.stringify(pricing),
        });
      },
      getAll: async () => {
        return request<Awaited<ReturnType<Repo["pricing"]["getAll"]>>>(
          "/pricing",
        );
      },
      getByProvider: async (provider) => {
        return request<Awaited<ReturnType<Repo["pricing"]["getByProvider"]>>>(
          "/pricing",
          {},
          { provider },
        );
      },
      getByProviderAndModel: async (provider, model) => {
        return request<
          Awaited<ReturnType<Repo["pricing"]["getByProviderAndModel"]>>
        >("/pricing", {}, { provider, model });
      },
    },
    quota: {
      update: async (quota) => {
        await request("/quota", {
          method: "POST",
          body: JSON.stringify(quota),
        });
      },
      getAll: async () => {
        return request<Awaited<ReturnType<Repo["quota"]["getAll"]>>>("/quota");
      },
      getByProvider: async (provider) => {
        return request<Awaited<ReturnType<Repo["quota"]["getByProvider"]>>>(
          "/quota",
          {},
          { provider },
        );
      },
    },
    store: {
      get: async (key) => {
        return request<Awaited<ReturnType<Repo["store"]["get"]>>>(
          `/store/${encodeURIComponent(key)}`,
        );
      },
      set: async (key, value) => {
        await request(`/store/${encodeURIComponent(key)}`, {
          method: "POST",
          body: JSON.stringify({ value }),
        });
      },
    },
  };

  return repo;
};
