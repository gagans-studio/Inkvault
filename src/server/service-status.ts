// つなぎ先（メール・Beeper・エージェント）の様子。ホームの上のバーの「接続の状況」が読む。
// 取り込みの回・エージェントの実行の終わりごとに、成功か失敗かをメモリに残すだけ（再起動で消える。次の回で埋まる）。
export type ServiceId = "mail" | "beeper" | "agent";

export interface ServiceState {
  id: ServiceId;
  label: string;
  /** ok＝動いている / error＝さいごが失敗 / off＝使っていない（設定が無い） / wait＝まだ1回も動いていない */
  state: "ok" | "error" | "off" | "wait";
  detail: string;
  /** さいごに分かった時刻（ms） */
  at: number | null;
}

const LABEL: Record<ServiceId, string> = { mail: "メール", beeper: "Beeper", agent: "エージェント" };
const ORDER: ServiceId[] = ["mail", "beeper", "agent"];

export class ServiceStatus {
  private m = new Map<ServiceId, { enabled: boolean; ok: boolean | null; detail: string; at: number | null }>();

  constructor(private now: () => number = Date.now) {}

  /** 使っている／いないを決める（設定から） */
  enable(id: ServiceId, enabled: boolean, detail = ""): void {
    const cur = this.m.get(id);
    this.m.set(id, { enabled, ok: cur?.ok ?? null, detail: cur?.detail || detail, at: cur?.at ?? null });
  }

  ok(id: ServiceId, detail: string): void {
    this.m.set(id, { enabled: true, ok: true, detail: detail.slice(0, 300), at: this.now() });
  }

  fail(id: ServiceId, detail: string): void {
    this.m.set(id, { enabled: true, ok: false, detail: detail.slice(0, 300), at: this.now() });
  }

  list(): ServiceState[] {
    return ORDER.map((id) => {
      const s = this.m.get(id);
      const state: ServiceState["state"] = !s || !s.enabled ? "off" : s.ok === null ? "wait" : s.ok ? "ok" : "error";
      return { id, label: LABEL[id], state, detail: s?.detail ?? "", at: s?.at ?? null };
    });
  }
}
