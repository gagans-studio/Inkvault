# Inkvault

**プロジェクトを中心に、メモ・タスク・習慣を。誰が書いたかが残り、どこでも（オフラインでも）開けて、中身は自分だけが読める。**

セルフホストのメモ・タスク・習慣アプリです。[Plasmod](https://github.com/gagans-studio/Plasmod)（メンテナンス終了）から、メモとプロジェクトの機能を引き継いで作っています。

## 特徴

- **プロジェクトが中心**: メモ・タスク・習慣は、プロジェクトにつながる。
- **E2EE の秘密のメモ**: 本文はブラウザの中で暗号化する。サーバーは鍵を持たない（パスワード・回復コード・指紋のどれでも開ける）。
- **オフラインでも使える**: 端末に写しを持ち、つながったときに同期する。
- **エージェントが書ける**（計画中）: HTTP 経由で、どのエージェントが書いたかを記録して書き込める。

## 状態

Plasmod のコードを改名して取り込んだところです（v0.1.0）。Plasmod にあったエージェント操作の機能は、メモ・タスク・習慣・プロジェクトに絞るため、順に外していきます。

- Plasmod からの切り替え: [docs/MIGRATE-FROM-PLASMOD.md](docs/MIGRATE-FROM-PLASMOD.md)
- 入れ方: [docs/INSTALL.md](docs/INSTALL.md)（Plasmod の時代の文章を改名しただけです。順に書き直します）

## 開発

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
bun run build
```

## ライセンス

[LICENSE](LICENSE)
