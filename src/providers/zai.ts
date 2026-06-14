import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const ZAI_QUOTA_URL = "https://api.z.ai/api/monitor/usage/quota/limit";
const USER_AGENT = "OpenCode-Quota-Toast/1.0";
const REQUEST_TIMEOUT_MS = 10_000;

type ZaiQuotaResponse = {
  data?: {
    limits?: Array<ZaiLimit>;
  };
};

type ZaiLimit = {
  type?: string;
  unit?: number;
  percentage?: number;
  nextResetTime?: number;
};

export class ZaiProvider extends Provider {
  static get config(): ProviderConfig {
    return {
      id: "zai",
      alias: ["zai-coding-plan", "z.ai"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const reasons: Array<string> = [];
    const configured = this.getConfiguredApiKey();

    if (!configured) {
      reasons.push("Z.ai provider requires auth key");
    } else if (!this.getSecretValue(configured).found) {
      reasons.push("Z.ai provider auth key could not be resolved");
    }

    return {
      available: !reasons.length,
      reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const apiKey = this.getApiKey();
    const data = await this.fetchQuota(apiKey);
    const limits = data.data?.limits;

    if (!Array.isArray(limits)) {
      throw new Error("Invalid Z.ai quota data");
    }

    const results = limits.flatMap((limit) => {
      const result = this.toCollectionResult(limit);
      return result ? [result] : [];
    });

    if (!results.length) {
      throw new Error("No Z.ai quota windows found");
    }

    return results;
  }

  private getApiKey(): string {
    const configured = this.getConfiguredApiKey();

    if (!configured) {
      throw new Error("Z.ai provider requires auth key");
    }

    const resolved = this.getSecretValue(configured);
    if (!resolved.found) {
      throw new Error("Z.ai provider auth key could not be resolved");
    }

    return resolved.value;
  }

  private getConfiguredApiKey(): string | undefined {
    if (!this.auth) {
      return undefined;
    }

    return this.auth.type === "api" ? this.auth.key : this.auth.access;
  }

  private async fetchQuota(apiKey: string): Promise<ZaiQuotaResponse> {
    const response = await this.fetchTextWithTimeout(
      ZAI_QUOTA_URL,
      {
        headers: {
          Authorization: apiKey,
          "User-Agent": USER_AGENT,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Z.ai API error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return JSON.parse(text) as ZaiQuotaResponse;
  }

  private toCollectionResult(limit: ZaiLimit): CollectionResult | undefined {
    const used = this.getUsedPercent(limit);
    const resetIso = this.getResetIso(limit);

    if (used === undefined) {
      return undefined;
    }

    if (limit.type === "TOKENS_LIMIT") {
      if (limit.unit === 3) {
        return this.buildResult("5h", "Z.ai", used, resetIso);
      }

      if (limit.unit === 4) {
        return this.buildResult("daily", "Z.ai", used, resetIso);
      }

      if (limit.unit === 6) {
        return this.buildResult("weekly", "Z.ai", used, resetIso);
      }
    }

    if (limit.type === "TIME_LIMIT") {
      return this.buildResult("monthly", "Z.ai MCP", used, resetIso);
    }

    return undefined;
  }

  private buildResult(
    type: CollectionResult["type"],
    group: string,
    used: number,
    resetIso: string | undefined,
  ): CollectionResult {
    return {
      type,
      group,
      total: 100,
      used,
      unit: "%",
      resetIso: resetIso ?? new Date().toISOString(),
    };
  }

  private getUsedPercent(limit: ZaiLimit): number | undefined {
    if (
      typeof limit.percentage !== "number" ||
      !Number.isFinite(limit.percentage)
    ) {
      return undefined;
    }

    return Math.max(0, Math.min(100, limit.percentage));
  }

  private getResetIso(limit: ZaiLimit): string | undefined {
    if (typeof limit.nextResetTime !== "number") {
      return undefined;
    }

    const ms = Math.round(limit.nextResetTime);
    return Number.isFinite(ms) && ms > 0
      ? new Date(ms).toISOString()
      : undefined;
  }
}
