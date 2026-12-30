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
        {"id": "9", "senderName": "R.Sasaki", "isSender": False, "text": "", "timestamp": "2026-12-29T02:03:00Z", "type": "IMAGE",
         "attachments": [
             {"id": "mxc://local.beeper.com/ok1", "type": "img", "mimeType": "image/jpeg", "fileName": "a.jpg", "fileSize": 12, "size": {"width": 30, "height": 20}, "isSticker": True,
              "srcURL": "file:///etc/passwd"},
             {"id": "file:///etc/passwd", "type": "file", "mimeType": "text/plain", "fileName": "passwd"},
             {"id": "mxc://local.beeper.com/empty", "type": "file", "mimeType": "image/png", "fileName": "e.png"}]},
        {"id": "1", "senderName": "me", "isSender": True, "senderID": "@me:b", "text": "はい", "timestamp": "2026-12-29T01:00:00Z", "type": "TEXT"},
        {"id": "3", "senderName": "x", "isSender": False, "text": "消した", "timestamp": "2026-12-29T03:00:00Z", "type": "TEXT", "isDeleted": True},
        {"id": "4", "senderName": "me", "senderID": "@me:b", "isSender": True, "type": "REACTION", "isHidden": True, "linkedMessageID": "2", "timestamp": "2026-12-29T02:01:00Z"},
        {"id": "5", "senderName": "R.Sasaki", "senderID": "@r:b", "isSender": False, "text": "<b>返信</b><br>です", "timestamp": "2026-12-29T02:02:00Z", "type": "TEXT", "linkedMessageID": "1",
         "reactions": [
             {"participantID": "@me:b", "emoji": True, "reactionKey": "👍"},
             {"participantID": "@r:b", "emoji": True, "reactionKey": "👍"},
             {"participantID": "@r:b", "emoji": False, "reactionKey": "mxc://x/y"}]},
    ]}))
elif a[:2] == ["chats", "list"]:
    print(json.dumps({"success": True, "data": [
        {"id": "!abcdef1234:beeper.local", "localChatID": "1129", "title": "R.Sasaki", "network": "LINE", "type": "single", "unreadCount": 2, "isMuted": False, "isArchived": False, "isReadOnly": False, "lastActivity": "2026-12-29T02:03:00Z"},
        {"id": "!old0000000:beeper.local", "localChatID": "40", "title": "古い", "network": "Slack", "type": "group", "unreadCount": 1, "isMuted": True, "lastActivity": "2026-12-20T00:00:00Z"},
        {"id": "!bad0000000:beeper.local", "localChatID": "x/y", "title": "壊れた", "lastActivity": "2026-12-29T02:03:00Z"},
    ]}))
elif a[:2] == ["media", "download"]:
    sys.stdout.buffer.write(b"\xff\xd8\xff\xe0JPEGDATA" if a[2] == "mxc://local.beeper.com/ok1" else b"")
elif a[:2] == ["send", "file"]:
    print(json.dumps({"success": True, "data": {"id": "11", "bytes": os.path.getsize([x for x in a if x.startswith("--file=")][0][7:])}}))
elif a[:2] == ["send", "text"]:
    print(json.dumps({"success": True, "data": {"id": "9"}}))
