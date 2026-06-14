import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const MINIMAX_REMAINS_URL =
  "https://api.minimax.io/v1/api/openplatform/coding_plan/remains";
const REQUEST_TIMEOUT_MS = 10_000;

type MiniMaxRemainsResponse = {
  model_remains?: Array<MiniMaxModelRemain>;
  base_resp?: {
    status_code?: number;
    status_msg?: string;
  };
};

type MiniMaxModelRemain = {
  start_time?: number;
  end_time?: number;
  remains_time?: number;
  current_interval_total_count?: number;
  current_interval_usage_count?: number;
  model_name?: string;
  current_weekly_total_count?: number;
  current_weekly_usage_count?: number;
  weekly_start_time?: number;
  weekly_end_time?: number;
  weekly_remains_time?: number;
  current_interval_remaining_percent?: number;
  current_weekly_remaining_percent?: number;
};

export class MiniMaxProvider extends Provider {
  static get config(): ProviderConfig {
    return {
      id: "minimax",
      alias: ["minimax-coding-plan"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const reasons: Array<string> = [];
    const token = this.getConfiguredToken();

    if (!token) {
      reasons.push("MiniMax provider requires custom.minimax.token");
    } else if (!this.getSecretValue(token).found) {
      reasons.push("MiniMax custom.minimax.token could not be resolved");
    }

    return {
      available: !reasons.length,
      reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const token = this.getToken();
    const data = await this.fetchRemains(token);

    if (data.base_resp?.status_code && data.base_resp.status_code !== 0) {
      const statusMsg = data.base_resp.status_msg ?? "unknown";
      throw new Error(
        `MiniMax API error ${data.base_resp.status_code}: ${statusMsg}`,
      );
    }

    if (!Array.isArray(data.model_remains)) {
      throw new Error("Invalid MiniMax remains response");
    }

    const general = data.model_remains.find(
      (item) => item.model_name?.trim().toLowerCase() === "general",
    );
    const results = general ? this.toCollectionResults(general) : [];

    if (!results.length) {
      throw new Error("No MiniMax quota windows found");
    }

    return results;
  }

  private getToken(): string {
    const configured = this.getConfiguredToken();

    if (!configured) {
      throw new Error("MiniMax provider requires custom.minimax.token");
    }

    const resolved = this.getSecretValue(configured);
    if (!resolved.found) {
      throw new Error("MiniMax custom.minimax.token could not be resolved");
    }

    return resolved.value;
  }

  private getConfiguredToken(): string | undefined {
    const token = this.auth?.type === "api" ? this.auth.key : undefined;
    return typeof token === "string" && token.trim() ? token.trim() : undefined;
  }

  private async fetchRemains(token: string): Promise<MiniMaxRemainsResponse> {
    const response = await this.fetchTextWithTimeout(
      MINIMAX_REMAINS_URL,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `MiniMax API error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return JSON.parse(text) as MiniMaxRemainsResponse;
  }

  private toCollectionResults(
    item: MiniMaxModelRemain,
  ): Array<CollectionResult> {
    const group = "MiniMax";
    const results: Array<CollectionResult> = [];
    const intervalParams: BuildResultParams = {
      type: "5h",
      group,
      ...(item.current_interval_total_count !== undefined
        ? { total: item.current_interval_total_count }
        : {}),
      ...(item.current_interval_usage_count !== undefined
        ? { used: item.current_interval_usage_count }
        : {}),
      ...(item.current_interval_remaining_percent !== undefined
        ? { remainingPercent: item.current_interval_remaining_percent }
        : {}),
      ...(item.end_time !== undefined ? { resetMs: item.end_time } : {}),
    };
    const weeklyParams: BuildResultParams = {
      type: "weekly",
      group,
      ...(item.current_weekly_total_count !== undefined
        ? { total: item.current_weekly_total_count }
        : {}),
      ...(item.current_weekly_usage_count !== undefined
        ? { used: item.current_weekly_usage_count }
        : {}),
      ...(item.current_weekly_remaining_percent !== undefined
        ? { remainingPercent: item.current_weekly_remaining_percent }
        : {}),
      ...(item.weekly_end_time !== undefined
        ? { resetMs: item.weekly_end_time }
        : {}),
    };
    const interval = this.buildResult(intervalParams);
    const weekly = this.buildResult(weeklyParams);

    if (interval) {
      results.push(interval);
    }

    if (weekly) {
      results.push(weekly);
    }

    return results;
  }

  private buildResult(params: BuildResultParams): CollectionResult | undefined {
    if (
      params.remainingPercent === undefined &&
      (params.total === undefined || params.used === undefined)
    ) {
      return undefined;
    }

    const used =
      params.used ??
      (params.remainingPercent !== undefined
        ? 100 - this.clampPercent(params.remainingPercent)
        : 0);
    const total = params.total && params.total > 0 ? params.total : 100;

    return {
      type: params.type,
      group: params.group,
      total,
      used,
      unit: params.total && params.total > 0 ? "Tk" : "%",
      resetIso: this.getResetIso(params.resetMs) ?? new Date().toISOString(),
    };
  }

  private getResetIso(value: number | undefined): string | undefined {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return undefined;
    }

    return new Date(Math.round(value)).toISOString();
  }

  private clampPercent(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }

    return Math.max(0, Math.min(100, value));
  }
}

type BuildResultParams = {
  type: CollectionResult["type"];
  group: string;
  total?: number;
  used?: number;
  remainingPercent?: number;
  resetMs?: number;
};
