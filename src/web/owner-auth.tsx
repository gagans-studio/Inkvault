// 端末の生体認証（APK の指紋・顔）の名前。メモの開錠（E2EE & Lock）の表示に使う。
// window.InkvaultBiometric は MainActivity が渡す
interface NativeBio {
  available(): boolean;
  keys(): string; // [{alias, publicKey}]
  enroll(): string; // {alias, publicKey} か {error}
  sign(reqId: string, alias: string, dataB64: string, title: string): void;
  remove(alias: string): void;
  kinds?(): string; // {fingerprint, face, setting}。古い APK には無い
}
declare global {
  interface Window {
    InkvaultBiometric?: NativeBio;
    __inkvaultBio?: (r: { id: string; ok: boolean; signature?: string; error?: string }) => void;
  }
}

const native = (): NativeBio | null => {
  try {
    const n = typeof window !== "undefined" ? window.InkvaultBiometric : undefined;
    return n && n.available() ? n : null;
  } catch {
    return null;
  }
};
export const hasNativeBiometric = () => native() !== null;

/** 端末が教える生体認証の種類から、画面に出す名前を決める（純関数。テストから使う） */
export function biometricName(k: { fingerprint?: boolean; face?: boolean; setting?: string } | null): string {
  if (k?.setting) return k.setting;
  if (k?.fingerprint && k?.face) return "指紋・顔";
  if (k?.face) return "顔";
  if (k?.fingerprint) return "指紋";
  return "生体認証（指紋・顔）";
}

/** この端末で使う生体認証の名前。APK は端末に聞く。ブラウザは分からないので「生体認証」 */
export function biometricLabel(): string {
  const n = native();
  if (!n) return "生体認証（指紋・顔）";
  try {
    return biometricName(n.kinds ? JSON.parse(n.kinds()) : { fingerprint: true });
  } catch {
    return "生体認証（指紋・顔）";
  }
}
