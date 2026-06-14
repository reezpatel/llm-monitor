import { execFile } from "child_process";
import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const GITHUB_API_URL = "https://api.github.com";
const DEFAULT_COPILOT_API_URL = "https://api.githubcopilot.com";
const REQUEST_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 3_000;
const GITHUB_API_VERSION = "2026-03-10";

type CopilotMode = "user_quota" | "organization_usage" | "enterprise_usage";

type CopilotConfig = {
  mode: CopilotMode;
  organization?: string;
  enterprise?: string;
  username?: string;
};

type CopilotToken = {
  token: string;
  apiUrl: string;
};

type CommandResult = {
  code: number | null;
  stdout: string;
};

export class CopilotProvider extends Provider {
  private githubToken?: string;
  private copilotToken?: CopilotToken;

  static get config(): ProviderConfig {
    return {
      id: "copilot",
      alias: ["github"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const base = await super.isAvailable();
    if (base.available) {
      return base;
    }

    const runtimeToken = await this.getGitHubCliToken();
    if (runtimeToken) {
      return { available: true, reasons: [] };
    }

    return {
      available: false,
      reasons: [...(base.reasons ?? []), "GitHub CLI auth is not available"],
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const githubToken = await this.getGitHubToken();
    const config = this.getCopilotConfig();

    switch (config.mode) {
      case "organization_usage":
        return [await this.collectOrganizationUsage(githubToken, config)];
      case "enterprise_usage":
        return [await this.collectEnterpriseUsage(githubToken, config)];
      case "user_quota":
        return [await this.collectUserQuota(githubToken)];
    }
  }

  private async getGitHubToken(): Promise<string> {
    if (this.githubToken) {
      return this.githubToken;
    }

    const configured = this.getConfiguredToken();
    if (configured) {
      this.githubToken = configured;
      return this.githubToken;
    }

    const runtimeToken = await this.getGitHubCliToken();
    if (runtimeToken) {
      this.githubToken = runtimeToken;
      return this.githubToken;
    }

    throw new Error(
      "Copilot provider requires configured auth or GitHub CLI auth",
    );
  }

  private getConfiguredToken(): string | undefined {
    if (!this.auth) {
      return undefined;
    }

    const token = this.auth.type === "api" ? this.auth.key : this.auth.access;

    if (!token) {
      return undefined;
    }

    const resolved = this.getSecretValue(token);
    return resolved.found ? resolved.value : undefined;
  }

  private async getGitHubCliToken(): Promise<string | undefined> {
    const result = await this.runCommand("gh", ["auth", "token"]);

    if (result.code !== 0) {
      return undefined;
    }

    const token = result.stdout.trim();
    return token ? token : undefined;
  }

  private async runCommand(
    file: string,
    args: Array<string>,
  ): Promise<CommandResult> {
    return await new Promise<CommandResult>((resolve) => {
      execFile(
        file,
        args,
        {
          encoding: "utf8",
          timeout: COMMAND_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout) => {
          resolve({
            code:
              error && typeof error === "object" && "code" in error
                ? typeof error.code === "number"
                  ? error.code
                  : null
                : 0,
            stdout,
          });
        },
      );
    });
  }

  private getCopilotConfig(): CopilotConfig {
    const custom = this.opt.custom?.copilot;
    const mode = this.getString(custom?.mode);
    const organization = this.getString(custom?.organization);
    const enterprise = this.getString(custom?.enterprise);
    const username = this.getString(custom?.username);

    if (mode === "organization_usage") {
      return {
        mode,
        ...(organization ? { organization } : {}),
        ...(username ? { username } : {}),
      };
    }

    if (mode === "enterprise_usage") {
      return {
        mode,
        ...(enterprise ? { enterprise } : {}),
        ...(organization ? { organization } : {}),
        ...(username ? { username } : {}),
      };
    }

    if (enterprise) {
      return {
        mode: "enterprise_usage",
        enterprise,
        ...(organization ? { organization } : {}),
        ...(username ? { username } : {}),
      };
    }

    if (organization) {
      return {
        mode: "organization_usage",
        organization,
        ...(username ? { username } : {}),
      };
    }

    return { mode: "user_quota" };
  }

  private async collectUserQuota(
    githubToken: string,
  ): Promise<CollectionResult> {
    const copilotToken = await this.getCopilotToken(githubToken);
    const data = await this.fetchJson(
      `${copilotToken.apiUrl}/usage`,
      copilotToken.token,
    );
    const usage = this.parseQuotaUsage(data);

    if (!usage) {
      throw new Error("Could not parse Copilot user quota response");
    }

    return usage;
  }

  private async collectOrganizationUsage(
    githubToken: string,
    config: CopilotConfig,
  ): Promise<CollectionResult> {
    if (!config.organization) {
      throw new Error(
        "Copilot organization usage requires custom.copilot.organization",
      );
    }

    const data = await this.fetchGitHubJson(
      `/orgs/${encodeURIComponent(config.organization)}/copilot/billing`,
      githubToken,
    );

    return this.parseManagedUsage(data, "monthly", "Copilot (business)");
  }

  private async collectEnterpriseUsage(
    githubToken: string,
    config: CopilotConfig,
  ): Promise<CollectionResult> {
    if (!config.enterprise) {
      throw new Error(
        "Copilot enterprise usage requires custom.copilot.enterprise",
      );
    }

    const data = await this.fetchGitHubJson(
      `/enterprises/${encodeURIComponent(
        config.enterprise,
      )}/copilot/metrics/reports/enterprise-28-day/latest`,
      githubToken,
    );

    return this.parseManagedUsage(data, "monthly", "Copilot (business)");
  }

  private async getCopilotToken(githubToken: string): Promise<CopilotToken> {
    if (this.copilotToken) {
      return this.copilotToken;
    }

    const data = await this.fetchGitHubJson(
      "/copilot_internal/v2/token",
      githubToken,
    );
    const record = this.asRecord(data);
    const token = record ? this.getString(record["token"]) : undefined;
    const endpoints = this.asRecord(record?.["endpoints"]);
    const apiUrl =
      this.getString(endpoints?.["api"]) ??
      this.getString(record?.["api"]) ??
      DEFAULT_COPILOT_API_URL;

    if (!token) {
      throw new Error("GitHub Copilot token response missing token");
    }

    this.copilotToken = {
      token,
      apiUrl: apiUrl.replace(/\/+$/u, ""),
    };

    return this.copilotToken;
  }

  private async fetchGitHubJson(path: string, token: string): Promise<unknown> {
    return await this.fetchJson(`${GITHUB_API_URL}${path}`, token, {
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    });
  }

  private async fetchJson(
    url: string,
    token: string,
    headers: Record<string, string> = {},
  ): Promise<unknown> {
    const response = await this.fetchTextWithTimeout(
      url,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          ...headers,
        },
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Copilot API error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return text ? JSON.parse(text) : {};
  }

  private parseQuotaUsage(data: unknown): CollectionResult | undefined {
    const root = this.asRecord(data);
    if (!root) {
      return undefined;
    }

    const quota = this.findQuotaRecord(root);
    if (!quota) {
      return undefined;
    }

    const unlimited =
      quota["unlimited"] === true || quota["is_unlimited"] === true;
    if (unlimited) {
      return {
        type: "monthly",
        group: "Copilot (personal)",
        total: 0,
        used: 0,
        unit: "Tk",
        resetIso: this.getResetIso(quota) ?? this.nextMonthResetIso(),
      };
    }

    const used = this.getNumberField(quota, [
      "used",
      "used_count",
      "usedCount",
      "usage",
      "premium_requests_used",
      "premiumRequestsUsed",
    ]);
    const total = this.getNumberField(quota, [
      "total",
      "limit",
      "quota",
      "included",
      "premium_requests",
      "premiumRequests",
    ]);

    if (used === undefined || total === undefined) {
      return undefined;
    }

    return {
      type: "monthly",
      group: "Copilot (personal)",
      total,
      used,
      unit: "Tk",
      resetIso: this.getResetIso(quota) ?? this.nextMonthResetIso(),
    };
  }

  private findQuotaRecord(
    root: Record<string, unknown>,
  ): Record<string, unknown> | undefined {
    const candidates = [
      root,
      this.asRecord(root["quota"]),
      this.asRecord(root["user_quota"]),
      this.asRecord(root["userQuota"]),
      this.asRecord(root["premium_requests"]),
      this.asRecord(root["premiumRequests"]),
      this.asRecord(root["limited_user_quotas"]),
      this.asRecord(root["limitedUserQuotas"]),
    ].filter((candidate): candidate is Record<string, unknown> => !!candidate);

    return candidates.find((candidate) => {
      return (
        candidate["unlimited"] === true ||
        this.getNumberField(candidate, ["used", "used_count", "usedCount"]) !==
          undefined ||
        this.getNumberField(candidate, ["total", "limit", "quota"]) !==
          undefined
      );
    });
  }

  private parseManagedUsage(
    data: unknown,
    type: CollectionResult["type"],
    group: string,
  ): CollectionResult {
    const root = this.asRecord(data);
    if (!root) {
      throw new Error("Could not parse Copilot managed usage response");
    }

    const seatBreakdown = this.asRecord(root["seat_breakdown"]);
    const used =
      this.getNumberField(root, ["used", "total_used", "active_this_cycle"]) ??
      (seatBreakdown
        ? this.getNumberField(seatBreakdown, ["active_this_cycle", "total"])
        : undefined) ??
      this.getDownloadLinkCount(root);
    const total =
      this.getNumberField(root, ["total", "limit", "total_seats"]) ??
      (seatBreakdown
        ? this.getNumberField(seatBreakdown, ["total"])
        : undefined) ??
      used;

    if (used === undefined || total === undefined) {
      throw new Error("Could not parse Copilot managed usage response");
    }

    return {
      type,
      group,
      total,
      used,
      unit: "Tk",
      resetIso: this.getResetIso(root) ?? this.nextMonthResetIso(),
    };
  }

  private getDownloadLinkCount(
    root: Record<string, unknown>,
  ): number | undefined {
    const links = root["download_links"];
    return Array.isArray(links) ? links.length : undefined;
  }

  private getResetIso(record: Record<string, unknown>): string | undefined {
    const value =
      record["resetTimeIso"] ??
      record["reset_time_iso"] ??
      record["resets_at"] ??
      record["reset_at"] ??
      record["resetAt"] ??
      record["billing_cycle_ends_at"] ??
      record["period_end"] ??
      record["report_end_day"];

    if (typeof value !== "string" || !value.trim()) {
      return undefined;
    }

    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
  }

  private nextMonthResetIso(): string {
    const now = new Date();
    return new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    ).toISOString();
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private getString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private getNumberField(
    record: Record<string, unknown>,
    keys: Array<string>,
  ): number | undefined {
    for (const key of keys) {
      const value = record[key];

      if (typeof value === "number" && Number.isFinite(value)) {
        return value;
      }

      if (typeof value === "string" && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }

    return undefined;
  }
}
