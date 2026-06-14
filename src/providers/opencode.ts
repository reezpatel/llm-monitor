import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const DASHBOARD_URL_PREFIX = "https://opencode.ai/workspace/";
const DASHBOARD_URL_SUFFIX = "/go";
const REQUEST_TIMEOUT_MS = 10_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/148.0";

const SCRAPED_NUMBER_PATTERN = String.raw`(-?\d+(?:\.\d+)?)`;

type UsageWindowName = "rollingUsage" | "weeklyUsage" | "monthlyUsage";

type ScrapedUsageWindow = {
  usagePercent: number;
  resetInSec: number;
};

type OpenCodeAuthConfig = {
  workspaceId: string;
  authCookie: string;
};

export class OpencodeGoProvider extends Provider {
  private authConfig?: OpenCodeAuthConfig;

  static get config(): ProviderConfig {
    return {
      id: "opencode",
      alias: ["opencode-go"],
      cacheTTL: 15 * 60 * 1000, // 15min
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    if (!this.auth) {
      return {
        available: false,
        reasons: ["Provider is not configured"],
      };
    }

    const result = this.resolveAuthConfig();

    return {
      available: !result.reasons.length,
      reasons: result.reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const auth = this.getAuthConfig();
    const html = await this.fetchDashboardHtml(
      auth.workspaceId,
      auth.authCookie,
    );
    const usages = this.parseUsageWindows(html);
    const results: Array<CollectionResult> = [];

    if (usages.rollingUsage) {
      results.push(this.toCollectionResult("5h", usages.rollingUsage));
    }

    if (usages.weeklyUsage) {
      results.push(this.toCollectionResult("weekly", usages.weeklyUsage));
    }

    if (usages.monthlyUsage) {
      results.push(this.toCollectionResult("monthly", usages.monthlyUsage));
    }

    if (results.length) {
      return results;
    }

    throw new Error(
      "Could not parse OpenCode Go usage windows from dashboard HTML",
    );
  }

  private getAuthConfig(): OpenCodeAuthConfig {
    const result = this.resolveAuthConfig();

    if (!result.authConfig) {
      throw new Error(
        `OpenCode provider is not available: ${result.reasons.join(", ")}`,
      );
    }

    return result.authConfig;
  }

  private resolveAuthConfig(): {
    authConfig?: OpenCodeAuthConfig;
    reasons: Array<string>;
  } {
    if (this.authConfig) {
      return { authConfig: this.authConfig, reasons: [] };
    }

    const custom = this.opt.custom?.opencode_go;
    const workspaceId = custom?.workspace_id;
    const authCookie = custom?.auth_cookie;
    const reasons: Array<string> = [];

    if (typeof workspaceId !== "string" || !workspaceId) {
      reasons.push("missing custom.opencode_go.workspace_id");
    }

    if (typeof authCookie !== "string" || !authCookie) {
      reasons.push("missing custom.opencode_go.auth_cookie");
    }

    if (reasons.length) {
      return { reasons };
    }

    const resolvedWorkspaceId = this.getSecretValue(workspaceId as string);
    const resolvedAuthCookie = this.getSecretValue(authCookie as string);

    if (!resolvedWorkspaceId.found) {
      reasons.push("unresolved custom.opencode_go.workspace_id");
    }

    if (!resolvedAuthCookie.found) {
      reasons.push("unresolved custom.opencode_go.auth_cookie");
    }

    if (reasons.length) {
      return { reasons };
    }

    this.authConfig = {
      workspaceId: resolvedWorkspaceId.value,
      authCookie: resolvedAuthCookie.value,
    };

    return { authConfig: this.authConfig, reasons: [] };
  }

  private async fetchDashboardHtml(
    workspaceId: string,
    authCookie: string,
  ): Promise<string> {
    const response = await this.fetchTextWithTimeout(
      this.buildDashboardUrl(workspaceId),
      {
        method: "GET",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html",
          Cookie: `auth=${authCookie}`,
        },
      },
      REQUEST_TIMEOUT_MS,
    );

    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `OpenCode Go dashboard error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return text;
  }

  private buildDashboardUrl(workspaceId: string): string {
    return `${DASHBOARD_URL_PREFIX}${encodeURIComponent(workspaceId)}${DASHBOARD_URL_SUFFIX}`;
  }

  private parseUsageWindows(
    html: string,
  ): Partial<Record<UsageWindowName, ScrapedUsageWindow>> {
    const usages: Partial<Record<UsageWindowName, ScrapedUsageWindow>> = {};

    for (const windowName of [
      "rollingUsage",
      "weeklyUsage",
      "monthlyUsage",
    ] as const) {
      const usage = this.parseUsageWindow(html, windowName);

      if (usage) {
        usages[windowName] = usage;
      }
    }

    return usages;
  }

  private parseUsageWindow(
    html: string,
    windowName: UsageWindowName,
  ): ScrapedUsageWindow | undefined {
    return (
      this.parseUsageWindowWithOrder(
        html,
        windowName,
        "usagePercent",
        "resetInSec",
      ) ??
      this.parseUsageWindowWithOrder(
        html,
        windowName,
        "resetInSec",
        "usagePercent",
      )
    );
  }

  private parseUsageWindowWithOrder(
    html: string,
    windowName: UsageWindowName,
    firstField: keyof ScrapedUsageWindow,
    secondField: keyof ScrapedUsageWindow,
  ): ScrapedUsageWindow | undefined {
    const pattern = new RegExp(
      String.raw`${windowName}:\$R\[\d+\]=\{[^}]*${firstField}:${SCRAPED_NUMBER_PATTERN}[^}]*${secondField}:${SCRAPED_NUMBER_PATTERN}[^}]*\}`,
    );
    const match = pattern.exec(html);

    if (!match?.[1] || !match[2]) {
      return undefined;
    }

    const firstValue = Number(match[1]);
    const secondValue = Number(match[2]);

    if (!Number.isFinite(firstValue) || !Number.isFinite(secondValue)) {
      return undefined;
    }

    return {
      [firstField]: firstValue,
      [secondField]: secondValue,
    } as ScrapedUsageWindow;
  }

  private toCollectionResult(
    type: CollectionResult["type"],
    usage: ScrapedUsageWindow,
  ): CollectionResult {
    const used = Math.max(0, usage.usagePercent);
    const resetInSec = Math.max(0, usage.resetInSec);

    return {
      type,
      group: "OpenCode Go",
      total: 100,
      used,
      unit: "%",
      resetIso: new Date(Date.now() + resetInSec * 1000).toISOString(),
    };
  }
}
