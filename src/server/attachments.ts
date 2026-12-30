// 添付の写真（タスク・メモ・agent・chat で共通）。中身はデータ用ディレクトリの attachments/<id> に、見つけるための控えは DB に持つ。
// 受け付けるのは画像（JPEG・PNG・WebP・GIF）だけ。種類は中身の先頭（マジックナンバー）で決め、言ってきた種類は信じない。
import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safeName, sniff } from "./media";

export class AttachmentError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** 暗号化した写真（vault）の置き場所の種類。中身は暗号文なので、写真かどうかは確かめない（確かめられない） */
export const OPAQUE_KIND = "vault";
/** 1枚の上限（画面側で縮めてから送るので、ふつうは 1〜2MB） */
export const MAX_ATTACHMENT = 5 * 1024 * 1024;
/** 全部の上限 */
export const MAX_TOTAL = 2 * 1024 * 1024 * 1024;
const OK_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export interface Attachment {
  id: string;
  kind: string;
  owner: string;
  name: string;
  mime: string;
  bytes: number;
  createdAt: number;
  createdBy: string;
}

export class AttachmentStore {
  constructor(
    private db: Database,
    private dir: string,
  ) {
    mkdirSync(dir, { recursive: true });
    db.exec(`
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        mime TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        created_by TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS attachments_owner ON attachments(kind, owner);
    `);
  }

  private row(r: { id: string; kind: string; owner: string; name: string; mime: string; bytes: number; created_at: number; created_by: string }): Attachment {
    return { id: r.id, kind: r.kind, owner: r.owner, name: r.name, mime: r.mime, bytes: r.bytes, createdAt: r.created_at, createdBy: r.created_by };
  }

  total(): number {
    return (this.db.query("SELECT COALESCE(SUM(bytes), 0) AS n FROM attachments").get() as { n: number }).n;
  }

  /** 保存する。画像でなければ・大きすぎれば AttachmentError */
  async save(input: { kind: string; owner: string; name: string; data: Uint8Array; by: string }, now = Date.now()): Promise<Attachment> {
    if (!/^[a-z][a-z-]{0,20}$/.test(input.kind)) throw new AttachmentError("置き場所の指定が不正");
    if (input.owner.length > 64) throw new AttachmentError("置き場所の指定が不正");
    const { data } = input;
    if (data.length === 0) throw new AttachmentError("中身が空");
    if (data.length > MAX_ATTACHMENT) throw new AttachmentError(`大きすぎる（${Math.floor(MAX_ATTACHMENT / 1048576)}MB まで）`, 413);
    // vault の写真は暗号文（iv 12 + 暗号文 + 認証 16）。ほかの置き場所は、中身が画像のものだけ
    const opaque = input.kind === OPAQUE_KIND;
    if (opaque && data.length < 12 + 16 + 1) throw new AttachmentError("暗号文が短すぎる");
    const mime = opaque ? "application/octet-stream" : sniff(data);
    if (!mime || (!opaque && !OK_MIME.has(mime))) throw new AttachmentError("写真（JPEG・PNG・WebP・GIF）だけ付けられます", 415);
    if (this.total() + data.length > MAX_TOTAL) throw new AttachmentError("添付の保存場所がいっぱい", 507);
    const id = randomBytes(12).toString("hex");
    await Bun.write(join(this.dir, id), data);
    const name = safeName(input.name || "photo");
    this.db
      .query("INSERT INTO attachments (id, kind, owner, name, mime, bytes, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.kind, input.owner, name, mime, data.length, now, input.by);
    return { id, kind: input.kind, owner: input.owner, name, mime, bytes: data.length, createdAt: now, createdBy: input.by };
  }

  get(id: string): Attachment | null {
    if (!/^[0-9a-f]{24}$/.test(id)) return null;
    const r = this.db.query("SELECT * FROM attachments WHERE id = ?").get(id) as Parameters<AttachmentStore["row"]>[0] | null;
    return r ? this.row(r) : null;
  }

  async read(id: string): Promise<{ meta: Attachment; data: Uint8Array } | null> {
    const meta = this.get(id);
    if (!meta) return null;
    const f = Bun.file(join(this.dir, id));
    if (!(await f.exists())) return null;
    return { meta, data: new Uint8Array(await f.arrayBuffer()) };
  }

  list(kind: string, owner: string): Attachment[] {
    return (this.db.query("SELECT * FROM attachments WHERE kind = ? AND owner = ? ORDER BY created_at").all(kind, owner) as Parameters<AttachmentStore["row"]>[0][]).map((r) => this.row(r));
  }
}
