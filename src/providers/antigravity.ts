import { createHash } from "crypto";
import { existsSync, readdirSync } from "fs";
import { readFile } from "fs/promises";
import { createRequire } from "module";
import { homedir } from "os";
import { dirname, join } from "path";
import { pathToFileURL } from "url";
import {
  Provider,
  type CollectionResult,
  type ProviderConfig,
} from "./provider.js";

const require = createRequire(import.meta.url);

const ACCOUNTS_FILE_NAME = "antigravity-accounts.json";
const COMPANION_PACKAGE_NAME = "opencode-antigravity-auth";
const GOOGLE_QUOTA_API_URL =
  "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";
const GOOGLE_TOKEN_REFRESH_URL = "https://oauth2.googleapis.com/token";
const USER_AGENT = "antigravity/1.11.9 darwin/arm64";
const TOKEN_TIMEOUT_MS = 8_000;
const QUOTA_TIMEOUT_MS = 6_000;
const ACCESS_TOKEN_SKEW_MS = 2 * 60_000;
const ACCOUNT_CONCURRENCY = 3;

type AntigravityAccount = {
  email?: string;
  refreshToken?: string;
  projectId?: string;
  projectID?: string;
  managedProjectId?: string;
};

type AntigravityAccountsFile = {
  accounts?: Array<AntigravityAccount>;
};

type CompanionCredentials = {
  clientId: string;
  clientSecret: string;
  resolvedPath: string;
};

type CachedAccessToken = {
  accessToken: string;
  expiresAt: number;
};

type GoogleQuotaResponse = {
  models?: Record<string, GoogleModelInfo>;
};

type GoogleModelInfo = {
  quotaInfo?: {
    remainingFraction?: number;
    resetTime?: string;
  };
};

type GoogleModelQuota = {
  displayName: string;
  percentRemaining: number;
  resetIso: string;
  accountEmail?: string;
};

type ModelConfig = {
  display: string;
  keys: Array<string>;
};

const GOOGLE_MODEL_KEYS = {
  "gemini-3-pro": {
    display: "Gemini 3 Pro",
    keys: ["gemini-3-pro", "gemini-3-pro-preview", "g3pro"],
  },
  "gemini-3-flash": {
    display: "Gemini 3 Flash",
    keys: ["gemini-3-flash", "gemini-3-flash-preview", "g3flash"],
  },
  "claude-sonnet": {
    display: "Claude Sonnet",
    keys: [
      "claude-sonnet",
      "claude-sonnet-4",
      "claude-sonnet-4.5",
      "claude-sonnet-4-5",
    ],
  },
} satisfies Record<string, ModelConfig>;

type KnownGoogleModelId = keyof typeof GOOGLE_MODEL_KEYS;

export class GoogleAntigravityProvider extends Provider {
  static get config(): ProviderConfig {
    return {
      id: "google-antigravity",
      alias: ["antigravity", "google"],
      cacheTTL: 15 * 60 * 1000,
    };
  }

  async isAvailable(): Promise<{
    available: boolean;
    reasons?: Array<string>;
  }> {
    const reasons: Array<string> = [];
    const accounts = await this.readAccounts();

    if (!accounts.length) {
      reasons.push("Antigravity accounts file is missing or empty");
    }

    const credentials = await this.resolveCompanionCredentials();
    if (!credentials) {
      reasons.push(`Install ${COMPANION_PACKAGE_NAME} to enable quota`);
    }

    return {
      available: !reasons.length,
      reasons,
    };
  }

  async collect(): Promise<Array<CollectionResult>> {
    const accounts = await this.readAccounts();
    if (!accounts.length) {
      throw new Error("Antigravity accounts file is missing or empty");
    }

    const credentials = await this.resolveRequiredCompanionCredentials();
    const modelIds = this.getConfiguredModelIds();
    const results = await this.mapWithConcurrency({
      items: accounts,
      concurrency: ACCOUNT_CONCURRENCY,
      fn: async (account) =>
        await this.collectAccountQuota(account, modelIds, credentials),
    });
    const collected = results.flatMap((result) => result.results);
    const errors = results.flatMap((result) => result.errors);

    if (collected.length) {
      return collected;
    }

    throw new Error(
      errors.length
        ? `No Antigravity quota data available: ${errors.join("; ")}`
        : "No Antigravity quota data available",
    );
  }

