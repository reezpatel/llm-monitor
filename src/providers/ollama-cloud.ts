import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const OLLAMA_CLOUD_QUOTA_URL = "https://ollama.com/settings";
const USER_AGENT = "OpenCode-Quota-Toast/1.0";
const REQUEST_TIMEOUT_MS = 10_000;

type OllamaUsage = {
  percentRemaining: number;
  resetIso?: string;
};

export class OllamaCloudProvider extends Provider {
  static get config(): ProviderConfig {
    return {
      id: "ollama-cloud",
      alias: ["ollama"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const reasons: Array<string> = [];
    const cookie = this.getConfiguredCookie();

    if (!cookie) {
      reasons.push("Ollama Cloud provider requires custom.ollama_cloud.cookie");
    } else if (!this.getSecretValue(cookie).found) {
      reasons.push(
        "Ollama Cloud custom.ollama_cloud.cookie could not be resolved",
      );
    }

    return {
      available: !reasons.length,
      reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const cookie = this.getCookie();
    const html = await this.fetchSettingsHtml(cookie);
    const session = this.getSessionUsage(html);
    const weekly = this.getWeeklyUsage(html);
    const results: Array<CollectionResult> = [];

    if (session) {
      results.push(this.toCollectionResult("5h", session));
    }

    if (weekly) {
      results.push(this.toCollectionResult("weekly", weekly));
    }

    if (!results.length) {
      throw new Error("No Ollama Cloud quota windows found");
    }

    return results;
  }

  private getCookie(): string {
    const configured = this.getConfiguredCookie();

    if (!configured) {
      throw new Error(
        "Ollama Cloud provider requires custom.ollama_cloud.cookie",
      );
    }

    const resolved = this.getSecretValue(configured);
    if (!resolved.found) {
      throw new Error(
        "Ollama Cloud custom.ollama_cloud.cookie could not be resolved",
      );
    }

    return resolved.value;
  }

  private getConfiguredCookie(): string | undefined {
    const cookie = this.opt.custom?.["ollama-cloud"]?.cookie;
    return typeof cookie === "string" && cookie.trim()
      ? cookie.trim()
      : undefined;
  }

  private async fetchSettingsHtml(cookie: string): Promise<string> {
    const response = await this.fetchTextWithTimeout(
      OLLAMA_CLOUD_QUOTA_URL,
      {
        headers: {
          Cookie: `__Secure-session=${cookie}`,
          "User-Agent": USER_AGENT,
          Accept: "text/html",
        },
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Ollama Cloud API error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return text;
  }

  private getSessionUsage(html: string): OllamaUsage | undefined {
    const percentMatch = html.match(
      /aria-label="Session usage\s+(\d+(?:\.\d+)?)%\s+used"/u,
    );
    const resetTimeMatch = html.match(
      /class="[^"]*local-time[^"]*"\s*\n?\s*data-time="([^"]+)"/u,
    );

    if (!percentMatch?.[1]) {
      return undefined;
    }

    return this.toUsage(percentMatch[1], resetTimeMatch?.[1]);
  }

  private getWeeklyUsage(html: string): OllamaUsage | undefined {
    const percentMatch = html.match(
      /aria-label="Weekly usage\s+(\d+(?:\.\d+)?)%\s+used"/u,
    );
    const resetTimes = [
      ...html.matchAll(
        /class="[^"]*local-time[^"]*"\s*\n?\s*data-time="([^"]+)"/gu,
      ),
    ];

    if (!percentMatch?.[1]) {
      return undefined;
    }

    return this.toUsage(percentMatch[1], resetTimes[1]?.[1]);
  }

  private toUsage(
    percentUsedText: string,
    resetIso: string | undefined,
  ): OllamaUsage | undefined {
    const percentUsed = Number(percentUsedText);

    if (!Number.isFinite(percentUsed)) {
      return undefined;
    }

    return {
      percentRemaining: this.clampPercent(100 - percentUsed),
      ...(resetIso ? { resetIso } : {}),
    };
  }

  private toCollectionResult(
    type: CollectionResult["type"],
    usage: OllamaUsage,
  ): CollectionResult {
    return {
      type,
      group: "Ollama Cloud",
      total: 100,
      used: 100 - usage.percentRemaining,
      unit: "%",
      resetIso: usage.resetIso ?? new Date().toISOString(),
    };
  }

  private clampPercent(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }

    return Math.max(0, Math.min(100, value));
  }
}
