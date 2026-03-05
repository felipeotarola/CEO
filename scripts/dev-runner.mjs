#!/usr/bin/env node
import { spawn } from "node:child_process";

const mode = process.argv[2] === "watch" ? "watch" : "dev";
const cliArgs = process.argv.slice(3);

function sanitizeEnvForSpawn(inputEnv) {
  const safeEnv = {};

  for (const [key, value] of Object.entries(inputEnv)) {
    if (typeof value !== "string") continue;
    if (key.includes("\u0000") || value.includes("\u0000")) continue;

    // Windows can expose pseudo env vars like "=C:" that cause spawn EINVAL.
    if (process.platform === "win32" && key.startsWith("=")) continue;

    safeEnv[key] = value;
  }

  return safeEnv;
}

const tailscaleAuthFlagNames = new Set([
  "--tailscale-auth",
  "--authenticated-private",
]);

let tailscaleAuth = false;
const forwardedArgs = [];

for (const arg of cliArgs) {
  if (tailscaleAuthFlagNames.has(arg)) {
    tailscaleAuth = true;
    continue;
  }
  forwardedArgs.push(arg);
}

if (process.env.npm_config_tailscale_auth === "true") {
  tailscaleAuth = true;
}
if (process.env.npm_config_authenticated_private === "true") {
  tailscaleAuth = true;
}

const env = sanitizeEnvForSpawn({
  ...process.env,
  PAPERCLIP_UI_DEV_MIDDLEWARE: "true",
});

if (tailscaleAuth) {
  env.PAPERCLIP_DEPLOYMENT_MODE = "authenticated";
  env.PAPERCLIP_DEPLOYMENT_EXPOSURE = "private";
  env.PAPERCLIP_AUTH_BASE_URL_MODE = "auto";
  env.HOST = "0.0.0.0";
  console.log("[paperclip] dev mode: authenticated/private (tailscale-friendly) on 0.0.0.0");
} else {
  console.log("[paperclip] dev mode: local_trusted (default)");
}

const serverScript = mode === "watch" ? "dev:watch" : "dev";
const child = spawn(
  "pnpm",
  ["--filter", "@paperclipai/server", serverScript, ...forwardedArgs],
  {
    stdio: "inherit",
    env,
    // .cmd resolution is unreliable with spawn(shell: false) on Windows/Node 22.
    shell: process.platform === "win32",
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});