  private async collectAccountQuota(
    account: AntigravityAccount,
    modelIds: Array<string> | "all",
    credentials: CompanionCredentials,
  ): Promise<{ results: Array<CollectionResult>; errors: Array<string> }> {
    const email = account.email?.trim() || "Unknown";
    const projectId = this.getProjectId(account);
    const refreshToken = account.refreshToken?.trim();

    if (!projectId) {
      return { results: [], errors: [`${email}: missing projectId`] };
    }

    if (!refreshToken) {
      return { results: [], errors: [`${email}: missing refreshToken`] };
    }

    try {
      const accessToken = await this.getAccessToken({
        refreshToken,
        projectId,
        email,
        credentials,
      });
      const quota = await this.fetchGoogleQuota(accessToken, projectId);
      const modelQuotas = this.extractModelQuotas(quota, modelIds, email);

      return {
        results: modelQuotas.map((modelQuota) =>
          this.toCollectionResult(modelQuota),
        ),
        errors: [],
      };
    } catch (error) {
      return {
        results: [],
        errors: [
          `${email}: ${error instanceof Error ? error.message : String(error)}`,
        ],
      };
    }
  }

  private async getAccessToken(params: {
    refreshToken: string;
    projectId: string;
    email: string;
    credentials: CompanionCredentials;
  }): Promise<string> {
    const cacheKey = this.getAccessTokenCacheKey(params);
    const cached = await this.getCachedAccessToken(cacheKey);

    if (cached && cached.expiresAt > Date.now() + ACCESS_TOKEN_SKEW_MS) {
      return cached.accessToken;
    }

    const refreshed = await this.refreshAccessToken(params);
    const expiresAt = Date.now() + Math.max(1, refreshed.expiresIn) * 1000;

    await this.setCachedAccessToken(cacheKey, {
      accessToken: refreshed.accessToken,
      expiresAt,
    });

    return refreshed.accessToken;
  }

  private async getCachedAccessToken(
    key: string,
  ): Promise<CachedAccessToken | undefined> {
    try {
      return (await this.cache.get<CachedAccessToken>(key)) || undefined;
    } catch {
      return undefined;
    }
  }

  private async setCachedAccessToken(
    key: string,
    token: CachedAccessToken,
  ): Promise<void> {
    try {
      await this.cache.set(
        key,
        Math.max(1, token.expiresAt - Date.now() - ACCESS_TOKEN_SKEW_MS),
        token,
      );
    } catch {
      // Cache is an optimization; quota fetching should still work without it.
    }
  }

  private getAccessTokenCacheKey(params: {
    refreshToken: string;
    projectId: string;
    email: string;
  }): string {
    const hash = createHash("sha256")
      .update(params.refreshToken)
      .digest("hex")
      .slice(0, 16);

    return `google-antigravity:${params.projectId}:${params.email}:${hash}`;
  }

