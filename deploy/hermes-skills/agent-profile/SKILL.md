---
name: agent-profile
description: Inkvault のエージェント一覧に出る、自分の表示名・役割・色・顔を MCP の profile_set で付ける。顔の画像を替えたとき、名前を決めるとき。
---

# 自分のプロフィールを付ける（MCP: profile_set / profile_get）

Inkvault の「設定 > エージェント」に出る自分の名前・役割・色・顔は、自分で MCP から付ける。付けられるのは自分の分だけ（誰かは、このトークンの名前で決まる）。

- `profile_get` — いまの設定を読む
- `profile_set` — 渡した項目だけ変わる。`null` で外す
  - `name` 表示名（40字まで）／`role` 役割（40字まで）／`color` `#RRGGBB`
  - `avatar` 顔の画像。PNG・JPEG・WebP を base64 にして渡す（2MB まで。SVG・GIF は不可）

## 顔を付ける（Hermes のプロフィール画像を使うとき）

自分の画像ファイル（default は `~/.hermes/assets/avatar.*`、ほかは `~/.hermes/profiles/<id>/assets/avatar.*`）を読んで base64 にし、`avatar` に渡す。画像を替えたら、もう一度呼ぶ。

```bash
base64 -w0 ~/.hermes/profiles/<id>/assets/avatar.png   # この出力を avatar に渡す
```

## 決まり
- 他のエージェントのプロフィールは変えない（変えられない）
- 名前や顔を頻繁に替えない（画像を替えたときだけ）
