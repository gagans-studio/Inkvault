"""inkvault-beeper の試験。本物の beeper の代わりに、呼ばれた引数を記録する偽物を使う（実際には何も送らない）。
実行: python3 -m unittest deploy/beeper/test_inkvault_beeper.py
"""
import json
import os
import stat
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "inkvault-beeper")

FAKE = r"""#!/usr/bin/python3
import json, os, sys
a = sys.argv[1:]
open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "log"), "a").write(json.dumps(a, ensure_ascii=False) + "\n")
CHATS = {
    "1129": {"id": "!abcdef1234:beeper.local", "localChatID": "1129", "title": "R.Sasaki", "network": "LINE", "type": "single", "isReadOnly": False},
    "!abcdef1234:beeper.local": {"id": "!abcdef1234:beeper.local", "localChatID": "1129", "title": "R.Sasaki", "isReadOnly": False},
    "500": {"id": "!ro00000000:beeper.local", "localChatID": "500", "title": "お知らせ", "isReadOnly": True},
    # 取り違え: 数字で引いたのに、別のチャットが返ってくる（名前の検索に当たった場合など）
    "777": {"id": "!other00000:beeper.local", "localChatID": "888", "title": "別の人", "isReadOnly": False},
}
if a[:2] == ["chats", "show"]:
    c = CHATS.get(a[3])
    if not c:
        sys.stderr.write("not found"); sys.exit(1)
    print(json.dumps({"success": True, "data": c}))
elif a[:2] == ["messages", "list"]:
    print(json.dumps({"success": True, "data": [
        {"id": "2", "senderName": "R.Sasaki", "isSender": False, "text": "あとで", "timestamp": "2026-12-29T02:00:00Z", "type": "TEXT"},
        {"id": "1", "senderName": "me", "isSender": True, "senderID": "@me:b", "text": "はい", "timestamp": "2026-12-29T01:00:00Z", "type": "TEXT"},
        {"id": "3", "senderName": "x", "isSender": False, "text": "消した", "timestamp": "2026-12-29T03:00:00Z", "type": "TEXT", "isDeleted": True},
        {"id": "4", "senderName": "me", "senderID": "@me:b", "isSender": True, "type": "REACTION", "isHidden": True, "linkedMessageID": "2", "timestamp": "2026-12-29T02:01:00Z"},
        {"id": "5", "senderName": "R.Sasaki", "senderID": "@r:b", "isSender": False, "text": "<b>返信</b><br>です", "timestamp": "2026-12-29T02:02:00Z", "type": "TEXT", "linkedMessageID": "1",
         "reactions": [
             {"participantID": "@me:b", "emoji": True, "reactionKey": "👍"},
             {"participantID": "@r:b", "emoji": True, "reactionKey": "👍"},
             {"participantID": "@r:b", "emoji": False, "reactionKey": "mxc://x/y"}]},
    ]}))
elif a[:2] == ["send", "text"]:
    print(json.dumps({"success": True, "data": {"id": "9"}}))
else:
    sys.stderr.write("unexpected " + " ".join(a)); sys.exit(2)
"""


class T(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.log = os.path.join(self.d, "log")
        fake = os.path.join(self.d, "beeper")
        with open(fake, "w") as f:
            f.write(FAKE)
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IXUSR)
        self.env = {**os.environ, "INKVAULT_BEEPER_BIN": fake, "INKVAULT_BEEPER_HOME": self.d}

    def run_cli(self, *args, stdin=""):
        return subprocess.run(["python3", "-I", SCRIPT, *args], input=stdin, capture_output=True, text=True, env=self.env)

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log) as f:
            return [json.loads(l) for l in f]

    def test_messages_古い順_消されたものは出さない(self):
        r = self.run_cli("messages", "1129", "10")
        self.assertEqual(r.returncode, 0, r.stderr)
        v = json.loads(r.stdout)
        # 消されたもの・リアクションの行は出ない
        self.assertEqual([m["id"] for m in v["messages"]], ["1", "2", "5"])
        self.assertTrue(v["messages"][0]["mine"])
        self.assertEqual((v["title"], v["network"], v["kind"]), ("R.Sasaki", "LINE", "single"))
        # HTML のまま渡す（整形はアプリ側）。返信先と反応が付く（絵文字は数え、自分の分が分かる。画像のスタンプは key 空）
        m5 = v["messages"][2]
        self.assertEqual(m5["text"], "<b>返信</b><br>です")
        self.assertEqual(m5["replyTo"], "1")
        self.assertEqual(m5["reactions"], [{"key": "👍", "count": 2, "mine": True}, {"key": "", "count": 1, "mine": False}])
        self.assertIsNone(v["messages"][0]["replyTo"])
        # 読むだけ: --read-only が付き、send は呼ばれない
        self.assertTrue(all("--read-only" in c for c in self.calls()))
        self.assertFalse(any(c[:1] == ["send"] for c in self.calls()))

    def test_send_正式なIDへ_文はそのまま渡す(self):
        r = self.run_cli("send", "1129", stdin="  -rf こんにちは\n2行目 \n")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout), {"chat": "!abcdef1234:beeper.local", "title": "R.Sasaki"})
        send = [c for c in self.calls() if c[:2] == ["send", "text"]]
        self.assertEqual(len(send), 1)
        self.assertEqual(send[0][2:4], ["--to", "!abcdef1234:beeper.local"])
        # 先頭が - の文でも、オプションに取られない形（--message=...）で渡る
        self.assertIn("--message=-rf こんにちは\n2行目", send[0])
        self.assertNotIn("--read-only", send[0])

    def test_send_読み取り専用と見つからないと取り違えには送らない(self):
        for chat in ("500", "999", "777"):
            r = self.run_cli("send", chat, stdin="こんにちは")
            self.assertNotEqual(r.returncode, 0, chat)
        self.assertFalse(any(c[:2] == ["send", "text"] for c in self.calls()))

    def test_宛先は数字かチャットIDだけ(self):
        for bad in ("R.Sasaki", "--help", "1129 -x", "!a:b;rm", "", "12345678901"):
            r = self.run_cli("send", bad, stdin="x")
            self.assertEqual(r.returncode, 2, bad)
        self.assertEqual(self.calls(), [])

    def test_空と長すぎる文は送らない(self):
        self.assertEqual(self.run_cli("send", "1129", stdin=" \n").returncode, 2)
        self.assertEqual(self.run_cli("send", "1129", stdin="あ" * 4001).returncode, 2)
        self.assertEqual(self.calls(), [])

    def test_知らない使い方は断る(self):
        self.assertEqual(self.run_cli().returncode, 2)
        self.assertEqual(self.run_cli("delete", "1129").returncode, 2)


if __name__ == "__main__":
    unittest.main()
