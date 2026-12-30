import { describe, expect, test } from "bun:test";
import { ServiceStatus } from "../src/server/service-status";
import { buildEntries } from "../src/web/status-hub";

describe("つなぎ先の様子", () => {
  test("設定が無いものは off、設定があって未確認なら wait、成功・失敗で ok・error。成功すれば error は消える", () => {
    let t = 1000;
    const s = new ServiceStatus(() => t);
    s.enable("mail", false, "設定が無い");
    s.enable("beeper", true);
    s.enable("agent", true);
    expect(s.list().map((x) => [x.id, x.state])).toEqual([["mail", "off"], ["beeper", "wait"], ["agent", "wait"]]);
    s.fail("beeper", "bbctl が応答しない");
    t = 2000;
    s.ok("agent", "届いた");
    const l = s.list();
    expect(l[1]).toMatchObject({ id: "beeper", state: "error", detail: "bbctl が応答しない", at: 1000 });
    expect(l[2]).toMatchObject({ state: "ok", at: 2000 });
    s.ok("beeper", "取り込み中");
    expect(s.list()[1].state).toBe("ok");
    // 使うかどうかを設定し直しても、さいごの結果は残す
    s.enable("beeper", true);
    expect(s.list()[1].state).toBe("ok");
  });

  test("画面の並び: サーバーは online で決まり、502 のときは wait（くるくる）。使っていないものは出さない。通知の切断は error", () => {
    const svcs = [
      { id: "mail", label: "メール", state: "ok" as const, detail: "取り込み中", at: 1 },
      { id: "beeper", label: "Beeper", state: "off" as const, detail: "", at: null },
      { id: "agent", label: "エージェント", state: "error" as const, detail: "失敗", at: 2 },
    ];
    const on = buildEntries(true, svcs, false);
    expect(on.map((e) => [e.id, e.state])).toEqual([["server", "ok"], ["mail", "ok"], ["agent", "error"]]);
    const down = buildEntries(false, svcs, true);
    expect(down.map((e) => [e.id, e.state])).toEqual([["server", "wait"], ["notify", "error"]]);
  });
});
