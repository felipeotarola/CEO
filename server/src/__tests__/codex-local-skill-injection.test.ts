import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureCodexSkillsInjected } from "@paperclipai/adapter-codex-local/server";

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function createSkillDir(root: string, name: string) {
  await fs.mkdir(path.join(root, name), { recursive: true });
}

describe("codex local adapter skill injection", () => {
  const cleanupDirs = new Set<string>();

  afterEach(async () => {
    await Promise.all(Array.from(cleanupDirs).map((dir) => fs.rm(dir, { recursive: true, force: true })));
    cleanupDirs.clear();
  });

  it("copies skills when linking is blocked", async () => {
    const skillsDir = await makeTempDir("paperclip-codex-skills-src-");
    const skillsHome = await makeTempDir("paperclip-codex-skills-home-");
    cleanupDirs.add(skillsDir);
    cleanupDirs.add(skillsHome);

    await createSkillDir(skillsDir, "paperclip");
    await fs.writeFile(path.join(skillsDir, "paperclip", "SKILL.md"), "# Paperclip\n", "utf8");

    const logs: string[] = [];
    await ensureCodexSkillsInjected(
      async (_stream, chunk) => {
        logs.push(chunk);
      },
      {
        skillsDir,
        skillsHome,
        linkSkill: async () => {
          const err = new Error("operation not permitted") as NodeJS.ErrnoException;
          err.code = "EPERM";
          throw err;
        },
      },
    );

    expect(await fs.readFile(path.join(skillsHome, "paperclip", "SKILL.md"), "utf8")).toBe("# Paperclip\n");
    expect(logs.some((line) => line.includes('Copied Codex skill "paperclip"'))).toBe(true);
  });

  it("preserves existing skill targets", async () => {
    const skillsDir = await makeTempDir("paperclip-codex-preserve-src-");
    const skillsHome = await makeTempDir("paperclip-codex-preserve-home-");
    cleanupDirs.add(skillsDir);
    cleanupDirs.add(skillsHome);

    await createSkillDir(skillsDir, "paperclip");

    const existingTarget = path.join(skillsHome, "paperclip");
    await fs.mkdir(existingTarget, { recursive: true });
    await fs.writeFile(path.join(existingTarget, "keep.txt"), "keep", "utf8");

    await ensureCodexSkillsInjected(async () => {}, { skillsDir, skillsHome });

    expect(await fs.readFile(path.join(existingTarget, "keep.txt"), "utf8")).toBe("keep");
  });
});
