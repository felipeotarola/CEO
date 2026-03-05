import { spawn, type ChildProcess } from "node:child_process";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";

export interface RunProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

interface RunningProcess {
  child: ChildProcess;
  graceSec: number;
}

export const runningProcesses = new Map<string, RunningProcess>();
export const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
export const MAX_EXCERPT_BYTES = 32 * 1024;
const SENSITIVE_ENV_KEY = /(key|token|secret|password|passwd|authorization|cookie)/i;
const WINDOWS_BATCH_EXTENSIONS = new Set([".cmd", ".bat"]);

export function parseObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

export function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

export function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function parseJson(value: string): Record<string, unknown> | null {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function appendWithCap(prev: string, chunk: string, cap = MAX_CAPTURE_BYTES) {
  const combined = prev + chunk;
  return combined.length > cap ? combined.slice(combined.length - cap) : combined;
}

export function resolvePathValue(obj: Record<string, unknown>, dottedPath: string) {
  const parts = dottedPath.split(".");
  let cursor: unknown = obj;

  for (const part of parts) {
    if (typeof cursor !== "object" || cursor === null || Array.isArray(cursor)) {
      return "";
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }

  if (cursor === null || cursor === undefined) return "";
  if (typeof cursor === "string") return cursor;
  if (typeof cursor === "number" || typeof cursor === "boolean") return String(cursor);

  try {
    return JSON.stringify(cursor);
  } catch {
    return "";
  }
}

export function renderTemplate(template: string, data: Record<string, unknown>) {
  return template.replace(/{{\s*([a-zA-Z0-9_.-]+)\s*}}/g, (_, path) => resolvePathValue(data, path));
}

export function redactEnvForLogs(env: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    redacted[key] = SENSITIVE_ENV_KEY.test(key) ? "***REDACTED***" : value;
  }
  return redacted;
}

export function buildPaperclipEnv(agent: { id: string; companyId: string }): Record<string, string> {
  const resolveHostForUrl = (rawHost: string): string => {
    const host = rawHost.trim();
    if (!host || host === "0.0.0.0" || host === "::") return "localhost";
    if (host.includes(":") && !host.startsWith("[") && !host.endsWith("]")) return `[${host}]`;
    return host;
  };
  const vars: Record<string, string> = {
    PAPERCLIP_AGENT_ID: agent.id,
    PAPERCLIP_COMPANY_ID: agent.companyId,
  };
  const runtimeHost = resolveHostForUrl(
    process.env.PAPERCLIP_LISTEN_HOST ?? process.env.HOST ?? "localhost",
  );
  const runtimePort = process.env.PAPERCLIP_LISTEN_PORT ?? process.env.PORT ?? "3100";
  const apiUrl = process.env.PAPERCLIP_API_URL ?? `http://${runtimeHost}:${runtimePort}`;
  vars.PAPERCLIP_API_URL = apiUrl;
  return vars;
}

export function defaultPathForPlatform() {
  if (process.platform === "win32") {
    return "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem";
  }
  return "/usr/local/bin:/opt/homebrew/bin:/usr/local/sbin:/usr/bin:/bin:/usr/sbin:/sbin";
}

export function ensurePathInEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (typeof env.PATH === "string" && env.PATH.length > 0) return env;
  if (typeof env.Path === "string" && env.Path.length > 0) return env;
  return { ...env, PATH: defaultPathForPlatform() };
}

function commandHasPathSeparator(command: string): boolean {
  return command.includes("/") || command.includes("\\");
}

function splitPathEntries(env: NodeJS.ProcessEnv): string[] {
  const pathValue = env.PATH ?? env.Path ?? "";
  const delimiter = process.platform === "win32" ? ";" : ":";
  return pathValue.split(delimiter).filter(Boolean);
}

function windowsPathExts(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== "win32") return [""];
  const pathext = env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";
  return pathext
    .split(";")
    .map((ext) => ext.trim())
    .filter(Boolean);
}

