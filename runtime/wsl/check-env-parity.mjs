#!/usr/bin/env node
// docker image inspect --format '{{json .Config}}' IMAGE | node check-env-parity.mjs runtime.env
// Fails when the image sets an environment variable or working directory that the WSL units would not.
import { readFileSync } from "node:fs";

// Version labels of the Node base image; nothing reads them.
export const IGNORED = ["NODE_VERSION", "YARN_VERSION"];

export function parseEnvFile(text) {
  return new Map(text.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

export function envDifferences(imageEnv, file) {
  return imageEnv.flatMap((entry) => {
    const name = entry.slice(0, entry.indexOf("="));
    const value = entry.slice(entry.indexOf("=") + 1);
    return IGNORED.includes(name) || file.get(name) === value ? [] : [`${name}: image has ${value}, env file has ${file.get(name) ?? "nothing"}`];
  });
}

if (process.argv[1]?.endsWith("check-env-parity.mjs")) {
  const config = JSON.parse(readFileSync(0, "utf8"));
  const problems = envDifferences(config.Env ?? [], parseEnvFile(readFileSync(process.argv[2], "utf8")));
  if (config.WorkingDir !== "/app") problems.push(`WorkingDir is ${config.WorkingDir}; floq-runtime.service uses /app`);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`environment parity ok (${config.Env.length} image variables)`);
}
