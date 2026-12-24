import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// 警告・確認・入力は、ブラウザ標準の confirm / alert / prompt ではなく、アプリの中の画面（useConfirm / usePrompt / toast）で出す
test("画面のコードに、ブラウザ標準のダイアログ（confirm / alert / prompt）がない", () => {
  const dir = join(import.meta.dir, "../src/web");
  const hits: string[] = [];
  for (const f of readdirSync(dir).filter((x) => /\.tsx?$/.test(x))) {
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/(^|[^\w.])(window\.)?(confirm|alert|prompt)\(/.test(line.replace(/\/\/.*$/, ""))) hits.push(`${f}:${i + 1}`);
      });
  }
  expect(hits).toEqual([]);
});
