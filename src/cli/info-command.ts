import type { LLMMonitor } from "../core/index.js";

export type InfoCommandOptions = {
  core: LLMMonitor;
  providerId?: string | undefined;
};

export const handleInfoCommand = async (options: InfoCommandOptions) => {
  const { core, providerId } = options;

  const info = core.quotaCollector?.info;

  const doc = `
# LLM Monitor - Summary

discovered_providers:
${info?.discoveredProviders?.map((p) => `- ${p}`).join("\n") ?? ""}

configured_providers:${info?.availability?.map((p) => `${printProviderInfo(p)}`).join("")}
`;

  console.log(doc);
};

const printProviderInfo = (p: {
  provider: string;
  availability?: { available: boolean; reasons?: string[] };
}) => {
  return `
- ${p.provider}:
  configured: true
  available: ${p.availability?.available ? "available" : "unavailable"}${
    !p.availability?.reasons?.length
      ? ""
      : `reasons: ${p.availability?.reasons?.map((r) => `\n    - ${r}`).join("")}`
  }
`;
};
