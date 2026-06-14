import { LLMMonitor } from "../core/index.js";
import { homedir } from "node:os";
import type { MonitorOptions } from "../core/type.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";

const CONFIG_ENV_KEYS = ["LLM_MONITOR_CONFIG"] as const;

export const OPTIONS_FILE_CANDIDATES = [
  ...CONFIG_ENV_KEYS.map((key) => process.env[key]).filter(
    (path): path is string =>
      typeof path === "string" && path.trim().length > 0,
  ),
];

export type LoadedMonitorOptions = {
  path: string;
  options: MonitorOptions;
};

function normalizeCandidatePath(path: string): string {
  return resolve(path.replace(/^~(?=$|\/)/u, homedir()));
}

async function readJsonFile(path: string): Promise<unknown> {
  const content = await readFile(path, "utf8");
  return JSON.parse(content) as unknown;
}

function assertMonitorOptions(
  value: unknown,
  path: string,
): asserts value is MonitorOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Options file ${path} must contain a JSON object`);
  }

  const role = (value as { role?: unknown }).role;
  if (role !== "api_server" && role !== "client" && role !== "local") {
    throw new Error(
      `Options file ${path} must set role to api_server, client, or local`,
    );
  }
}

export async function loadMonitorOptions(
  candidates = OPTIONS_FILE_CANDIDATES,
): Promise<LoadedMonitorOptions> {
  const checked: string[] = [];

  for (const candidate of candidates) {
    const path = normalizeCandidatePath(candidate);
    checked.push(path);

    if (!existsSync(path)) {
      continue;
    }

    const options = await readJsonFile(path);
    assertMonitorOptions(options, path);
    return { path, options };
  }

  throw new Error(
    `No options file found. Checked:\n${checked.map((path) => `  ${path}`).join("\n")}`,
  );
}

const defaultMonitorOptions: MonitorOptions = {
  role: "api_server",

  api_server: {
    port: Number(process.env.PORT || "4444"),
    host: process.env.HOST || "0.0.0.0",
    token: "",
  },

  db: {
    path: process.env.DB_PATH || "",
  },
};

const init = async () => {
  const core = new LLMMonitor();
  const opt = await loadMonitorOptions();

  await core.init({
    ...defaultMonitorOptions,
    ...opt,
  });
};

init();
