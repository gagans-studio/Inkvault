// カード（未読のタスク）の行き先。カードの画面（#/card/…）は廃止した。通知・レポート・ウィジェットは、タスクの詳細（#/todo/<番号>）を開く。
// カードの key は「apptask:<タスクの番号>」。形が違うもの（古い通知・古いリンク）は、タスクの一覧（#/）に落とす

/** カードの key から、タスクの番号を取り出す。取り出せなければ null */
export function taskIdOfCardKey(key: string): number | null {
  const m = /^apptask:(\d{1,15})$/.exec(key);
  return m ? Number(m[1]) : null;
}

/** アプリの中の行き先（ハッシュ）。通知を押したとき・レポートのリンクで使う */
export function cardPath(key: string): string {
  const id = taskIdOfCardKey(key);
  return id === null ? "#/" : `#/todo/${id}`;
}