  private async refreshAccessToken(params: {
    refreshToken: string;
    credentials: CompanionCredentials;
  }): Promise<{ accessToken: string; expiresIn: number }> {
    const body = new URLSearchParams({
      client_id: params.credentials.clientId,
      client_secret: params.credentials.clientSecret,
      refresh_token: params.refreshToken,
      grant_type: "refresh_token",
    });
    const response = await this.fetchTextWithTimeout(
      GOOGLE_TOKEN_REFRESH_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      TOKEN_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Google token refresh error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    const data = this.asRecord(JSON.parse(text));
    const accessToken = this.getString(data?.["access_token"]);
    const expiresIn = this.getNumber(data?.["expires_in"]);

    if (!accessToken || expiresIn === undefined) {
      throw new Error("Google token refresh response missing access token");
    }

    return { accessToken, expiresIn };
  }

  private async fetchGoogleQuota(
    accessToken: string,
    projectId: string,
  ): Promise<GoogleQuotaResponse> {
    const response = await this.fetchTextWithTimeout(
      GOOGLE_QUOTA_API_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": USER_AGENT,
        },
        body: JSON.stringify({ project: projectId }),
      },
      QUOTA_TIMEOUT_MS,
    );
    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `Google quota error ${response.status}: ${this.sanitizeErrorMessage(text)}`,
      );
    }

    return JSON.parse(text) as GoogleQuotaResponse;
  }

  private extractModelQuotas(
    data: GoogleQuotaResponse,
    modelIds: Array<string> | "all",
    accountEmail: string,
  ): Array<GoogleModelQuota> {
    const models = data.models ?? {};

    if (modelIds === "all") {
      return Object.entries(models).flatMap(([key, modelInfo]) => {
        const quota = this.parseModelQuota(
          this.getKnownModelDisplay(key),
          modelInfo,
          accountEmail,
        );

        return quota ? [quota] : [];
      });
    }

    return modelIds.flatMap((modelId) => {
      const config = this.getModelConfig(modelId);
      for (const key of config.keys) {
        const modelInfo = models[key];
        const quota = this.parseModelQuota(
          config.display,
          modelInfo,
          accountEmail,
        );

        if (quota) {
          return [quota];
        }
      }

      return [];
    });
  }

  private parseModelQuota(
    displayName: string,
    modelInfo: GoogleModelInfo | undefined,
    accountEmail: string,
  ): GoogleModelQuota | undefined {
    const remainingFraction = modelInfo?.quotaInfo?.remainingFraction;
    if (
      typeof remainingFraction !== "number" ||
      !Number.isFinite(remainingFraction)
    ) {
      return undefined;
    }

    return {
      displayName,
      accountEmail,
      percentRemaining: Math.round(remainingFraction * 100),
      resetIso: this.normalizeResetIso(modelInfo?.quotaInfo?.resetTime),
    };
  }

  private toCollectionResult(modelQuota: GoogleModelQuota): CollectionResult {
    return {
      type: "daily",
      group: `${modelQuota.displayName} (${modelQuota.accountEmail ?? "Unknown"})`,
      total: 100,
      used: Math.max(0, 100 - modelQuota.percentRemaining),
      unit: "%",
      resetIso: modelQuota.resetIso,
    };
  }

  private async readAccounts(): Promise<Array<AntigravityAccount>> {
    for (const path of this.getAccountsCandidatePaths()) {
      if (!existsSync(path)) {
        continue;
      }

      try {
        const content = await readFile(path, "utf8");
        const file = JSON.parse(content) as AntigravityAccountsFile;
        const accounts = Array.isArray(file.accounts) ? file.accounts : [];
        const validAccounts = accounts.filter((account) =>
          Boolean(account.refreshToken?.trim()),
        );

        if (validAccounts.length) {
          return validAccounts;
        }
      } catch {
        continue;
      }
    }

    return [];
  }

  private getAccountsCandidatePaths(): Array<string> {
    return this.getOpencodeRuntimeDirs().flatMap((dir) => [
      join(dir, ACCOUNTS_FILE_NAME),
    ]);
  }

  private async resolveRequiredCompanionCredentials(): Promise<CompanionCredentials> {
    const credentials = await this.resolveCompanionCredentials();
    if (!credentials) {
      throw new Error(`Install ${COMPANION_PACKAGE_NAME} to enable quota`);
    }

    return credentials;
  }

  private async resolveCompanionCredentials(): Promise<
    CompanionCredentials | undefined
  > {
    for (const specifier of [
      `${COMPANION_PACKAGE_NAME}/dist/src/constants.js`,
      `${COMPANION_PACKAGE_NAME}/src/constants.js`,
    ]) {
      const credentials = await this.tryImportCompanionCredentials(specifier);
      if (credentials) {
        return credentials;
      }
    }

    for (const path of this.getCompanionCandidatePaths()) {
      const credentials = await this.tryReadCompanionCredentials(path);
      if (credentials) {
        return credentials;
      }
    }

    return undefined;
  }

  private async tryImportCompanionCredentials(
    specifier: string,
  ): Promise<CompanionCredentials | undefined> {
    const resolvedPath = this.resolveOptionalSpecifier(specifier);
    if (!resolvedPath) {
      return undefined;
    }

    try {
      const module = (await import(pathToFileURL(resolvedPath).href)) as {
        ANTIGRAVITY_CLIENT_ID?: unknown;
        ANTIGRAVITY_CLIENT_SECRET?: unknown;
      };
      const clientId = this.getString(module.ANTIGRAVITY_CLIENT_ID);
      const clientSecret = this.getString(module.ANTIGRAVITY_CLIENT_SECRET);

      return clientId && clientSecret
        ? { clientId, clientSecret, resolvedPath }
        : undefined;
    } catch {
      return undefined;
    }
  }

  private async tryReadCompanionCredentials(
    resolvedPath: string,
  ): Promise<CompanionCredentials | undefined> {
    try {
      const content = await readFile(resolvedPath, "utf8");
      const clientId = content
        .match(/ANTIGRAVITY_CLIENT_ID\s*=\s*["']([^"']+)["']/)?.[1]
        ?.trim();
      const clientSecret = content
        .match(/ANTIGRAVITY_CLIENT_SECRET\s*=\s*["']([^"']+)["']/)?.[1]
        ?.trim();

      return clientId && clientSecret
        ? { clientId, clientSecret, resolvedPath }
        : undefined;
    } catch {
      return undefined;
    }
  }

  private resolveOptionalSpecifier(specifier: string): string | undefined {
    try {
      return require.resolve(specifier);
    } catch {
      for (const dir of this.getOpencodeRuntimeDirs()) {
        try {
          return require.resolve(specifier, { paths: [dir] });
        } catch {
          continue;
        }
      }
    }

    return undefined;
  }

  private getCompanionCandidatePaths(): Array<string> {
    return this.getOpencodeRuntimeDirs().flatMap((dir) => {
      const packageRoot = join(dir, "node_modules", COMPANION_PACKAGE_NAME);
      const packagesRoot = join(dir, "packages");
      const packageRoots = [packageRoot];

      try {
        for (const entry of readdirSync(packagesRoot, {
          withFileTypes: true,
        })) {
          if (
            entry.isDirectory() &&
            entry.name.startsWith(COMPANION_PACKAGE_NAME)
          ) {
            packageRoots.push(join(packagesRoot, entry.name));
            packageRoots.push(
              join(
                packagesRoot,
                entry.name,
                "node_modules",
                COMPANION_PACKAGE_NAME,
              ),
            );
          }
        }
      } catch {
        // Ignore missing runtime package directories.
      }

      return packageRoots.flatMap((root) => [
        join(root, "dist", "src", "constants.js"),
        join(root, "src", "constants.ts"),
        join(root, "src", "constants.js"),
      ]);
    });
  }

  private getOpencodeRuntimeDirs(): Array<string> {
    const home = homedir();
    const configHome = process.env["XDG_CONFIG_HOME"] || join(home, ".config");
    const dataHome =
      process.env["XDG_DATA_HOME"] || join(home, ".local", "share");
    const cacheHome = process.env["XDG_CACHE_HOME"] || join(home, ".cache");

    return Array.from(
      new Set([
        join(configHome, "opencode"),
        join(dataHome, "opencode"),
        join(cacheHome, "opencode"),
      ]),
    );
  }

  private getConfiguredModelIds(): Array<string> | "all" {
    const configured = this.opt.custom?.google_antigravity?.models;

    if (configured === "all") {
      return "all";
    }

    if (Array.isArray(configured)) {
      const modelIds = configured.filter(
        (value): value is string => typeof value === "string" && !!value.trim(),
      );

      if (modelIds.length) {
        return modelIds;
      }
    }

    return Object.keys(GOOGLE_MODEL_KEYS);
  }

  private getModelConfig(modelId: string): ModelConfig {
    const known = GOOGLE_MODEL_KEYS[modelId as KnownGoogleModelId];

    return (
      known ?? {
        display: this.formatModelDisplay(modelId),
        keys: [modelId],
      }
    );
  }

  private getKnownModelDisplay(key: string): string {
    for (const [modelId, config] of Object.entries(GOOGLE_MODEL_KEYS)) {
      if (config.keys.includes(key)) {
        return config.display;
      }

      if (modelId === key) {
        return config.display;
      }
    }

    return this.formatModelDisplay(key);
  }

  private formatModelDisplay(modelId: string): string {
    return modelId
      .split(/[-_.\s]+/u)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }

  private getProjectId(account: AntigravityAccount): string | undefined {
    return (
      account.projectId?.trim() ||
      account.projectID?.trim() ||
      account.managedProjectId?.trim() ||
      undefined
    );
  }

  private normalizeResetIso(value: unknown): string {
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) {
        return new Date(parsed).toISOString();
      }
    }

    return new Date().toISOString();
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private getString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }

  private getNumber(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    }

    return undefined;
  }

  private async mapWithConcurrency<T, R>(params: {
    items: Array<T>;
    concurrency: number;
    fn: (item: T, index: number) => Promise<R>;
  }): Promise<Array<R>> {
    const results = new Array<R>(params.items.length);
    let nextIndex = 0;
    const workerCount = Math.min(
      Math.max(1, Math.trunc(params.concurrency)),
      params.items.length,
    );
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= params.items.length) {
          return;
        }

        results[index] = await params.fn(params.items[index] as T, index);
      }
    });

    await Promise.all(workers);
    return results;
  }
}
