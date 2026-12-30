// vault: 本文を端末で暗号化（E2EE）して置く金庫。メモとは別の表・別の API（/api/vault）。
// 題・タグ・プロジェクト・日時は平文（一覧・絞り込み用）、本文だけ暗号文。タグ・プロジェクトの名前はメモと共通。
// 項目（item）とテンプレート（template）があり、テンプレートを選んで新しい項目を作れる。本文の [[MEMO-9]] [[VAULT-3]] で別のメモ・項目に繋げる。
import { EditorView } from "@codemirror/view";
import { LoadError } from "./AutoRetry";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { vaultRef } from "../shared/memo-ref";
import type { Memo, MemoList, MemoSummary } from "../shared/types";
import { Loader, Skeleton } from "./loading";
import { BusyVeil, ing } from "./dots";
import { AliasField, BodyEditor, ProjectField, TagField, MdInsertButton, insertPhotos } from "./memo-fields";
import { uploadVaultPhoto } from "./vault-photo";
import { json, AliasIcon, FolderIcon, TagIcon } from "./memo-light";
import { LockIcon } from "./memo-badge";
import * as vault from "./memo-vault";
import { vaultGet, vaultList, vaultSync, VaultSyncBadge } from "./vault-db";
import { insertMarkdown } from "./live-preview";
import { PageHead } from "./pagehead";
import { VaultLink } from "./pjmenus";
import { SetupSheet, Sheet, UnlockPanel, secretWarning, useUnlocked } from "./SecretMemo";
import { Glyph, useConfirm } from "./sheet";
import { CopyRef, toast } from "./touch";
import { Icon, ago } from "./ui";
import { Author } from "./author";

type Kind = "item" | "template";
const jsonHeaders = { "Content-Type": "application/json" };
const memoDate = (ms: number) => new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

