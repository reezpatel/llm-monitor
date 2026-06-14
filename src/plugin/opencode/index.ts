import type { Plugin } from "@opencode-ai/plugin";
import { infoLog, withClient } from "./utils.js";
import { LLMMonitor } from "../../core/index.js";
import type { MonitorOptions } from "../../core/type.js";
import fs from "fs";

const OPENCODE_AUTH_PATHS = [".local/share/opencode/auth.json"];

const defaultOptions: MonitorOptions = {
  role: "local",
  quota_collector: {
    enabled: true,
    auth_files: OPENCODE_AUTH_PATHS,
    providers: "auto",
  },
};

export const OpencodeMonitorPlugin: Plugin = async ({
  project,
  client,
  $,
  directory,
  worktree,
}) => {
  withClient(client);
  const core = new LLMMonitor();

  const path = await client.path.get();

  if (!path.data) {
    throw new Error(`path not found ${path.error}`);
  }

  const configDir = path.data.config;

  const optionsFile = `${configDir}/llm-monitor.json`;

  if (fs.existsSync(optionsFile)) {
    const content = fs.readFileSync(optionsFile, "utf8");
    const parsed = JSON.parse(content);
    await core.init(parsed);
    await infoLog(`plugin initialized with options from file ${optionsFile}!`);
  } else {
    await core.init(defaultOptions);
    await infoLog("plugin initialized with defaultOptions!");
  }

  return {
    event: async ({ event }) => {
      switch (event.type) {
        case "message.updated": {
          if (event.properties.info.role === "assistant") {
            const info = event.properties.info;

            await core.repo?.consumption.upsert({
              provider: info.providerID,
              model: info.modelID,

              input_tokens: info.tokens.input,
              output_tokens: info.tokens.output,
              reasoning_tokens: info.tokens.reasoning,
              cache_read_tokens: info.tokens.cache.read,
              cache_write_tokens: info.tokens.cache.write,

              cost: info.cost,

              recorded_at: new Date(),
            });
          }
        }
      }
    },
  };
};
