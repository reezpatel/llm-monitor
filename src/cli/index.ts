#!/usr/bin/env node

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Command } from "commander";

import { LLMMonitor } from "../core/index.js";
import type { MonitorOptions } from "../core/type.js";
import { handleInfoCommand } from "./info-command.js";
import { handleQuotaCommand } from "./quota-command.js";
import { handleTrendCommand } from "./trend-command.js";
import {
  startOfDay,
  endOfDay,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
} from "date-fns";

export type LoadedMonitorOptions = {
  path: string;
  options: MonitorOptions;
};

const CONFIG_ENV_KEYS = ["LLM_MONITOR_CONFIG"] as const;

export const OPTIONS_FILE_CANDIDATES = [
  ...CONFIG_ENV_KEYS.map((key) => process.env[key]).filter(
    (path): path is string =>
      typeof path === "string" && path.trim().length > 0,
  ),
  join(homedir(), ".config", "llm-monitor", "config.json"),
  join(homedir(), ".config", "opencode", "llm-monitor.json"),
];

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

async function createProgram(): Promise<Command> {
  const program = new Command();

  const loaded = await loadMonitorOptions();
  const core = new LLMMonitor();
  await core.init(loaded.options);

  program
    .name("llm-monitor")
    .description("CLI for monitoring LLM usage and quotas");

  program
    .command("info")
    .description("Display provider information")
    .option("-p, --provider <id>", "Provider ID to query")
    .action(async (options: { provider?: string }) => {
      await handleInfoCommand({ core, providerId: options.provider });
    });

  program
    .command("quota")
    .description("Display quota information")
    .option("-p, --provider <id>", "Provider ID to query")
    .option("--no-cache", "Bypass cache, only apply to --fetch")
    .option("--fetch", "Fetch quota information from the provider")
    .option(
      "-d, --display <type>",
      "Display type: left (remaining) or consumed",
      "left",
    )
    .action(
      async (options: {
        provider?: string;
        cache: boolean;
        fetch: boolean;
        display: "left" | "consumed";
      }) => {
        await handleQuotaCommand({
          core,
          providerId: options.provider,
          cache: options.cache,
          fetch: options.fetch,
          tui: { display_type: options.display },
        });
      },
    );

  program
    .command("trend")
    .description("Display usage trends")
    .argument("<period>", "Trend period: daily, weekly, or monthly")
    .option("-m, --model", "Add model aggregation")
    .action(async (period: string, options: { model?: boolean }) => {
      if (period !== "daily" && period !== "weekly" && period !== "monthly") {
        throw new Error(
          `Invalid trend period: ${period}. Expected daily, weekly, or monthly`,
        );
      }

      let range: [Date, Date] = [new Date(), new Date()];

      switch (period) {
        case "daily": {
          range = [startOfDay(new Date()), endOfDay(new Date())];
        }
        case "weekly": {
          range = [startOfWeek(new Date()), endOfWeek(new Date())];
        }
        case "monthly": {
          range = [startOfMonth(new Date()), endOfMonth(new Date())];
        }
      }

      await handleTrendCommand({
        core,
        model: options.model,
        from: range[0],
        to: range[1],
      });
    });

  return program;
}

export async function run(argv = process.argv): Promise<void> {
  const program = await createProgram();
  await program.parseAsync(argv);
}

const entryPointUrl = process.argv[1]
  ? pathToFileURL(process.argv[1]).href
  : "";
if (import.meta.url === entryPointUrl) {
  run().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  });
}
