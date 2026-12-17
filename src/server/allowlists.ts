// 許可リスト（アプリを開けるログイン）を、画面から root の作業として書き換える。
// 中身はここで厳しく確かめ、決まった形のスクリプトにして、持ち主のパスワードで inkvault-rootd に渡す。
const LOGIN = /^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/;
export class AllowlistError extends Error {}

export function cleanLogins(v: unknown, current: string): string[] {
  if (!Array.isArray(v)) throw new AllowlistError("ログインの一覧が要る");
  const out = [...new Set(v.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean))];
  if (!out.length) throw new AllowlistError("空にはできない（だれも開けなくなる）");
  if (out.length > 20) throw new AllowlistError("20 件まで");
  for (const x of out) if (x.length > 100 || !LOGIN.test(x)) throw new AllowlistError(`ログインの形が違う: ${x}`);
  if (current && !out.includes(current)) throw new AllowlistError("今のあなたのログインは消せない（開けなくなる）");
  return out;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** /etc/inkvault/env の INKVAULT_ALLOWED_LOGINS だけを書き換え、少し後にアプリを再起動する */
export function loginsScript(logins: string[], envFile = "/etc/inkvault/env", restart = true): string {
  const py = `import base64,os,sys
p=${JSON.stringify(envFile)}
v=base64.b64decode(${JSON.stringify(b64(logins.join(",")))}).decode()
lines=open(p,encoding="utf-8").read().split("\\n")
out=[l for l in lines if not l.startswith("INKVAULT_ALLOWED_LOGINS=")]
i=next((k for k,l in enumerate(lines) if l.startswith("INKVAULT_ALLOWED_LOGINS=")),len(out))
out.insert(min(i,len(out)),"INKVAULT_ALLOWED_LOGINS="+v)
st=os.stat(p)
t=p+".inkvault-tmp"
with open(t,"w",encoding="utf-8") as f: f.write("\\n".join(out))
os.chown(t,st.st_uid,st.st_gid); os.chmod(t,st.st_mode)
os.replace(t,p)
print("開けるログイン:",v)`;
  return [`python3 -I - <<'INKVAULT_PY'`, py, "INKVAULT_PY", restart ? "systemd-run --quiet --on-active=3 systemctl restart inkvault && echo 3 秒後にアプリを再起動する" : ""].filter(Boolean).join("\n");
}
