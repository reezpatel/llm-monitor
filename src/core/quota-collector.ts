import merge from "lodash.merge";
import type { Repo } from "./db-repo.js";
import type { AuthContent, Cache, MonitorOptions } from "./type.js";
import fs from "fs";
import { homedir } from "node:os";
import { providers } from "../providers/index.js";
import union from "lodash.union";

const resolvePath = (p: string) => p.replace(/^~(?=$|\/)/u, homedir());

const resolveAuthContent = (paths: Array<string>) => {
  let mergedObj: AuthContent = {};

  for (const p of paths) {
    const path = resolvePath(p);
    console.log(`trying to resolve auth content from ${path}`);
    try {
      if (fs.statSync(path)) {
        const content = fs.readFileSync(path, "utf8");

        try {
          const parsed = JSON.parse(content);

          console.log("Found auth.json", { path });

          mergedObj = merge(mergedObj, parsed);
        } catch {
          continue;
        }
      }
    } catch {
      continue;
    }
  }

  return mergedObj;
};

const createCacheClient = (providerId: string, repo: Repo) => {
  const c: Cache = {
    get: async <T>(key: string) => {
      const val = await repo.store.get(`${providerId}:${key}`);

      const now = new Date();

      if (val.expires_at && val.expires_at < now) {
        return null;
      }

      return val as T;
    },
    set: async <T>(key: string, ttl: number, value: T) => {
      const now = new Date();
      await repo.store.set(`${providerId}:${key}`, value as string, ttl);
    },
  };

  return c;
};

export const createQuotaCollector = async (repo: Repo, opt: MonitorOptions) => {
  const auth = resolveAuthContent(opt.quota_collector?.auth_files ?? []);

  const initialiedProviders = (
    await Promise.all(
      providers.map(async (provider) => {
        const ids = [provider.config.id, ...provider.config.alias];

        if (
          opt.quota_collector?.providers !== "auto" &&
          union(opt.quota_collector?.providers, ids).length === 0
        ) {
          return null;
        }

        const cache = createCacheClient(provider.config.id, repo);
        const instance = new provider(opt, cache);

        const authObject = ids
          .map((id) => auth[id])
          .filter(Boolean)
          .at(0);

        await instance.init(authObject);

        return instance;
      }),
    )
  ).filter((s) => s !== null);

  const availability = await Promise.all(
    initialiedProviders.map(async (provider) => {
      return {
        provider: provider.config.id,
        availability: await provider.isAvailable(),
      };
    }),
  );

  const discoveredProviders = Object.keys(auth);

  return {
    info: {
      discoveredProviders,
      availability,
    },
    collect: async ({ noCache }: { noCache: boolean }) => {
      await Promise.all(
        initialiedProviders.map(async (provider) => {
          const isAvailable = await provider.isAvailable();

          if (!isAvailable.available) {
            return;
          }

          if (!noCache) {
            const lastFetched = await repo.quota.getByProvider(
              provider.config.id,
            );

            const lastCapturedAt = lastFetched
              .map((s) => new Date(s.captured_at))
              .sort((a, b) => b.getTime() - a.getTime())[0];

            const cacheTtl =
              opt.quota_collector?.cache_ttl ?? provider.config.cacheTTL;

            if (
              lastCapturedAt &&
              (cacheTtl === -1 ||
                Date.now() - lastCapturedAt.getTime() <
                  provider.config.cacheTTL)
            ) {
              console.log("Using cached quota for", provider.config.id);
              return;
            }
          }

          try {
            console.log(`Fetching latest usage from ${provider.config.id}`);
            const res = await provider.collect();

            for (const result of res) {
              const { type, total, used, resetIso, group, unit } = result;

              await repo.quota.update({
                provider: provider.config.id,
                captured_at: new Date(),
                quota_type: type,
                quota_total: total,
                quota_used: used,
                reset_at: resetIso ? new Date(resetIso) : null,
                group: group || "",
                unit,
              });
            }
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            console.error(
              `Failed to fetch quota for ${provider.config.id}: ${message}`,
            );
          }
        }),
      );
    },
  };
};

export type QuotaCollector = Awaited<ReturnType<typeof createQuotaCollector>>;
