import { describe, expect, test } from "bun:test";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { MemoStore } from "../src/server/memos";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { mcpAgents, writerId, writerNames } from "../src/server/mcp-agents";
import { type AgentProfile, CLAUDE_AGENT } from "../src/shared/types";

const known: AgentProfile[] = [
  { id: "default", name: "Mica", initial: "M", color: "#8FB8FF" },
  { id: "dev", name: "開発", initial: "開", color: "#E8A27C", aliases: ["tsumugi"] },
];

describe("MCP でつないだエージェントを一覧に足す", () => {
  test("書き手の名前 → id。エージェントでないもの（アプリ・GitHub・取り込み・変な名前）は除く", () => {
    expect(writerId("yomosugara")).toBe("yomosugara");
    expect(writerId("hermes/reki")).toBe("reki");
    for (const x of ["app", "me", "github", "kanban", "system", "oauth", CLAUDE_AGENT, "imported:todoist", "", "日本語", "a b"]) expect(writerId(x)).toBeNull();
  });

  test("一覧に無い書き手だけ足す（別名・大文字小文字・hermes/ 付きでも重複しない）。並びは名前順", () => {
    const got = mcpAgents(known, ["zeta", "yomosugara", "Default", "tsumugi", "hermes/yomosugara", "hermes/reki", "app"]);
    expect(got.map((p) => p.id)).toEqual(["reki", "yomosugara", "zeta"]);
    expect(got[0]).toMatchObject({ name: "reki", initial: "R", role: "MCP" });
    expect(known).toHaveLength(2); // 元の一覧は変えない
  });

  test("トークンの名前・タスクの作成者・メモの書き手から集める（取り消したトークンは除く）", () => {
    const st = new Store(":memory:");
    const tokens = new AgentTokenStore(st.db);
    tokens.create("yomosugara");
    const gone = tokens.create("old-agent");
    tokens.revoke(gone.id);
    new TaskStore(st.db).create({ title: "t" }, "reki", 1);
    new MemoStore(st.db).create({ title: "m" } as never, "hermes/acct2", 1);
    expect(writerNames(st.db).sort()).toEqual(["hermes/acct2", "reki", "yomosugara"]);
    expect(mcpAgents(known, writerNames(st.db)).map((p) => p.id)).toEqual(["acct2", "reki", "yomosugara"]);
  });

  test("表がまだ無いデータベースでも壊れない", () => {
    expect(writerNames(new Store(":memory:").db)).toEqual([]);
  });
});
