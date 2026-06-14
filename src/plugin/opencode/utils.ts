import { createOpencodeClient } from "@opencode-ai/sdk";

const PLUGIN_NAME = "opencode-monitor";

let client: ReturnType<typeof createOpencodeClient>;

const withClient = (c: ReturnType<typeof createOpencodeClient>) => {
  client = c;
};

const getClient = () => {
  return client;
};

const log = async (
  level: "info" | "error" | "debug" | "warn",
  message: string,
  extra?: Record<string, unknown>,
) => {
  const body: {
    service: string;
    level: "info" | "error" | "debug" | "warn";
    message: string;
    extra?: Record<string, unknown>;
  } = {
    service: PLUGIN_NAME,
    level,
    message,
  };

  if (extra) {
    body.extra = extra;
  }

  return client?.app.log({
    body,
  });
};

const infoLog = async (message: string, extra?: Record<string, unknown>) => {
  return log("info", message, extra);
};

const errorLog = async (message: string, extra?: Record<string, unknown>) => {
  return log("error", message, extra);
};

const debugLog = async (message: string, extra?: Record<string, unknown>) => {
  return log("debug", message, extra);
};

const warnLog = async (message: string, extra?: Record<string, unknown>) => {
  return log("warn", message, extra);
};

export { withClient, getClient, infoLog, errorLog, debugLog, warnLog };
