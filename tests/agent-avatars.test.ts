import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProfile } from "../src/shared/types";
import { hermesAvatarFile, syncAgentAvatars } from "../src/server/agent-avatars";

const home = mkdtempSync(join(tmpdir(), "iv-hermes-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const put = (rel: string, mtime: number) => {
  const p = join(home, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, "x");
  utimesSync(p, mtime, mtime);
};

describe("Hermes の顔を使う", () => {
  test("default は assets、ほかは profiles/<id>/assets から読む。変えると URL が変わる・消すと元に戻る", () => {
    const list: AgentProfile[] = [
      { id: "default", name: "A", initial: "ア", color: "#000" },
      { id: "reki", name: "R", initial: "レ", color: "#000", avatar: "/avatars/reki.svg" },
      { id: "cc", name: "C", initial: "開", color: "#000", runtime: "claude-code" },
    ];
    expect(syncAgentAvatars(list, home)).toBe(false);
    put("assets/avatar.png", 1000);
    put("profiles/reki/assets/avatar.webp", 2000);
    put("profiles/cc/assets/avatar.png", 3000);
    expect(syncAgentAvatars(list, home)).toBe(true);
    expect(list[0].avatar).toBe("/api/agent-avatar/default?v=1000000");
    expect(list[1].avatar).toBe("/api/agent-avatar/reki?v=2000000");
    expect(list[2].avatar).toBeUndefined(); // Claude Code は Hermes の顔ではない
    expect(syncAgentAvatars(list, home)).toBe(false);
    put("assets/avatar.png", 5000);
    expect(syncAgentAvatars(list, home)).toBe(true);
    expect(list[0].avatar).toBe("/api/agent-avatar/default?v=5000000");
    rmSync(join(home, "profiles/reki"), { recursive: true });
    expect(syncAgentAvatars(list, home)).toBe(true);
    expect(list[1].avatar).toBe("/avatars/reki.svg");
  });

  test("変な id・空の置き場は読まない", () => {
    expect(hermesAvatarFile(home, "../etc")).toBeNull();
    expect(hermesAvatarFile("", "default")).toBeNull();
  });
});