elif a[:2] in (["send", "react"], ["send", "unreact"]):
    print(json.dumps({"success": True, "data": {"id": "10"}}))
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
        self.assertEqual([m["id"] for m in v["messages"]], ["1", "2", "5", "9"])
        self.assertTrue(v["messages"][0]["mine"])
        self.assertEqual((v["title"], v["network"], v["kind"]), ("R.Sasaki", "LINE", "single"))
        # HTML のまま渡す（整形はアプリ側）。返信先と反応が付く（絵文字は数え、自分の分が分かる。画像のスタンプは key 空）
        m5 = next(m for m in v["messages"] if m["id"] == "5")
        self.assertEqual(m5["text"], "<b>返信</b><br>です")
        self.assertEqual(m5["replyTo"], "1")
        self.assertEqual(m5["reactions"], [{"key": "👍", "count": 2, "mine": True}, {"key": "", "count": 1, "mine": False}])
        self.assertIsNone(v["messages"][0]["replyTo"])
        # 読むだけ: --read-only が付き、send は呼ばれない
        self.assertTrue(all("--read-only" in c for c in self.calls()))
        self.assertFalse(any(c[:1] == ["send"] for c in self.calls()))

    def test_messages_添付は取り出せるものだけ_番号は元の並びのまま(self):
        v = json.loads(self.run_cli("messages", "1129").stdout)
        m9 = next(m for m in v["messages"] if m["id"] == "9")
        self.assertEqual([a["idx"] for a in m9["attachments"]], [0, 2])  # file:// の ID は出さない
        self.assertEqual(m9["attachments"][0], {"idx": 0, "mime": "image/jpeg", "name": "a.jpg", "bytes": 12, "width": 30, "height": 20, "sticker": True, "gif": False})
        self.assertNotIn("srcURL", self.run_cli("messages", "1129").stdout)  # 場所は渡さない

    def test_media_1行目に情報_続けて中身(self):
        r = subprocess.run(["python3", "-I", SCRIPT, "media", "1129", "9", "0"], capture_output=True, env=self.env)
        self.assertEqual(r.returncode, 0, r.stderr)
        head, body = r.stdout.split(b"\n", 1)
        self.assertEqual(json.loads(head), {"mime": "image/jpeg", "name": "a.jpg", "size": len(body)})
        self.assertEqual(body, b"\xff\xd8\xff\xe0JPEGDATA")
        dl = [c for c in self.calls() if c[:2] == ["media", "download"]]
        self.assertEqual(len(dl), 1)
        self.assertEqual(dl[0][2], "mxc://local.beeper.com/ok1")  # 取るのは、チャットの発言から引いた mxc
        self.assertIn("--read-only", dl[0])

    def test_media_見つからない_mxcでない_空_形が違うものは取らない(self):
        for args, code in ((("1129", "9", "1"), 1), (("1129", "9", "5"), 1), (("1129", "404", "0"), 1), (("1129", "9", "2"), 1), (("999", "9", "0"), 1), (("1129", "9;x", "0"), 2), (("1129", "9", "-1"), 2), (("R.Sasaki", "9", "0"), 2)):
            r = subprocess.run(["python3", "-I", SCRIPT, "media", *args], capture_output=True, env=self.env)
            self.assertEqual(r.returncode, code, (args, r.stderr))
            self.assertEqual(r.stdout, b"", args)
        # file:// の添付・空の添付は、ダウンロードの段階にも進まない／進んでも空で失敗
        self.assertFalse(any(c[:2] == ["media", "download"] and c[2].startswith("file:") for c in self.calls()))

    def test_unread_チャットごとに最新の発言を返す_読み取りだけ(self):
        r = self.run_cli("unread")
        self.assertEqual(r.returncode, 0, r.stderr)
        d = json.loads(r.stdout)["chats"]
        # ID が数字でないチャットは出さない
        self.assertEqual([c["chat"] for c in d], ["1129", "40"])
        c = d[0]
        self.assertEqual((c["title"], c["network"], c["kind"], c["unread"], c["muted"], c["readOnly"]), ("R.Sasaki", "LINE", "single", 2, False, False))
        # 消された発言（id 3）とリアクション（id 4）は最新に数えない。いちばん新しい本物は id 9（画像）
        self.assertEqual((c["last"]["id"], c["last"]["mine"], c["last"]["type"], c["last"]["attachments"]), ("9", False, "IMAGE", 3))
        # 送る・リアクションの命令は一度も呼ばない
        self.assertTrue(all(x[:2] in (["chats", "list"], ["messages", "list"]) for x in self.calls()), self.calls())
        self.assertTrue(all("--read-only" in x for x in self.calls()))

    def test_network_name_自前のMetaは_アカウント名でMessengerなどに分ける(self):
        import importlib.machinery, importlib.util
        loader = importlib.machinery.SourceFileLoader("inkvault_beeper_mod", SCRIPT)
        mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        loader.exec_module(mod)
        f = mod.network_name
        self.assertEqual(f({"network": "meta", "accountID": "sh-messenger_100027559792827"}), "Messenger")
        self.assertEqual(f({"network": "meta", "accountID": "sh-facebook_1"}), "Facebook")
        self.assertEqual(f({"network": "meta", "accountID": "sh-instagram_1"}), "Instagram")
        self.assertEqual(f({"network": "meta", "accountID": "sh-other_1"}), "meta")
        self.assertEqual(f({"network": "LINE", "accountID": "line.uf8ac"}), "LINE")
        self.assertEqual(f({}), "")

    def test_unread_SINCEより前に動いたチャットは発言を読まない(self):
        r = self.run_cli("unread", "30", "2026-12-25T00:00:00Z")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual([c["chat"] for c in json.loads(r.stdout)["chats"]], ["1129"])
        # 古いチャット（40）の発言は読んでいない
        self.assertEqual(sum(1 for x in self.calls() if x[:2] == ["messages", "list"]), 1)

    def test_unread_形の違う引数は断る(self):
        for args in (["unread", "30", "yesterday"], ["unread", "30", "2026-12-25"], ["unread", "1", "2", "3"]):
            r = self.run_cli(*args)
            self.assertNotEqual(r.returncode, 0, args)
        self.assertEqual(self.calls(), [])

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

    def send_file(self, chat, head, data, *extra):
        return subprocess.run(["python3", "-I", SCRIPT, "sendfile", chat, *extra], input=json.dumps(head).encode() + b"\n" + data, capture_output=True, env=self.env)

    def test_sendfile_写真を送る_種類は中身で決め_名前は整える(self):
        jpeg = b"\xff\xd8\xff\xe0" + b"x" * 50
        r = self.send_file("1129", {"name": "../-evil.html", "caption": "-見て"}, jpeg, "--reply-to", "$ev1:beeper.local")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout), {"chat": "!abcdef1234:beeper.local", "title": "R.Sasaki"})
        sent = [c for c in self.calls() if c[:2] == ["send", "file"]]
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][2:4], ["--to", "!abcdef1234:beeper.local"])
        self.assertTrue(any(x.startswith("--filename=") and x.endswith(".jpg") and "/" not in x and "evil" in x for x in sent[0]), sent[0])
        self.assertIn("--caption=-見て", sent[0])
        self.assertIn("--reply-to=$ev1:beeper.local", sent[0])
        self.assertNotIn("--read-only", sent[0])
        # 一時ファイルは残らない
        self.assertEqual([d for d in os.listdir(self.d) if d.startswith("send-")], [])

    def test_sendfile_写真でないもの_空_大きすぎ_読み取り専用_形の違う入力は送らない(self):
        jpeg = b"\xff\xd8\xff\xe0" + b"x" * 50
        self.assertEqual(self.send_file("1129", {"name": "a.jpg"}, b"<html>hi</html>").returncode, 2)
        self.assertEqual(self.send_file("1129", {"name": "a.jpg"}, b"").returncode, 2)
        self.assertEqual(self.send_file("1129", {"name": "a.jpg"}, jpeg + b"y" * (10 * 1024 * 1024)).returncode, 2)
        self.assertNotEqual(self.send_file("500", {"name": "a.jpg"}, jpeg).returncode, 0)
        self.assertNotEqual(self.send_file("777", {"name": "a.jpg"}, jpeg).returncode, 0)
        self.assertEqual(self.send_file("R.Sasaki", {"name": "a.jpg"}, jpeg).returncode, 2)
        r = subprocess.run(["python3", "-I", SCRIPT, "sendfile", "1129"], input=b"no header line", capture_output=True, env=self.env)
        self.assertEqual(r.returncode, 2)
        self.assertFalse(any(c[:2] == ["send", "file"] for c in self.calls()))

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

    def test_send_返信先の発言を渡せる_形の違うものは送らない(self):
        r = self.run_cli("send", "1129", "--reply-to", "$ev1:beeper.local", stdin="はい")
        self.assertEqual(r.returncode, 0, r.stderr)
        sent = [c for c in self.calls() if c[:2] == ["send", "text"]]
        self.assertIn("--reply-to=$ev1:beeper.local", sent[-1])
        n = len(sent)
        for bad in ("-x", "a b", ""):
            self.assertEqual(self.run_cli("send", "1129", "--reply-to", bad, stdin="x").returncode, 2, bad)
        self.assertEqual(self.run_cli("send", "1129", "--other", "1", stdin="x").returncode, 2)
        self.assertEqual(len([c for c in self.calls() if c[:2] == ["send", "text"]]), n)

    def test_react_正式なIDへ_絵文字はそのまま渡す_外すのは_unreact(self):
        r = self.run_cli("react", "1129", "$ev1:beeper.local", "👍")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout), {"chat": "!abcdef1234:beeper.local", "title": "R.Sasaki"})
        r = self.run_cli("unreact", "1129", "$ev1:beeper.local", "👍")
        self.assertEqual(r.returncode, 0, r.stderr)
        sent = [c for c in self.calls() if c[0] == "send"]
        self.assertEqual([c[1] for c in sent], ["react", "unreact"])
        self.assertEqual(sent[0][2:5], ["--to", "!abcdef1234:beeper.local", "--id=$ev1:beeper.local"])
        self.assertIn("--reaction=👍", sent[0])
        self.assertNotIn("--read-only", sent[0])

    def test_react_読み取り専用_取り違え_形の違うものには送らない(self):
        for chat in ("500", "999", "777"):
            self.assertNotEqual(self.run_cli("react", chat, "1", "👍").returncode, 0, chat)
        for msg, emoji in (("-x", "👍"), ("1 2", "👍"), ("1", ""), ("1", "-x"), ("1", "a b"), ("1", "👍" * 17), ("1", "\n")):
            self.assertEqual(self.run_cli("react", "1129", msg, emoji).returncode, 2, (msg, emoji))
        self.assertFalse(any(c[0] == "send" for c in self.calls()))

    def test_知らない使い方は断る(self):
        self.assertEqual(self.run_cli().returncode, 2)
        self.assertEqual(self.run_cli("delete", "1129").returncode, 2)


if __name__ == "__main__":
    unittest.main()
