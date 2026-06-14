import type { Kysely } from "kysely";
import type { Database } from "./db/types.js";
import type { MonitorOptions } from "./type.js";
import { createServer } from "./api-server.js";
import { createDb } from "./db/index.js";
import { createRepo, type Repo } from "./db-repo.js";
import { createApiRepo } from "./api-repo.js";
import {
  createQuotaCollector,
  type QuotaCollector,
} from "./quota-collector.js";
import path from "node:path";
import { homedir } from "node:os";
import { migrate } from "./db/migration.js";

export class LLMMonitor {
  db?: Kysely<Database>;
  repo?: Repo;
  options?: MonitorOptions;
  quotaCollector?: QuotaCollector;

  async init(opt: MonitorOptions) {
    this.options = opt;

    const resolvePath = (p: string) => p.replace(/^~(?=$|\/)/u, homedir());
    const dbPath = resolvePath(opt.db?.path ?? "");

    switch (this.options.role) {
      case "api_server": {
        this.db = createDb(path.join(dbPath, "opencode-monitor.sqlite"));

        await migrate(this.db);

        this.repo = createRepo(this.db, opt);

        createServer(this.repo, opt);
        break;
      }
      case "client": {
        this.repo = createApiRepo(opt);
      }
      case "local": {
        this.db = createDb(path.join(dbPath, "opencode-monitor.sqlite"));

        await migrate(this.db);

        this.repo = createRepo(this.db, opt);
      }
    }

    if (this.options?.quota_collector?.enabled) {
      this.quotaCollector = await createQuotaCollector(this.repo, opt);
    }
  }

  async fetchQuota(noCache: boolean = false) {
    if (!this.quotaCollector) return;

    await this.quotaCollector.collect({ noCache });
  }
}
