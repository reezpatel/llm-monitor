export interface Database {
  consumption: ConsumptionTable;
  quotaTable: QuotaTable;
  store: StoreTable;
  pricing: PricingTable;
}

export type StoreTable = {
  key: string;
  value: string;
  created_at: Date;
  expires_at: Date;
};

export type ConsumptionTable = {
  provider: string;
  model: string;

  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;

  time: number;
  cost: number;

  estimated_cost: number;
};

export type PricingTable = {
  provider: string;
  model: string;

  input_token_count: number;
  input_token_price: number;

  output_token_count: number;
  output_token_price: number;

  cache_reed_token_count: number;
  cache_read_token_price: number;

  cache_write_token_count: number;
  cache_write_token_price: number;
};

export type QuotaTable = {
  provider: string;
  quota_type: string;
  group: string;
  quota_total: number;
  quota_used: number;
  unit: string;
  captured_at: Date;
  reset_at: Date | null;
};
