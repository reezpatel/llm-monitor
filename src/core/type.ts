export type MonitorOptions = {
  role: "api_server" | "client" | "local";

  api_server?: Partial<{
    port: number;
    host: string;
    token: string;
  }>;

  db?: {
    path: string;
  };

  consumption?: {
    bucket: "daily" | "hourly";
  };

  client?: {
    api_server_url?: string;
    token?: string;
  };

  quota_collector?: {
    enabled?: boolean;
    auth_files?: Array<string>;
    cache_ttl?: number | "auto";
    providers?: Array<string> | "auto";
  };

  custom?: {
    [k: string]: Record<string, unknown>;
  };

  tui?: {
    display_type: "left" | "consumed";
  };
};

export type OAuthAuthProperty = {
  type: "oauth";
  refresh?: string;
  access?: string;
  expires?: number;
};

export type OAuthAuthPropertyWithAccount = OAuthAuthProperty & {
  accountId?: string;
};

export type ApiAuthAuthProperty = {
  type: "api";
  key?: string;
};

export type AuthContent = {
  [k: string]:
    | OAuthAuthProperty
    | OAuthAuthPropertyWithAccount
    | ApiAuthAuthProperty;
};

export type Cache = {
  get: <T>(key: string) => Promise<T | null>;
  set: <T>(key: string, ttl: number, value: T) => Promise<void>;
};

export type ConsumptionAggregate = {
  provider: string;
  model?: string;
  input_tokens: string | number | bigint;
  output_tokens: string | number | bigint;
  reasoning_tokens: string | number | bigint;
  cache_read_tokens: string | number | bigint;
  cache_write_tokens: string | number | bigint;
  cost: string | number | bigint;
  estimated_cost: string | number | bigint;
};
