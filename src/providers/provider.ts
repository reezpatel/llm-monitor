import type { AuthContent, Cache, MonitorOptions } from "../core/type.js";
import { resolveSecret } from "../utils/resolver.js";

export type ProviderConfig = {
  id: string;
  alias: Array<string>;
  cacheTTL: number;
};

export type CollectionResult = {
  type: "hourly" | "5h" | "daily" | "weekly" | "monthly";
  group?: string;
  total: number;
  used: number;
  unit: "%" | "Tk";
  resetIso: string;
};

export abstract class Provider {
  auth?: AuthContent[string] | undefined;
  opt: MonitorOptions;
  cache: Cache;

  constructor(opt: MonitorOptions, cache: Cache) {
    this.opt = opt;
    this.cache = cache;
  }

  init(auth: AuthContent[string] | undefined): Promise<void> {
    this.auth = auth;
    return Promise.resolve();
  }

  isAvailable(): Promise<{ available: boolean; reasons?: Array<string> }> {
    const reasons: Array<string> = [];

    if (!this.auth) reasons.push("Provider is not configured");

    return Promise.resolve({ available: !reasons.length, reasons });
  }

  protected getSecretValue(secret: string) {
    return resolveSecret(secret);
  }

  protected async fetchTextWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await fetch(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  protected sanitizeErrorMessage(text: string, maxLength = 120): string {
    const sanitized = text
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    return (sanitized || "unknown").slice(0, maxLength);
  }

  get config(): ProviderConfig {
    return (this.constructor as typeof Provider).config;
  }

  static get config(): ProviderConfig {
    return {
      id: "",
      alias: [],
      cacheTTL: 0,
    };
  }
  abstract collect(): Promise<Array<CollectionResult>>;
}