function isWindowsBatchFile(filePath: string): boolean {
  return WINDOWS_BATCH_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function sanitizeEnvForSpawn(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (key.includes("\u0000") || value.includes("\u0000")) continue;
    if (process.platform === "win32" && key.startsWith("=")) continue;
    safeEnv[key] = value;
  }
  return safeEnv;
}

async function resolveCommandPath(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (commandHasPathSeparator(command)) {
    const absolute = path.isAbsolute(command) ? command : path.resolve(cwd, command);
    try {
      await fs.access(absolute, fsConstants.X_OK);
      return absolute;
    } catch {
      return null;
    }
  }

  const dirs = splitPathEntries(env);
  const windowsExt = windowsPathExts(env);
  const commandExt = process.platform === "win32" ? path.extname(command) : "";

  for (const dir of dirs) {
    const baseCandidate = path.join(dir, command);
    try {
      await fs.access(baseCandidate, fsConstants.X_OK);
      return baseCandidate;
    } catch {
      // continue scanning PATH
    }

    if (commandExt.length > 0) continue;

    for (const ext of windowsExt) {
      const candidate = path.join(dir, process.platform === "win32" ? `${command}${ext}` : command);
      try {
        await fs.access(candidate, fsConstants.X_OK);
        return candidate;
      } catch {
        // continue scanning PATH
      }
    }
  }

  return null;
}

