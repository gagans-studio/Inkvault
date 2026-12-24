import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { AgentProfiles } from "../src/server/agent-profiles";
import { Hub } from "../src/server/hub";
import { MemoStore } from "../src/server/memos";
import { AgentOps } from "../src/server/agent-ops";
import { TOOLS } from "../src/server/routes/mcp";
import { Store } from "../src/server/store";

// 1x1 の PNG / JPEG / GIF（GIF は受け付けない）
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]).toString("base64");
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "binary").toString("base64");

function setup() {
  const st = new Store(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "ap-"));
  let changed = 0;
  const profiles = new AgentProfiles(st.db, dir, () => changed++);
  return { st, dir, profiles, changed: () => changed };
}

describe("エージェントが自分のプロフィールを付ける（MCP の profile_set）", () => {
  test("MCP のツールとして出ている", () => {
    expect(TOOLS.find((t) => t.name === "profile_set")?.op).toBe("profile.set");
    expect(TOOLS.find((t) => t.name === "profile_get")?.op).toBe("profile.get");
  });

  test("表示名・役割・色・顔を付けて、読める。渡した項目だけ変わり、null で外せる", () => {
    const { profiles, dir } = setup();
    expect(profiles.run("get", {}, "yomosugara")).toEqual({ id: "yomosugara" });
    const r = profiles.run("set", { name: " よもすがら ", role: "調べもの", color: "#7BC47F", avatar: PNG }, "yomosugara") as { avatar: string; name: string };
    expect(r.name).toBe("よもすがら");
    expect(r.avatar).toMatch(/^\/api\/avatars\/agent-yomosugara-\d+\.png$/);
    expect(existsSync(join(dir, r.avatar.split("/").pop()!))).toBe(true);
    profiles.run("set", { role: null }, "yomosugara");
    const got = profiles.run("get", {}, "yomosugara") as Record<string, string>;
    expect(got).toMatchObject({ name: "よもすがら", color: "#7BC47F" });
    expect(got.role).toBeUndefined();
  });

  test("顔を替えると古い画像のファイルは消える。null で外すと画像も消える", () => {
    const { profiles, dir } = setup();
    profiles.run("set", { avatar: PNG }, "reki");
    const first = readdirSync(dir);
    expect(first).toHaveLength(1);
    profiles.run("set", { avatar: `data:image/jpeg;base64,${JPG}` }, "reki");
    const second = readdirSync(dir);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatch(/\.jpg$/);
    profiles.run("set", { avatar: null }, "reki");
    expect(readdirSync(dir)).toHaveLength(0);
  });

  test("だめなものは断る: 色の形・GIF/SVG・base64 でないもの・大きすぎる画像・エージェントでない名前", () => {
    const { profiles, dir } = setup();
    expect(() => profiles.run("set", { color: "red" }, "reki")).toThrow("#RRGGBB");
    expect(() => profiles.run("set", { avatar: GIF }, "reki")).toThrow("PNG・JPEG・WebP");
    expect(() => profiles.run("set", { avatar: Buffer.from("<svg/>").toString("base64") }, "reki")).toThrow("PNG・JPEG・WebP");
    expect(() => profiles.run("set", { avatar: "not base64!!" }, "reki")).toThrow("base64");
    expect(() => profiles.run("set", { avatar: Buffer.alloc(3 * 1024 * 1024, 1).toString("base64") }, "reki")).toThrow("2MB");
    expect(() => profiles.run("set", { name: 5 }, "reki")).toThrow("文字列");
    for (const who of ["app", "github", "imported:x", ""]) expect(() => profiles.run("set", { name: "x" }, who)).toThrow();
    expect(profiles.run("get", {}, "reki")).toEqual({ id: "reki" });
    expect(readdirSync(dir)).toHaveLength(0);
  });

  test("自分の分だけ。hermes/ 付きの書き手は後ろの名前の分。大文字小文字は同じ人", () => {
    const { profiles } = setup();
    profiles.run("set", { name: "リツ" }, "hermes/acct");
    expect((profiles.run("get", {}, "Acct") as { name: string }).name).toBe("リツ");
    expect((profiles.run("get", {}, "reki") as { name?: string }).name).toBeUndefined();
  });

  test("AgentOps.run（MCP の入口）から呼べ、変わったら画面に知らせる", () => {
    const { st, profiles, changed } = setup();
    const spool = new AgentOps(new MemoStore(st.db), null, () => {}, null, profiles);
    spool.run("profile.set", { name: "レキ" }, "reki");
    expect(changed()).toBe(1);
    expect((spool.run("profile.get", {}, "reki") as { name: string }).name).toBe("レキ");
  });

  test("一覧（Hub）: トークンのあるエージェントだけが出る。プロフィールの名前・役割・色・顔が重なる。取り消すと消える", () => {
    const { st, profiles } = setup();
    const tokens = new AgentTokenStore(st.db);
    const hub = new Hub({} as never, st, null);
    hub.setProfiles(profiles);
    tokens.create("default");
    const y = tokens.create("yomosugara");
    profiles.run("set", { name: "よもすがら", color: "#7BC47F", avatar: PNG }, "yomosugara");
    profiles.run("set", { role: "秘書" }, "default");
    profiles.run("set", { name: "トークンの無い人" }, "ghost"); // トークンが無ければ一覧には出ない
    let a = hub.agents();
    expect(a.map((p) => p.id)).toEqual(["default", "yomosugara"]);
    expect(a[0]).toMatchObject({ name: "default", role: "秘書" });
    expect(a[1]).toMatchObject({ name: "よもすがら", initial: "よ", color: "#7BC47F", role: "MCP" });
    expect(a[1].avatar).toMatch(/^\/api\/avatars\/agent-yomosugara-/);
    tokens.revoke(y.id);
    (hub as unknown as { mcpCache: null }).mcpCache = null; // 5 秒の覚えを捨てる
    a = hub.agents();
    expect(a.map((p) => p.id)).toEqual(["default"]);
  });
});
