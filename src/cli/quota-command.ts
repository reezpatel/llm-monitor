import type { LLMMonitor } from "../core/index.js";
import { displayQuotaProgressBars } from "./quota-display.js";

export type QuotaCommandOptions = {
  core: LLMMonitor;
  providerId?: string | undefined;
  cache: boolean | undefined;
  fetch: boolean | undefined;
  tui?: {
    display_type: "left" | "consumed";
  };
};

export const handleQuotaCommand = async (options: QuotaCommandOptions) => {
  const { core, providerId, cache, fetch, tui } = options;

  if (fetch) {
    console.log("Fetching quota...", { cache });
    await core.fetchQuota(!cache);
  }

  const res = providerId
    ? await core.repo?.quota.getByProvider(providerId)
    : await core.repo?.quota.getAll();

  displayQuotaProgressBars(res ?? [], {
    displayType: tui?.display_type ?? "left",
  });
};