interface Draft {
  title: string;
  body: string;
  project: string;
  tags: string[];
  aliases: string[];
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "local" | "error";
const SAVE_LABEL: Record<SaveState, string> = { idle: "", dirty: "…", saving: "保存しています…", saved: "保存済み", local: "端末に保存（つながったら送ります）", error: "保存できませんでした" };

/** 1件の編集。本文は暗号化して送る。開いている間だけ平文はこの画面のメモリにある（鍵が閉じたら消す） */
function VaultEditor({ id: initialId, kind, templateId, onSaved }: { id: number | "new"; kind: Kind; templateId: number | null; onSaved: (id: number) => void }) {
  const unlocked = useUnlocked();
  const { ask, node: confirmNode } = useConfirm();
  const [item, setItem] = useState<Memo | null>(null);
  const [draft, setDraft] = useState<Draft | null>(initialId === "new" && templateId === null ? { title: "", body: "", project: "", tags: [], aliases: [] } : null);
  const [open, setOpen] = useState(initialId === "new" && templateId === null); // 本文を開けているか
  const [editorKey, setEditorKey] = useState(0);
  const [save, setSave] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [known, setKnown] = useState<MemoList | null>(null);
  const [allProjects, setAllProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const idRef = useRef<number | null>(initialId === "new" ? null : initialId);
  const itemRef = useRef<Memo | null>(null);
  const latest = useRef<Draft | null>(draft);
  const openRef = useRef(open);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const dirty = useRef(false);
  const itemKind: Kind = item?.kind ?? kind;
  const plain = itemKind === "template"; // テンプレートは平文（鍵なしで作る・直す）

  const apply = useCallback((m: Memo | null, body: string, isOpen: boolean, base?: Partial<Draft>) => {
    const d: Draft = { title: m?.title ?? base?.title ?? "", body, project: m?.project ?? base?.project ?? "", tags: m?.tags ?? base?.tags ?? [], aliases: m?.aliases ?? base?.aliases ?? [] };
    latest.current = d;
    openRef.current = isOpen;
    setOpen(isOpen);
    setDraft(d);
    setEditorKey((k) => k + 1);
  }, []);

  /** サーバーの1件を画面に出す。鍵が開いていれば本文を復号する（開いていなければ、本文は空のまま開錠を促す） */
  const show = useCallback(
    async (m: Memo) => {
      itemRef.current = m;
      setItem(m);
      if (!m.body || m.kind === "template") return apply(m, m.body, true); // 書いていない・テンプレート（平文）
      if (!vault.isUnlocked()) return apply(m, "", false);
      try {
        apply(m, await vault.decrypt(m.id, m.body), true);
      } catch {
        apply(m, "", false);
        setError("本文を開けませんでした（鍵が違うか、データが壊れています）");
      }
    },
    [apply],
  );

  const load = useCallback(async () => {
    if (initialId === "new") return;
    try {
      await show(await vaultGet(initialId));
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  }, [initialId, show]);
  useEffect(() => void load(), [load]);

  // テンプレートから新規: テンプレートの本文を開いて、そのまま下書きにする（保存のときに、新しい項目として暗号化し直す）
  useEffect(() => {
    if (initialId !== "new" || templateId === null) return;
    let alive = true;
    void (async () => {
      try {
        const t = await vaultGet(templateId);
        const body = t.body; // テンプレートは平文。保存のときに、新しい項目として暗号化する
        if (!alive) return;
        apply(null, body, true, { title: t.title ? t.title.replace(/テンプレート$/, "").trim() : "", project: t.project ?? "", tags: t.tags, aliases: t.aliases ?? [] });
        dirty.current = true;
        setSave("dirty");
        void flushSoon();
      } catch (e) {
        if (alive) setError(String(e instanceof Error ? e.message : e));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialId, templateId]);

  useEffect(() => {
    void vaultList(new URLSearchParams()).then(setKnown).catch(() => {});
    fetch("/api/projects-settings")
      .then((r) => json<{ projects: { name: string }[] }>(r))
      .then((x) => setAllProjects(x.projects.map((p) => p.name)))
      .catch(() => {});
  }, []);

  // 鍵が閉じたら、画面の本文を捨てる（開けたら読み直す）
  useEffect(() => {
    if (plain) return;
    if (unlocked) {
      if (itemRef.current && !openRef.current) void show(itemRef.current);
      return;
    }
    if (!openRef.current || !itemRef.current?.body) return;
    void flush().then(() => {
      if (!itemRef.current) return;
      apply(itemRef.current, "", false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlocked]);

  /** 1回分の保存。新しい項目は先に作って番号をもらい（暗号文が番号に結び付くため）、本文を暗号化して書く */
  const saveOnce = async () => {
    const d = latest.current;
    if (!d || !openRef.current) return;
    const snapshot = JSON.stringify(d);
    dirty.current = false;
    setSave("saving");
    try {
      let cur = itemRef.current;
      if (idRef.current === null) {
        // 新しい項目は、番号をもらうためにつながっているときだけ作れる（暗号文が番号に結び付く）
        cur = await json<Memo>(await fetch("/api/vault", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ title: d.title, project: d.project, tags: d.tags, aliases: d.aliases, kind }) }));
        await vaultSync.adopt(cur);
        idRef.current = cur.id;
        itemRef.current = cur;
        setItem(cur);
        history.replaceState(null, "", `#/vault/${cur.id}`);
        onSaved(cur.id);
      }
      const body = plain || kind === "template" ? d.body : d.body ? await vault.encrypt(cur!.id, d.body) : "";
      // まず端末に残し（つながっていなくても失われない）、それからサーバーへ送る。衝突したときは両方残る（衝突したコピー）
      if (!(await vaultSync.get(cur!.id))) await vaultSync.adopt(cur!); // 写しが無ければ（まだ同期していない項目など）基準にする
      const m = await vaultSync.save(cur!.id, { title: d.title, body, project: d.project || null, tags: d.tags, aliases: d.aliases });
      await vaultSync.run();
      const sent = await vaultSync.synced(cur!.id);
      itemRef.current = sent ?? m;
      setItem(sent ?? m);
      setSave(JSON.stringify(latest.current) !== snapshot ? "dirty" : sent ? "saved" : "local");
      setError(null);
      onSaved(m.id);
    } catch (e) {
      setSave("error");
      setError(String(e instanceof Error ? e.message : e));
    }
  };
  const flushSoon = async () => {
    if (inflight.current) await inflight.current.catch(() => {});
    inflight.current = saveOnce().finally(() => (inflight.current = null));
    await inflight.current;
  };
  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (inflight.current) await inflight.current.catch(() => {});
    if (dirty.current) await flushSoon();
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (dirty.current) void saveOnce();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const change = (patch: Partial<Draft>) => {
    if (!latest.current || !openRef.current) return;
    latest.current = { ...latest.current, ...patch };
    setDraft(latest.current);
    dirty.current = true;
    setSave("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushSoon(), 800);
  };

  const remove = () => {
    setMenu(false);
    const id = idRef.current;
    if (id === null) return;
    ask(`「${draft?.title || "無題"}」を削除します。元には戻せません。`, () => {
      void (async () => {
        setBusy("削除しています…");
        try {
          // 端末に残っている変更を先に送ってから消す（送れないまま消すと、あとで新しい項目として戻ってしまう）
          await vaultSync.run();
          if (vaultSync.status.offline) throw new Error("削除は、つながっているときにできます");
          const r = await fetch(`/api/vault/${id}`, { method: "DELETE" });
          if (!r.ok && r.status !== 404) throw new Error(`削除できませんでした（${r.status}）`);
          await vaultSync.forget(id);
          dirty.current = false;
          location.hash = "#/vault";
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setBusy(null);
        }
      })();
    }, "削除する", "danger");
  };

  const ref = idRef.current === null ? null : vaultRef(idRef.current);
  const locked = !open && !plain;
  const back = () => {
    void flush();
    if (history.length > 1) history.back();
    else location.hash = "#/vault";
  };

  return (
    <div className="flex h-full w-full min-w-0 bg-ground">
      <div className="mx-auto flex h-full w-full max-w-[820px] min-w-0 flex-col lg:max-w-none">
        <div className="flex items-center gap-1 px-2 pb-1 pt-2">
          <button onClick={back} aria-label="戻る" className="flex size-11 flex-none items-center justify-center text-ink-2 lg:hidden">
            <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] text-mute">
            <a href="#/vault" className="text-mute no-underline hover:text-ink">vault</a>
            <span aria-hidden="true">/</span>
            <span className="truncate">{itemKind === "template" ? "テンプレート" : "アイテム"}</span>
          </div>
          <span className={`flex-none px-1 text-[11.5px] ${save === "error" ? "text-orange-ink" : "text-mute"}`} role="status" aria-live="polite">{ing(SAVE_LABEL[save])}</span>
          <div className="relative flex-none">
            <button onClick={() => setMenu((x) => !x)} disabled={idRef.current === null} aria-label="メニュー" aria-expanded={menu} className="flex size-11 items-center justify-center text-ink-2 disabled:opacity-30">
              <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
            </button>
            {menu && (
              <>
                <button className="fixed inset-0 z-10 cursor-default" aria-label="メニューを閉じる" onClick={() => setMenu(false)} />
                <div className="absolute right-1 top-11 z-20 w-56 overflow-hidden rounded-xl border border-line bg-panel py-1 shadow-xl" role="menu">
                  {itemKind === "template" && (
                    <button role="menuitem" onClick={() => (setMenu(false), (location.hash = `#/vault/new?template=${idRef.current}`))} className="block w-full px-4 py-2.5 text-left text-[13.5px] hover:bg-chip">このテンプレートから新規作成</button>
                  )}
                  {unlocked && !plain && (
                    <button role="menuitem" onClick={() => (setMenu(false), vault.lock())} className="block w-full px-4 py-2.5 text-left text-[13.5px] hover:bg-chip">ロックする（本文を閉じる）</button>
                  )}
                  <button role="menuitem" onClick={remove} className="block w-full px-4 py-2.5 text-left text-[13.5px] text-orange-ink hover:bg-chip">削除する</button>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-10">
          {error && <div className="mb-3 rounded-lg bg-orange-soft px-3 py-2 text-xs text-orange-ink" role="alert">{error}</div>}
          {!draft && !error && <Skeleton />}
          {draft && (
            <>
              <textarea
                value={draft.title}
                onChange={(e) => change({ title: e.target.value.replace(/\n/g, "") })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    viewRef.current?.focus();
                  }
                }}
                readOnly={locked}
                rows={1}
                placeholder="無題"
                aria-label="題"
                ref={(el) => {
                  if (el) {
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  }
                }}
                className="mt-3 block w-full resize-none overflow-hidden bg-transparent text-[22px] font-bold leading-tight tracking-tight text-ink outline-none placeholder:text-line-2"
              />
              <div className="mt-3 flex flex-col gap-0.5 border-b border-line pb-3 text-[13px]">
                <div className="flex items-center gap-3 rounded-md">
                  <span className="flex w-28 flex-none items-center gap-2 text-mute"><FolderIcon />プロジェクト</span>
                  <ProjectField value={draft.project} options={[...(known?.projects.map((p) => p.name) ?? []), ...allProjects]} onChange={(project) => change({ project })} readOnly={locked} />
                </div>
                <div className="flex items-start gap-3">
                  <span className="flex min-h-8 w-28 flex-none items-center gap-2 text-mute"><TagIcon />タグ</span>
                  <TagField tags={draft.tags} onChange={(tags) => !locked && change({ tags })} suggestions={known?.tags.map((t) => t.name) ?? []} />
                </div>
                <div className="flex items-start gap-3">
                  <span className="flex min-h-8 w-28 flex-none items-center gap-2 text-mute"><AliasIcon />エイリアス</span>
                  <AliasField aliases={draft.aliases} onChange={(aliases) => !locked && change({ aliases })} readOnly={locked} />
                </div>
              </div>
              {item && (
                <div className="pt-2 text-[11.5px] text-mute">
                  {ref && <><CopyRef text={ref} className="font-mono" /> · </>}作成 {memoDate(item.createdAt)} <Author a={item.author} size={16} name className="max-w-[10rem]" /> · 更新 {memoDate(item.updatedAt)}
                </div>
              )}
              {locked && (
                <>
                  <p className="m-0 mt-4 text-[12px] text-mute">題・タグ・プロジェクトは鍵がなくても見えます。本文は鍵を開くと読めます。</p>
                  <UnlockPanel onUnlocked={() => void (itemRef.current ? show(itemRef.current) : load())} />
                </>
              )}
              <div className={`pt-4 ${locked ? "hidden" : ""}`}>
                <BodyEditor
                  key={`${initialId}:${templateId}:${editorKey}`}
                  initial={draft.body}
                  onChange={(body) => change({ body })}
                  viewRef={viewRef}
                  autoFocus={initialId === "new" && templateId === null}
                  readOnly={locked}
                  vaultLinks
                  photo={kind === "item" ? { kind: "vault", owner: () => String(idRef.current ?? "new"), upload: (f) => uploadVaultPhoto(f, String(idRef.current ?? "new")) } : null}
                />
              </div>
            </>
          )}
        </div>
        {draft && !locked && (
          <div className="pointer-events-none fixed bottom-[max(env(safe-area-inset-bottom),14px)] right-4 z-10 lg:absolute">
            <div className="pointer-events-auto">
              <MdInsertButton onPick={(k) => viewRef.current && insertMarkdown(viewRef.current, k)} onPhotos={kind === "item" ? (fs) => viewRef.current && void insertPhotos(viewRef.current, fs, "vault", String(idRef.current ?? "new"), (f) => uploadVaultPhoto(f, String(idRef.current ?? "new"))) : undefined} />
            </div>
          </div>
        )}
      </div>
      {busy && <BusyVeil label={busy} />}
      {confirmNode}
    </div>
  );
}

const ROW = "flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip";

/** 新しい項目: 空から、またはテンプレートを選んで */
function NewSheet({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<MemoSummary[] | null>(null);
  useEffect(() => {
    void vaultList(new URLSearchParams({ kind: "template" })).then((l) => setList(l.memos)).catch(() => setList([]));
  }, []);
  return (
    <Sheet title="新しい項目" onClose={onClose}>
      <ul className="m-0 flex list-none flex-col p-0">
        <li>
          <a href="#/vault/new" onClick={onClose} className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-[14px] font-semibold text-ink no-underline hover:bg-chip">
            <Icon name="plus" size={15} />
            空から作る
          </a>
        </li>
        {list?.map((t) => (
          <li key={t.id}>
            <a href={`#/vault/new?template=${t.id}`} onClick={onClose} className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-[14px] text-ink no-underline hover:bg-chip">
              <Icon name="memo" size={15} />
              <span className="min-w-0 flex-1 truncate">{t.title || "無題"}</span>
              <span className="flex-none text-[11px] text-mute">テンプレート</span>
            </a>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** vault の画面。広い画面は左に一覧、右に中。狭い画面は、開いているあいだだけ中を全画面 */
export function VaultPage({ open, query }: { open?: number | "new"; query?: URLSearchParams }) {
  const unlocked = useUnlocked();
  const [tab, setTab] = useState<Kind>(() => (query?.get("kind") === "template" ? "template" : "item"));
  const [q, setQ] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [tagSel, setTagSel] = useState<string | null>(null);
  const [list, setList] = useState<MemoList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const [sheet, setSheet] = useState<null | "setup" | "unlock" | "new">(null);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [filtering, setFiltering] = useState(false);
  const templateId = query?.get("template") ? Number(query.get("template")) || null : null;
  const newKind: Kind = query?.get("kind") === "template" ? "template" : "item";

  useEffect(() => {
    void vault.loadKeyring().then((s) => setHasKey(!!s.keyring), () => setHasKey(null));
  }, [unlocked, sheet]);

  useEffect(() => {
    const p = new URLSearchParams({ kind: tab });
    if (q.trim()) p.set("q", q.trim());
    if (project !== null) p.append("projects", project);
    if (tagSel) p.append("tags", tagSel);
    const t = setTimeout(() => {
      vaultList(p)
        .then((l) => (setList(l), setError(null)))
        .catch((e) => setError(String(e instanceof Error ? e.message : e)));
    }, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [tab, q, project, tagSel, bump]);

  const currentId = typeof open === "number" ? open : null;
  const nFilter = Number(project !== null) + Number(!!tagSel);
  const newHref = tab === "template" ? "#/vault/new?kind=template" : "#/vault/new";
  const warn = hasKey === false && tab === "item" ? "まだ鍵がありません。最初の項目を作る前に、メモパスワードを決めます" : null;
  /** ＋: テンプレートは鍵なしで作る。項目は、先に鍵（パスワード）を開いてから、空かテンプレートかを選んで作る */
  const onPlus = () => {
    if (tab === "template") return void (location.hash = newHref);
    if (hasKey === false) return setSheet("setup");
    if (!unlocked) return setSheet("unlock");
    setSheet("new");
  };

  return (
    <div className={`h-full`}>
      <div className="mx-auto flex h-full w-full max-w-[520px] flex-col md:max-w-none">
        <div className="flex min-h-0 flex-1">
          <main className={`min-w-0 flex-col lg:w-[360px] lg:flex-none lg:border-r lg:border-line 2xl:w-[420px] ${open === undefined ? "flex flex-1" : "hidden lg:flex"}`}>
            <PageHead title="vault" onPlus={onPlus} plusLabel={tab === "template" ? "新しいテンプレート" : "新しい項目"} settings />
            <div className="flex justify-end px-4 empty:hidden"><VaultSyncBadge /></div>
            <div className="flex items-center gap-2 px-4 pb-2">
              <span className="flex overflow-hidden rounded-lg border border-line text-[12.5px]" role="tablist" aria-label="vault の種類">
                {([["item", "アイテム"], ["template", "テンプレート"]] as const).map(([k, label]) => (
                  <button key={k} role="tab" aria-selected={tab === k} onClick={() => (setTab(k), setList(null))} className={`min-h-8 whitespace-nowrap px-3 ${tab === k ? "bg-ink font-semibold text-paper" : "text-ink-2"}`}>{label}</button>
                ))}
              </span>
              <span className="flex-1" />
            </div>
            <div className="flex items-center gap-2 px-4 pb-2">
              <label className="relative flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg bg-chip px-3 text-mute">
                <Icon name="search" size={15} />
                <span className="sr-only">題で探す</span>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="題・タグで探す" className="w-full min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-mute" />
              </label>
              <button type="button" onClick={() => setFiltering((x) => !x)} aria-pressed={filtering || nFilter > 0} aria-label="絞り込み" title="絞り込み" className={`flex h-9 w-9 flex-none items-center justify-center rounded-lg ${filtering || nFilter > 0 ? "bg-ink text-paper" : "bg-chip text-mute"}`}>
                <Glyph name="filter" size={17} />
              </button>
              {tab === "item" && (
                <button type="button" onClick={() => (unlocked ? vault.lock() : hasKey === false ? setSheet("setup") : setSheet("unlock"))} aria-pressed={unlocked} aria-label={unlocked ? "ロックする" : "鍵を開く"} title={unlocked ? "ロックする" : "鍵を開く"} className={`flex h-9 w-9 flex-none items-center justify-center rounded-lg ${unlocked ? "bg-ink text-paper" : "bg-chip text-mute"}`}>
                  <LockIcon size={16} open={unlocked} />
                </button>
              )}
            </div>
            {filtering && list && (
              <div className="mx-4 mb-2 flex flex-col gap-2 rounded-lg border border-line px-3 py-2 text-[12.5px]">
                <div className="flex flex-wrap items-center gap-1.5"><FolderIcon size={13} />
                  {list.projects.length === 0 && <span className="text-mute">プロジェクトはありません</span>}
                  {list.projects.map((p) => (
                    <button key={p.name} onClick={() => setProject(project === p.name ? null : p.name)} aria-pressed={project === p.name} className={`rounded-md px-2 py-0.5 ${project === p.name ? "bg-ink text-paper" : "bg-chip text-ink-2"}`}>{p.name} <span className="tabular-nums opacity-60">{p.count}</span></button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5"><TagIcon size={13} />
                  {list.tags.length === 0 && <span className="text-mute">タグはありません</span>}
                  {list.tags.map((t) => (
                    <button key={t.name} onClick={() => setTagSel(tagSel === t.name ? null : t.name)} aria-pressed={tagSel === t.name} className={`rounded-md px-2 py-0.5 ${tagSel === t.name ? "bg-ink text-paper" : "bg-chip text-ink-2"}`}>#{t.name} <span className="tabular-nums opacity-60">{t.count}</span></button>
                  ))}
                </div>
              </div>
            )}
            {warn && <div className="mx-4 mb-2 rounded-lg bg-chip px-3 py-2 text-xs text-ink-2">{warn}</div>}
            <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-6">
              {error && <LoadError className="mx-4 mt-2" error={error} onRetry={() => setBump((x) => x + 1)} />}
              {!list && !error && <Skeleton />}
              {list && list.memos.length === 0 && (
                <div className="flex flex-col items-center gap-3 px-6 pt-16 text-center">
                  <Icon name="vault" size={24} />
                  <div className="text-sm text-mute">{q || nFilter > 0 ? "当てはまるものはありません" : tab === "template" ? "テンプレートはまだありません" : "vault はまだ空です"}</div>
                  {!q && nFilter === 0 && <a href={newHref} onClick={(e) => (e.preventDefault(), onPlus())} className="rounded-pill bg-ink px-4 py-2 text-sm font-semibold text-paper no-underline">{tab === "template" ? "テンプレートを作る" : "最初の項目を作る"}</a>}
                </div>
              )}
              <ul className="m-0 list-none p-0">
                {list?.memos.map((m) => (
                  <li key={m.id}>
                    <VaultLink m={m} current={m.id === currentId} onChanged={() => setBump((x) => x + 1)} className={`flex min-h-12 flex-col justify-center gap-0.5 px-5 py-2 text-ink no-underline hover:bg-chip ${m.id === currentId ? "bg-chip" : ""}`}>
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{m.title || "無題"}</span>
                        <span className="flex-none text-[11px] tabular-nums text-mute">{ago(m.updatedAt)}</span>
                      </span>
                      {(m.project || m.tags.length > 0) && (
                        <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-mute">
                          {m.project && <span className="flex items-center gap-1"><FolderIcon size={11} />{m.project}</span>}
                          {m.tags.map((t) => <span key={t} className="rounded-md bg-chip px-1.5 py-px text-ink-2"><span className="text-mute">#</span>{t}</span>)}
                        </span>
                      )}
                    </VaultLink>
                  </li>
                ))}
              </ul>
            </div>
          </main>
          <section className={`min-h-0 min-w-0 flex-1 ${open === undefined ? "hidden lg:flex" : "flex"}`} aria-label="vault の中">
            {open === undefined ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-mute">
                <Icon name="vault" size={28} />
                <div className="text-sm">一覧から選ぶか、＋で作ります</div>
              </div>
            ) : (
              <Suspense fallback={<Loader />}>
                {open === "new" && newKind === "item" && !unlocked ? (
                  <div className="mx-auto flex w-full max-w-[420px] flex-col gap-3 px-5 pt-10">
                    <div className="text-[15px] font-bold">新しい項目を作る前に、鍵を開きます</div>
                    {hasKey === false ? <p className="m-0 text-[12.5px] text-mute">まだ鍵がありません。メモパスワードを決めます。</p> : null}
                    {hasKey === false ? <button type="button" onClick={() => setSheet("setup")} className="min-h-11 rounded-pill bg-ink px-4 text-sm font-semibold text-paper">パスワードを決める</button> : <UnlockPanel onUnlocked={() => {}} />}
                  </div>
                ) : (
                <VaultEditor key={`${open}:${templateId}:${newKind}`} id={open} kind={newKind} templateId={templateId} onSaved={() => setBump((x) => x + 1)} />
                )}
              </Suspense>
            )}
          </section>
        </div>
        <div className={open === undefined ? "contents" : "hidden lg:contents"}>
        </div>
      </div>
      {sheet === "new" && <NewSheet onClose={() => setSheet(null)} />}
      {sheet === "setup" && <SetupSheet onClose={() => setSheet(null)} onDone={() => setSheet("new")} />}
      {sheet === "unlock" && (
        <Sheet title="vault の鍵を開く" onClose={() => setSheet(null)}>
          {secretWarning}
          <UnlockPanel onUnlocked={() => setSheet(tab === "item" ? "new" : null)} />
        </Sheet>
      )}
    </div>
  );
}
