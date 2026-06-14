import type { QuotaTable } from "../core/db/types.js";

// ANSI color codes
const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

export type DisplayOptions = {
  displayType: "left" | "consumed";
};

const getProgressColor = (percentage: number, displayType: "left" | "consumed"): string => {
  // For "left" mode: high percentage (more left) is good (green)
  // For "consumed" mode: low percentage (less consumed) is good (green)
  const effectivePercentage = displayType === "left" ? 100 - percentage : percentage;
  if (effectivePercentage < 50) return colors.green;
  if (effectivePercentage < 80) return colors.yellow;
  return colors.red;
};

const formatTimeUntilReset = (resetAt: Date | null): string => {
  if (!resetAt) return "";

  const resetDate = new Date(resetAt);
  const now = new Date();
  const diff = resetDate.getTime() - now.getTime();

  if (diff <= 0) return "expired";

  const minutes = Math.floor(diff / (1000 * 60));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const months = Math.floor(days / 30);
  const years = Math.floor(days / 365);

  if (years > 0) return `${years}y`;
  if (months > 0) return `${months}mon`;
  if (days >= 7) return `${Math.floor(days / 7)}w`;
  if (days > 0) return `${days}d`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
};

const createProgressBar = (
  percentage: number,
  displayType: "left" | "consumed",
  width: number = 20,
): string => {
  const filled = Math.round((percentage / 100) * width);
  const empty = width - filled;
  const color = getProgressColor(percentage, displayType);

  const filledBar = "█".repeat(filled);
  const emptyBar = "░".repeat(empty);

  return `${color}${filledBar}${colors.gray}${emptyBar}${colors.reset}`;
};

type GroupedQuota = {
  group: string;
  provider: string;
  quotas: Array<{
    type: string;
    used: number;
    total: number;
    unit: string;
    resetAt: Date | null;
  }>;
};

const groupQuotas = (quotas: QuotaTable[]): GroupedQuota[] => {
  const grouped = new Map<string, GroupedQuota>();

  for (const quota of quotas) {
    const key = `${quota.provider}:${quota.group}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        group: quota.group,
        provider: quota.provider,
        quotas: [],
      });
    }
    grouped.get(key)!.quotas.push({
      type: quota.quota_type,
      used: quota.quota_used,
      total: quota.quota_total,
      unit: quota.unit,
      resetAt: quota.reset_at,
    });
  }

  return Array.from(grouped.values());
};

const formatQuotaType = (type: string): string => {
  const typeMap: Record<string, string> = {
    "5h": "5 Hour",
    hourly: "Hourly",
    daily: "Daily",
    weekly: "Weekly",
    monthly: "Monthly",
  };
  return typeMap[type] || type;
};

export const displayQuotaProgressBars = (
  quotas: QuotaTable[],
  options: DisplayOptions = { displayType: "left" },
): void => {
  const { displayType } = options;

  if (!quotas || quotas.length === 0) {
    console.log(`${colors.dim}No quota data available${colors.reset}`);
    return;
  }

  const groups = groupQuotas(quotas);
  const headerLabel = displayType === "left" ? "QUOTA REMAINING" : "QUOTA CONSUMED";

  console.log("");
  console.log(
    `${colors.bold}${colors.cyan}══════════════════════════════════${colors.reset}`,
  );
  console.log(
    `${colors.bold}${colors.cyan}        ${headerLabel}        ${colors.reset}`,
  );
  console.log(
    `${colors.bold}${colors.cyan}══════════════════════════════════${colors.reset}`,
  );

  const maxGroupWidth = 28;

  for (const group of groups) {
    console.log("");
    const groupLabel = group.group.length > maxGroupWidth
      ? group.group.slice(0, maxGroupWidth - 1) + "…"
      : group.group;
    console.log(`${colors.bold}${colors.blue}┌─ ${groupLabel}${colors.reset}`);

    // Sort quotas by type priority
    const typePriority = ["5h", "hourly", "daily", "weekly", "monthly"];
    const sortedQuotas = [...group.quotas].sort((a, b) => {
      const aIndex = typePriority.indexOf(a.type);
      const bIndex = typePriority.indexOf(b.type);
      return (
        (aIndex === -1 ? 999 : aIndex) - (bIndex === -1 ? 999 : bIndex)
      );
    });

    for (let i = 0; i < sortedQuotas.length; i++) {
      const quota = sortedQuotas[i]!;
      const isLast = i === sortedQuotas.length - 1;
      const prefix = isLast ? "└" : "├";
      const continuePrefix = isLast ? " " : "│";

      const consumedPercentage =
        quota.total > 0 ? (quota.used / quota.total) * 100 : 0;
      const leftPercentage = 100 - consumedPercentage;

      // Display percentage based on mode
      const displayPercentage = displayType === "left" ? leftPercentage : consumedPercentage;
      const progressBar = createProgressBar(displayPercentage, displayType);
      const resetTime = formatTimeUntilReset(quota.resetAt);

      const typeLabel = formatQuotaType(quota.type);
      const percentStr = `${Math.round(displayPercentage)}%`;
      const modeLabel = displayType === "left" ? "Left" : "Used";

      const resetInfo = resetTime
        ? resetTime === "expired"
          ? `${colors.red}expired${colors.reset}`
          : `${colors.dim}${resetTime}${colors.reset}`
        : "";

      // Line 1: Type label (left) and reset time (right) - space between
      const line1Width = 30;
      const resetTimeDisplay = resetTime === "expired" ? "" : resetTime;
      const resetTimePadded = resetTimeDisplay.padStart(3);
      const paddingLen = Math.max(1, line1Width - typeLabel.length - 3);
      const line1Padding = " ".repeat(paddingLen);

      const resetInfoPadded = resetTimeDisplay
        ? `${colors.dim}${resetTimePadded}${colors.reset}`
        : "   ";

      console.log(
        `${colors.blue}${prefix}─${colors.reset} ${colors.bold}${typeLabel}${colors.reset}${line1Padding}${resetInfoPadded}`,
      );

      // Line 2: Progress bar and percentage
      console.log(
        `${colors.blue}${continuePrefix}${colors.reset}  ${progressBar} ${percentStr} ${modeLabel}`,
      );
    }
  }

  console.log("");
  console.log(
    `${colors.dim}Last updated: ${new Date().toLocaleTimeString()}${colors.reset}`,
  );
  console.log("");
};
