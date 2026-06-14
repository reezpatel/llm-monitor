import fs from "fs";

export const resolveSecret = (value: string) => {
  if (value.startsWith("env:")) {
    value = process.env[value.slice(4)] as string;
  }

  if (value.startsWith("file:")) {
    value = fs.readFileSync(value.slice(5), "utf-8").trim();
  }

  if (!value) {
    return { found: false, value: "" };
  }

  return { found: true, value };
};
