// 共有メニュー（#/share/<id>）から来たもの。題名と文・URL を Inbox のタスクにする（添付ファイルは取り込まない）。
import { ing, Dots } from "./dots";
import { useEffect, useState } from "react";
import type { ShareInfo } from "../shared/types";

export function Share({ id }: { id: string }) {
  const [error, setError] = useState<string | null>(id === "error" ? new URLSearchParams(location.hash.split("?")[1] ?? "").get("m") || "受け取れなかった" : null);

  useEffect(() => {
    if (id === "error") return;
    let alive = true;
    (async () => {
      const r = await fetch(`/api/shares/${id}`);
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
      const info = (await r.json()) as ShareInfo;
      const body = [info.text && info.text !== info.url ? info.text : "", info.url].filter(Boolean).join("\n");
      const title = (info.title || info.text || info.url || "共有されたもの").split("\n")[0].slice(0, 80);
      if (!alive) return;
      const made = await fetch("/api/apptasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, body, status: "inbox" }) });
      if (!made.ok) throw new Error(((await made.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${made.status}`);
      await fetch(`/api/shares/${id}`, { method: "DELETE" }).catch(() => {});
      location.replace("#/");
    })().catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [id]);

  return (
    <div className="mx-auto flex h-full max-w-[520px] flex-col items-center justify-center gap-4 p-6 text-center">
      {error ? (
        <>
          <p className="rounded-xl bg-orange/10 px-3 py-2 text-sm text-orange-ink" role="alert">{error}</p>
          <a href="#/" className="rounded-pill border border-line-2 px-5 py-3 text-sm">ホームへ</a>
        </>
      ) : (
        <p className="text-sm text-mute">Inbox に取り込んでいます<Dots /></p>
      )}
    </div>
  );
}
