import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const OPENAI_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const USER_AGENT = "OpenCode-Quota-Toast/1.0";
const REQUEST_TIMEOUT_MS = 10_000;

type RateLimitWindow = {
  used_percent: number;
  limit_window_seconds: number;
  reset_after_seconds: number;
  reset_at?: number;
};

type OpenAIUsageResponse = {
  plan_type?: string;
  rate_limit?: {
    limit_reached?: boolean;
    primary_window?: RateLimitWindow;
    secondary_window?: RateLimitWindow | null;
  } | null;
  code_review_rate_limit?: {
    primary_window?: RateLimitWindow | null;
  } | null;
  credits?: {
    has_credits?: boolean;
    unlimited?: boolean;
    balance?: string | null;
  } | null;
};

type JwtPayload = {
  "https://api.openai.com/profile"?: {
    email?: string;
  };
  "https://api.openai.com/auth"?: {
    chatgpt_account_id?: string;
  };
};

type OpenAIAuthConfig = {
  accessToken: string;
  accountId?: string;
  email?: string;
};

export class OpenAIProvider extends Provider {
  private authConfig?: OpenAIAuthConfig;

  static get config(): ProviderConfig {
    return {
      id: "openai",
      alias: ["codex", "chatgpt", "opencode"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const result = this.resolveAuthConfig();

    return {
      available: !result.reasons.length,
      reasons: result.reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const auth = this.getAuthConfig();
    const usage = await this.fetchUsage(auth);
    const group = this.getGroup(usage.plan_type, auth.email);
    const codeReviewGroup = `${group} Code Review`;
    const results: Array<CollectionResult> = [];
    const primary = usage.rate_limit?.primary_window;
    const secondary = usage.rate_limit?.secondary_window ?? null;
    const codeReview = usage.code_review_rate_limit?.primary_window ?? null;

    if (primary) {
      results.push(this.toCollectionResult("hourly", group, primary));
    }

    if (secondary) {
      results.push(this.toCollectionResult("weekly", group, secondary));
    }

    if (codeReview) {
      results.push(
        this.toCollectionResult("daily", codeReviewGroup, codeReview),
      );
    }

    if (!results.length) {
      throw new Error("No OpenAI quota data");
    }

    return results;
  }

  private getAuthConfig(): OpenAIAuthConfig {
    const result = this.resolveAuthConfig();

    if (!result.authConfig) {
      throw new Error(
        `OpenAI provider is not available: ${result.reasons.join(", ")}`,
      );
    }

    return result.authConfig;
  }

  private resolveAuthConfig(): {
    authConfig?: OpenAIAuthConfig;
    reasons: Array<string>;
  } {
    if (this.authConfig) {
      return { authConfig: this.authConfig, reasons: [] };
    }

    const reasons: Array<string> = [];

    if (!this.auth || this.auth.type !== "oauth") {
      return { reasons: ["OpenAI provider requires oauth auth"] };
    }

    if (!this.auth.access) {
      return { reasons: ["OpenAI provider requires auth.access"] };
    }

    if (this.auth.expires && this.auth.expires < Date.now()) {
      reasons.push("OpenAI auth token expired");
    }

    const resolvedAccess = this.getSecretValue(this.auth.access);
    if (!resolvedAccess.found) {
      reasons.push("OpenAI auth.access could not be resolved");
    }

    if (reasons.length) {
      return { reasons };
    }

    const accessToken = resolvedAccess.value;
    const payload = this.parseJwt(accessToken);
    const email = payload?.["https://api.openai.com/profile"]?.email;
    const accountId =
      payload?.["https://api.openai.com/auth"]?.chatgpt_account_id ??
      ("accountId" in this.auth ? this.auth.accountId : undefined);

    this.authConfig = {
      accessToken,
      ...(accountId ? { accountId } : {}),
      ...(email ? { email } : {}),
    };

    return { authConfig: this.authConfig, reasons: [] };
  }

  private async fetchUsage(
    auth: OpenAIAuthConfig,
  ): Promise<OpenAIUsageResponse> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${auth.accessToken}`,
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    };

    if (auth.accountId) {
      headers["ChatGPT-Account-Id"] = auth.accountId;
    }

    const response = await this.fetchTextWithTimeout(
      OPENAI_USAGE_URL,
      { headers },
      REQUEST_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `OpenAI API error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return JSON.parse(text) as OpenAIUsageResponse;
  }

  private toCollectionResult(
    type: CollectionResult["type"],
    group: string,
    window: RateLimitWindow,
  ): CollectionResult {
    const percentRemaining = this.clampPercent(100 - window.used_percent);

    return {
      type,
      group,
      total: 100,
      used: 100 - percentRemaining,
      unit: "%",
      resetIso:
        this.resetIsoFromResetAt(window.reset_at) ??
        this.resetIsoFromNowSeconds(window.reset_after_seconds) ??
        new Date().toISOString(),
    };
  }

  private getGroup(
    planType: string | undefined,
    email: string | undefined,
  ): string {
    const raw = (planType ?? "").toLowerCase();
    let label = "OpenAI";

    if (raw.includes("pro")) {
      label = "OpenAI (Pro)";
    } else if (raw.includes("plus")) {
      label = "OpenAI (Plus)";
    } else if (planType) {
      label = `OpenAI (${planType})`;
    }

    return email ? `${label} (${email})` : label;
  }

  private resetIsoFromNowSeconds(seconds: number): string | undefined {
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return undefined;
    }

    return new Date(Date.now() + Math.round(seconds * 1000)).toISOString();
  }

  private resetIsoFromResetAt(resetAt: number | undefined): string | undefined {
    if (!Number.isFinite(resetAt) || !resetAt) {
      return undefined;
    }

    const ms = Math.round(resetAt * 1000);
    return Number.isFinite(ms) && ms > 0
      ? new Date(ms).toISOString()
      : undefined;
  }

  private parseJwt(token: string): JwtPayload | null {
    try {
      const parts = token.split(".");
      if (parts.length !== 3 || !parts[1]) {
        return null;
      }

      return JSON.parse(this.base64UrlDecode(parts[1])) as JwtPayload;
    } catch {
      return null;
    }
  }

  private base64UrlDecode(input: string): string {
    const base64 = input.replace(/-/gu, "+").replace(/_/gu, "/");
    const padLength = (4 - (base64.length % 4)) % 4;
    return Buffer.from(base64 + "=".repeat(padLength), "base64").toString(
      "utf8",
    );
  }

  private clampPercent(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }

    return Math.max(0, Math.min(100, value));
  }
}
