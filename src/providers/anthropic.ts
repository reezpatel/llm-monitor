import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const ANTHROPIC_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const ANTHROPIC_REFRESH_URL = "https://platform.claude.com/v1/oauth/token";
const ANTHROPIC_BETA_HEADER = "oauth-2025-04-20";
const CLAUDE_AI_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

type AnthropicAuthConfig = {
  accessToken: string;
  refreshToken?: string;
  expires?: number;
};

type AnthropicWindow = {
  usedPercent: number;
  resetIso?: string;
};

type AnthropicUsage = {
  fiveHour?: AnthropicWindow;
  sevenDay?: AnthropicWindow;
};

export class AnthropicProvider extends Provider {
  private authConfig?: AnthropicAuthConfig;

  static get config(): ProviderConfig {
    return {
      id: "anthropic",
      alias: ["claude"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const result = await this.resolveAuthConfig({ allowRefresh: false });

    return {
      available: !result.reasons.length,
      reasons: result.reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const auth = await this.getAuthConfig();
    const usage = await this.fetchUsage(auth.accessToken);
    const results: Array<CollectionResult> = [];

    if (usage.fiveHour) {
      results.push(this.toCollectionResult("5h", usage.fiveHour));
    }

    if (usage.sevenDay) {
      results.push(this.toCollectionResult("weekly", usage.sevenDay));
    }

    if (results.length) {
      return results;
    }

    throw new Error("Could not parse Anthropic usage response");
  }

  private async getAuthConfig(): Promise<AnthropicAuthConfig> {
    const result = await this.resolveAuthConfig({ allowRefresh: true });

    if (!result.authConfig) {
      throw new Error(
        `Anthropic provider is not available: ${result.reasons.join(", ")}`,
      );
    }

    return result.authConfig;
  }

  private async resolveAuthConfig(options: { allowRefresh: boolean }): Promise<{
    authConfig?: AnthropicAuthConfig;
    reasons: Array<string>;
  }> {
    if (this.authConfig && !this.isExpired(this.authConfig.expires)) {
      return { authConfig: this.authConfig, reasons: [] };
    }

    const configured = this.getConfiguredAuth();
    if (configured) {
      const resolved = this.resolveTokenSecrets(configured);

      if (!this.isExpired(resolved.expires) && resolved.accessToken) {
        this.authConfig = resolved;
        return { authConfig: this.authConfig, reasons: [] };
      }

      if (options.allowRefresh && resolved.refreshToken) {
        this.authConfig = await this.refreshAccessToken(resolved.refreshToken);
        return { authConfig: this.authConfig, reasons: [] };
      }
    }

    const fileAuth = await this.readCredentialsFileAuth();
    if (fileAuth) {
      if (!this.isExpired(fileAuth.expires) && fileAuth.accessToken) {
        this.authConfig = fileAuth;
        return { authConfig: this.authConfig, reasons: [] };
      }

      if (options.allowRefresh && fileAuth.refreshToken) {
        this.authConfig = await this.refreshAccessToken(fileAuth.refreshToken);
        return { authConfig: this.authConfig, reasons: [] };
      }
    }

    return {
      reasons: [
        "missing valid Anthropic OAuth access token or refresh token",
        `checked ${this.getCredentialsPath()}`,
      ],
    };
  }

  private getConfiguredAuth(): AnthropicAuthConfig | undefined {
    if (!this.auth || this.auth.type !== "oauth") {
      return undefined;
    }

    return {
      accessToken: this.auth.access ?? "",
      ...(this.auth.refresh ? { refreshToken: this.auth.refresh } : {}),
      ...(this.auth.expires !== undefined
        ? { expires: this.auth.expires }
        : {}),
    };
  }

  private resolveTokenSecrets(auth: AnthropicAuthConfig): AnthropicAuthConfig {
    const accessToken = auth.accessToken
      ? this.getSecretValue(auth.accessToken)
      : undefined;
    const refreshToken = auth.refreshToken
      ? this.getSecretValue(auth.refreshToken)
      : undefined;

    return {
      accessToken: accessToken?.found ? accessToken.value : "",
      ...(refreshToken?.found ? { refreshToken: refreshToken.value } : {}),
      ...(auth.expires !== undefined ? { expires: auth.expires } : {}),
    };
  }

  private async readCredentialsFileAuth(): Promise<
    AnthropicAuthConfig | undefined
  > {
    try {
      const content = await readFile(this.getCredentialsPath(), "utf8");
      const root = this.asRecord(JSON.parse(content));
      const oauth = this.asRecord(root?.["claudeAiOauth"]) ?? root;

      if (!oauth) {
        return undefined;
      }

      const accessToken = this.getStringField(oauth, [
        "accessToken",
        "access_token",
        "token",
      ]);
      const refreshToken = this.getStringField(oauth, [
        "refreshToken",
        "refresh_token",
        "refresh",
      ]);
      const expires = this.getNumberField(oauth, [
        "expiresAt",
        "expires_at",
        "expires",
      ]);

      if (!accessToken && !refreshToken) {
        return undefined;
      }

      return {
        accessToken: accessToken ?? "",
        ...(refreshToken ? { refreshToken } : {}),
        ...(expires !== undefined ? { expires } : {}),
      };
    } catch {
      return undefined;
    }
  }

  private getCredentialsPath(): string {
    const customPath = this.opt.custom?.anthropic?.credentials_path;

    if (typeof customPath === "string" && customPath) {
      const resolved = this.getSecretValue(customPath);
      if (resolved.found) {
        return resolved.value;
      }
    }

    return join(homedir(), ".claude", ".credentials.json");
  }

  private async refreshAccessToken(
    refreshToken: string,
  ): Promise<AnthropicAuthConfig> {
    const clientId = this.getClientId();
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    });
    const response = await this.fetchTextWithTimeout(
      ANTHROPIC_REFRESH_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body,
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Anthropic OAuth refresh error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    const data = this.asRecord(JSON.parse(text));
    const accessToken = data
      ? this.getStringField(data, ["access_token", "accessToken"])
      : undefined;

    if (!accessToken) {
      throw new Error("Anthropic OAuth refresh response missing access token");
    }

    const refreshedAuth: AnthropicAuthConfig = {
      accessToken,
    };
    const refreshedRefreshToken = data
      ? this.getStringField(data, ["refresh_token", "refreshToken"])
      : undefined;
    const expires = this.getRefreshedExpires(data);

    if (refreshedRefreshToken) {
      refreshedAuth.refreshToken = refreshedRefreshToken;
    }

    if (expires !== undefined) {
      refreshedAuth.expires = expires;
    }

    return refreshedAuth;
  }

  private getClientId(): string {
    const configured = this.opt.custom?.anthropic?.client_id;

    if (typeof configured !== "string" || !configured) {
      return CLAUDE_AI_CLIENT_ID;
    }

    const resolved = this.getSecretValue(configured);
    return resolved.found ? resolved.value : CLAUDE_AI_CLIENT_ID;
  }

  private getRefreshedExpires(
    data: Record<string, unknown> | null,
  ): number | undefined {
    if (!data) {
      return undefined;
    }

    const expiresAt = this.getNumberField(data, ["expires_at", "expiresAt"]);
    if (expiresAt !== undefined) {
      return expiresAt;
    }

    const expiresIn = this.getNumberField(data, ["expires_in", "expiresIn"]);
    return expiresIn !== undefined ? Date.now() + expiresIn * 1000 : undefined;
  }

  private async fetchUsage(accessToken: string): Promise<AnthropicUsage> {
    const response = await this.fetchTextWithTimeout(
      ANTHROPIC_USAGE_URL,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "anthropic-beta": ANTHROPIC_BETA_HEADER,
          Accept: "application/json",
        },
      },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Anthropic usage error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return this.parseUsageResponse(JSON.parse(text));
  }

  private parseUsageResponse(data: unknown): AnthropicUsage {
    for (const root of this.getUsageRoots(data)) {
      const fiveHour = this.parseUsageWindow(
        root["five_hour"] ?? root["fiveHour"],
      );
      const sevenDay = this.parseUsageWindow(
        root["seven_day"] ?? root["sevenDay"],
      );

      if (fiveHour || sevenDay) {
        return {
          ...(fiveHour ? { fiveHour } : {}),
          ...(sevenDay ? { sevenDay } : {}),
        };
      }
    }

    return {};
  }

  private getUsageRoots(data: unknown): Array<Record<string, unknown>> {
    const root = this.asRecord(data);
    if (!root) {
      return [];
    }

    return [
      root,
      this.asRecord(root["quota"]),
      this.asRecord(root["usage"]),
      this.asRecord(root["rate_limits"]),
      this.asRecord(root["rateLimits"]),
      this.asRecord(root["oauth_usage"]),
      this.asRecord(root["oauthUsage"]),
    ].filter((value): value is Record<string, unknown> => !!value);
  }

  private parseUsageWindow(value: unknown): AnthropicWindow | undefined {
    const window = this.asRecord(value);
    if (!window) {
      return undefined;
    }

    const usedPercent = this.getNumberField(window, [
      "utilization",
      "used_percentage",
      "usedPercentage",
      "used_percent",
      "usedPercent",
      "percent_used",
      "percentUsed",
    ]);

    if (usedPercent === undefined) {
      return undefined;
    }

    const resetIso = this.getResetIso(window);

    return {
      usedPercent,
      ...(resetIso ? { resetIso } : {}),
    };
  }

  private getResetIso(window: Record<string, unknown>): string | undefined {
    const value =
      window["resets_at"] ??
      window["resetsAt"] ??
      window["reset_at"] ??
      window["resetAt"];

    if (typeof value !== "string" || !value.trim()) {
      return undefined;
    }

    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
  }

  private toCollectionResult(
    type: CollectionResult["type"],
    window: AnthropicWindow,
  ): CollectionResult {
    return {
      type,
      group: "Claude",
      total: 100,
      used: Math.max(0, window.usedPercent),
      unit: "%",
      resetIso: window.resetIso ?? new Date().toISOString(),
    };
  }

  private isExpired(expires: number | undefined): boolean {
    if (!expires) {
      return false;
    }

    const expiresMs = expires < 1_000_000_000_000 ? expires * 1000 : expires;
    return expiresMs <= Date.now() + TOKEN_EXPIRY_BUFFER_MS;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private getStringField(
    record: Record<string, unknown>,
    keys: Array<string>,
  ): string | undefined {
    for (const key of keys) {
      const value = record[key];

      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }

    return undefined;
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