async function hasNodeShebang(filePath: string): Promise<boolean> {
  try {
    const fileContents = await fs.readFile(filePath, "utf8");
    const firstLine = fileContents.split(/\r?\n/, 1)[0] ?? "";
    const shebang = firstLine.match(/^#!\s*(?:\/usr\/bin\/env\s+)?([^\s]+)/);
    if (!shebang) return false;
    const interpreter = path.basename(shebang[1] ?? "").toLowerCase();
    return interpreter === "node" || interpreter === "node.exe";
  } catch {
    return false;
  }
}

export async function ensureAbsoluteDirectory(
  cwd: string,
  opts: { createIfMissing?: boolean } = {},
) {
  if (!path.isAbsolute(cwd)) {
    throw new Error(`Working directory must be an absolute path: "${cwd}"`);
  }

  const assertDirectory = async () => {
    const stats = await fs.stat(cwd);
    if (!stats.isDirectory()) {
      throw new Error(`Working directory is not a directory: "${cwd}"`);
    }
  };

  try {
    await assertDirectory();
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!opts.createIfMissing || code !== "ENOENT") {
      if (code === "ENOENT") {
        throw new Error(`Working directory does not exist: "${cwd}"`);
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  try {
    await fs.mkdir(cwd, { recursive: true });
    await assertDirectory();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not create working directory "${cwd}": ${reason}`);
  }
}

export async function ensureCommandResolvable(command: string, cwd: string, env: NodeJS.ProcessEnv) {
  const resolved = await resolveCommandPath(command, cwd, env);
  if (resolved) return;

  if (commandHasPathSeparator(command)) {
    const absolute = path.isAbsolute(command) ? command : path.resolve(cwd, command);
    throw new Error(`Command is not executable: "${command}" (resolved: "${absolute}")`);
  }

  throw new Error(`Command not found in PATH: "${command}"`);
}

export async function runChildProcess(
  runId: string,
  command: string,
  args: string[],
  opts: {
    cwd: string;
    env: Record<string, string>;
    timeoutSec: number;
    graceSec: number;
    onLog: (stream: "stdout" | "stderr", chunk: string) => Promise<void>;
    onLogError?: (err: unknown, runId: string, message: string) => void;
    stdin?: string;
  },
): Promise<RunProcessResult> {
  const onLogError = opts.onLogError ?? ((err, id, msg) => console.warn({ err, runId: id }, msg));
  const mergedEnv = sanitizeEnvForSpawn(ensurePathInEnv({ ...process.env, ...opts.env }));
  const resolvedCommand = await resolveCommandPath(command, opts.cwd, mergedEnv);

  let initialCommand = command;
  let initialArgs = args;
  let initialShell = false;

  if (process.platform === "win32" && resolvedCommand) {
    if (isWindowsBatchFile(resolvedCommand)) {
      initialCommand = resolvedCommand;
      initialShell = true;
    } else if (await hasNodeShebang(resolvedCommand)) {
      initialCommand = process.execPath;
      initialArgs = [resolvedCommand, ...args];
    }
  }

  return new Promise<RunProcessResult>((resolve, reject) => {
    const startProcess = (
      spawnCommand: string,
      spawnArgs: string[],
      useShell: boolean,
      allowShellRetry: boolean,
    ) => {
      let child: ChildProcess;
      try {
        child = spawn(spawnCommand, spawnArgs, {
          cwd: opts.cwd,
          env: mergedEnv,
          shell: useShell,
          stdio: [opts.stdin != null ? "pipe" : "ignore", "pipe", "pipe"],
        });
      } catch (err) {
        const spawnErr = err as NodeJS.ErrnoException;
        const canRetryWithShell =
          allowShellRetry &&
          process.platform === "win32" &&
          !useShell &&
          !commandHasPathSeparator(command) &&
          (spawnErr.code === "ENOENT" || spawnErr.code === "EINVAL");
        if (canRetryWithShell) {
          startProcess(command, args, true, false);
          return;
        }
        const pathValue = mergedEnv.PATH ?? mergedEnv.Path ?? "";
        const msg =
          spawnErr.code === "ENOENT"
            ? `Failed to start command "${command}" in "${opts.cwd}". Verify adapter command, working directory, and PATH (${pathValue}).`
            : `Failed to start command "${command}" in "${opts.cwd}": ${spawnErr.message}`;
        reject(new Error(msg));
        return;
      }

      if (opts.stdin != null && child.stdin) {
        child.stdin.write(opts.stdin);
        child.stdin.end();
      }

      runningProcesses.set(runId, { child, graceSec: opts.graceSec });

      let timedOut = false;
      let stdout = "";
      let stderr = "";
      let logChain: Promise<void> = Promise.resolve();

      const timeout =
        opts.timeoutSec > 0
          ? setTimeout(() => {
              timedOut = true;
              child.kill("SIGTERM");
              setTimeout(() => {
                if (!child.killed) {
                  child.kill("SIGKILL");
                }
              }, Math.max(1, opts.graceSec) * 1000);
            }, opts.timeoutSec * 1000)
          : null;

      child.stdout?.on("data", (chunk) => {
        const text = String(chunk);
        stdout = appendWithCap(stdout, text);
        logChain = logChain
          .then(() => opts.onLog("stdout", text))
          .catch((err) => onLogError(err, runId, "failed to append stdout log chunk"));
      });

      child.stderr?.on("data", (chunk) => {
        const text = String(chunk);
        stderr = appendWithCap(stderr, text);
        logChain = logChain
          .then(() => opts.onLog("stderr", text))
          .catch((err) => onLogError(err, runId, "failed to append stderr log chunk"));
      });

      child.on("error", (err) => {
        if (timeout) clearTimeout(timeout);
        runningProcesses.delete(runId);
        const errno = (err as NodeJS.ErrnoException).code;
        const canRetryWithShell =
          allowShellRetry &&
          process.platform === "win32" &&
          !useShell &&
          !commandHasPathSeparator(command) &&
          (errno === "ENOENT" || errno === "EINVAL");
        if (canRetryWithShell) {
          startProcess(command, args, true, false);
          return;
        }
        const pathValue = mergedEnv.PATH ?? mergedEnv.Path ?? "";
        const msg =
          errno === "ENOENT"
            ? `Failed to start command "${command}" in "${opts.cwd}". Verify adapter command, working directory, and PATH (${pathValue}).`
            : `Failed to start command "${command}" in "${opts.cwd}": ${err.message}`;
        reject(new Error(msg));
      });

      child.on("close", (code, signal) => {
        if (timeout) clearTimeout(timeout);
        runningProcesses.delete(runId);
        void logChain.finally(() => {
          resolve({
            exitCode: code,
            signal,
            timedOut,
            stdout,
            stderr,
          });
        });
      });
    };

    startProcess(initialCommand, initialArgs, initialShell, true);
  });
}
