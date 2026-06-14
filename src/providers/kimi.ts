import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const KIMI_USAGE_URL = "https://api.kimi.com/coding/v1/usages";
const USER_AGENT = "OpenCode-Quota-Toast/1.0";
const REQUEST_TIMEOUT_MS = 10_000;

type KimiQuotaWindow = {
  label: string;
  used: number;
  limit: number;
  resetIso?: string;
};

export class KimiProvider extends Provider {
  static get config(): ProviderConfig {
    return {
      id: "kimi",
      alias: ["kimi-code"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const reasons: Array<string> = [];

    if (!this.getConfiguredApiKey()) {
      reasons.push("Kimi provider requires auth key");
    }

    return {
      available: !reasons.length,
      reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const apiKey = this.getApiKey();
    const payload = await this.fetchKimiUsage(apiKey);
    const windows = this.parseKimiUsagePayload(payload);

    if (!windows.length) {
      const keys = Object.keys(payload).join(", ") || "(empty)";
      throw new Error(
        `Unexpected Kimi usage response structure (keys: ${keys})`,
      );
    }

    return windows.map((window) => this.toCollectionResult(window));
  }

  private getApiKey(): string {
    const configured = this.getConfiguredApiKey();

    if (!configured) {
      throw new Error("Kimi provider requires auth key");
    }

    const resolved = this.getSecretValue(configured);
    if (!resolved.found) {
      throw new Error("Kimi provider auth key could not be resolved");
    }

    return resolved.value;
  }

  private getConfiguredApiKey(): string | undefined {
    if (!this.auth) {
      return undefined;
    }

    return this.auth.type === "api" ? this.auth.key : this.auth.access;
  }

  private async fetchKimiUsage(
    apiKey: string,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetchTextWithTimeout(
      KIMI_USAGE_URL,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Kimi API error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return JSON.parse(text) as Record<string, unknown>;
  }

  private parseKimiUsagePayload(
    payload: Record<string, unknown>,
  ): Array<KimiQuotaWindow> {
    const { usage, limits } = this.extractPayloadData(payload);
    const windows: Array<KimiQuotaWindow> = [];

    if (this.isRecord(usage)) {
      const row = this.toUsageWindow(usage, "Weekly limit");
      if (row) {
        windows.push(row);
      }
    }

    if (Array.isArray(limits)) {
      for (let index = 0; index < limits.length; index++) {
        const item = limits[index];
        if (!this.isRecord(item)) {
          continue;
        }

        const detail = this.isRecord(item["detail"]) ? item["detail"] : item;
        const window = this.isRecord(item["window"]) ? item["window"] : {};
        const label = this.buildLimitLabel(item, detail, window, index);
        const row = this.toUsageWindow(detail, label);

        if (row) {
          windows.push(row);
        }
      }
    }

    return windows;
  }

  private extractPayloadData(payload: Record<string, unknown>): {
    usage: unknown;
    limits: unknown;
  } {
    if (this.isRecord(payload["data"])) {
      return {
        usage: payload["data"]["usage"] ?? payload["usage"],
        limits: payload["data"]["limits"] ?? payload["limits"],
      };
    }

    return {
      usage: payload["usage"],
      limits: payload["limits"],
    };
  }

  private toUsageWindow(
    data: Record<string, unknown>,
    defaultLabel: string,
  ): KimiQuotaWindow | undefined {
    const limit = this.getFiniteNumber(data["limit"]);
    let used = this.getFiniteNumber(data["used"]);

    if (used === undefined) {
      const remaining = this.getFiniteNumber(data["remaining"]);
      if (remaining !== undefined && limit !== undefined) {
        used = limit - remaining;
      }
    }

    if (used === undefined && limit === undefined) {
      return undefined;
    }

    const resetIso = this.parseResetIso(data);

    return {
      label:
        this.getNonEmptyString(data["name"] ?? data["title"]) ?? defaultLabel,
      used: used ?? 0,
      limit: limit ?? 0,
      ...(resetIso ? { resetIso } : {}),
    };
  }

  private buildLimitLabel(
    item: Record<string, unknown>,
    detail: Record<string, unknown>,
    window: Record<string, unknown>,
    index: number,
  ): string {
    for (const key of ["name", "title", "scope"]) {
      const value = this.getNonEmptyString(item[key] ?? detail[key]);
      if (value) {
        return value;
      }
    }

    const duration = this.getFiniteNumber(
      window["duration"] ?? item["duration"] ?? detail["duration"],
    );
    const timeUnit = String(
      window["timeUnit"] ?? item["timeUnit"] ?? detail["timeUnit"] ?? "",
    );

    if (duration !== undefined && duration > 0) {
      if (timeUnit.includes("MINUTE")) {
        if (duration >= 60 && duration % 60 === 0) {
          return `${duration / 60}h limit`;
        }
        return `${duration}m limit`;
      }

      if (timeUnit.includes("HOUR")) {
        return `${duration}h limit`;
      }

      if (timeUnit.includes("DAY")) {
        return `${duration}d limit`;
      }

      return `${duration}s limit`;
    }

    return `Limit #${index + 1}`;
  }

  private parseResetIso(data: Record<string, unknown>): string | undefined {
    for (const key of ["reset_at", "resetAt", "reset_time", "resetTime"]) {
      const value = data[key];
      if (typeof value === "string" && value.trim()) {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) {
          return new Date(parsed).toISOString();
        }
      }
    }

    for (const key of ["reset_in", "resetIn", "ttl"]) {
      const seconds = this.getFiniteNumber(data[key]);
      if (seconds !== undefined && seconds > 0) {
        return new Date(Date.now() + Math.round(seconds * 1000)).toISOString();
      }
    }

    if (this.isRecord(data["window"])) {
      const seconds = this.getFiniteNumber(data["window"]["duration"]);
      if (seconds !== undefined && seconds > 0) {
        return new Date(Date.now() + Math.round(seconds * 1000)).toISOString();
      }
    }

    return undefined;
  }

  private toCollectionResult(window: KimiQuotaWindow): CollectionResult {
    return {
      type: this.getWindowType(window.label),
      group: `Kimi Code`,
      total: window.limit,
      used: window.used,
      unit: "Tk",
      resetIso: window.resetIso ?? new Date().toISOString(),
    };
  }

  private getWindowType(label: string): CollectionResult["type"] {
    const normalized = label.toLowerCase();

    if (normalized.includes("5h") || normalized.includes("5 h")) {
      return "5h";
    }

    if (
      normalized.includes("weekly") ||
      normalized.includes("week") ||
      normalized.includes("7d")
    ) {
      return "weekly";
    }

    if (
      normalized.includes("monthly") ||
      normalized.includes("month") ||
      normalized.includes("30d")
    ) {
      return "monthly";
    }

    return "daily";
  }

  private getFiniteNumber(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === "string") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    }

    return undefined;
  }

  private getNonEmptyString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
}
