"""inkvault-mail の試験。本物の himalaya の代わりに、呼ばれた引数を記録する偽物を使う（実際には何も送らない）。
実行: python3 -I -m unittest discover -s deploy/mail -p 'test_inkvault_mail.py'
"""
import json
import os
import stat
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "inkvault-mail")

FAKE = r"""#!/usr/bin/python3
import json, os, sys
a = sys.argv[1:]
d = os.path.dirname(os.path.abspath(__file__))
rec = {"args": a}
rec["attach"] = [{"name": os.path.basename(a[i + 1]), "size": os.path.getsize(a[i + 1]), "head": open(a[i + 1], "rb").read(4).hex()} for i, x in enumerate(a) if x == "--attach"]
if "--body-file" in a:
    rec["body"] = open(a[a.index("--body-file") + 1]).read()
open(os.path.join(d, "log"), "a").write(json.dumps(rec, ensure_ascii=False) + "\n")
if "envelope" in a:
    if "--output" in a or "--json" not in a:  # himalaya 2.x は --output を持たず、JSON は大域の --json
        sys.stderr.write("error: unexpected argument --output"); sys.exit(2)
    sys.stdout.write(json.dumps({"envelopes": [
        {"id": "12", "subject": "新しい件", "from": [{"name": "田中", "email": "t@example.jp"}], "date": "2026-12-29T05:00:00Z", "flags": []},
        {"id": "11", "subject": "古い件", "from": [{"name": None, "email": "o@example.jp"}], "date": "2026-12-29T01:00:00Z", "flags": []},
        {"id": "x1", "subject": "壊れたID", "from": [], "date": "2026-12-29T06:00:00Z"},
    ]}))
elif a[4:6] == ["message", "read"]:
    if a[-1] == "404":
        sys.stderr.write("not found"); sys.exit(1)
    if a[-1] == "500":
        sys.stdout.write("Date: Thu, 31 Dec 2026 05:25:51 +0000\nFrom: Starlink <no-reply@starlink.com>\nTo: me@example.com\nSubject: 配送予定日が更新されました：\n\n[1] text/html (6.48 KiB)\n    Content-Type: text/html; charset=utf-8\n\n<!DOCTYPE html>\n<html><head><title>t</title><style>p{color:red}</style></head><body><!--[if mso]><b>x</b><![endif]--><p>1&#x6708;2&#x65E5;</p><table><tr><td>配送予定日</td><td>1月5日</td></tr></table><p>ご注文は<a href=\"https://example.com\">こちら</a>&amp;確認</p></body></html>\n")
        sys.exit(0)
    sys.stdout.write("Date: Tue, 29 Dec 2026 04:13:13 +0000\nFrom: JCB <mail@example.jp>\nTo: me@example.com\nSubject: ご利用のお知らせ\n\n[1] text/plain (2.81 KiB)\n    Content-Type: text/plain; charset=utf-8\n\n本文です。\n2行目\n")
elif a[4:6] == ["message", "reply"]:
    pass
else:
    sys.stderr.write("unexpected " + " ".join(a)); sys.exit(2)
"""

CONFIG = '[accounts.personal]\nemail = "me@example.com"\n[accounts.gagans]\nemail = "info@example.org"\n'


class T(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        p = self.d.name
        self.bin = os.path.join(p, "himalaya")
        open(self.bin, "w").write(FAKE)
        os.chmod(self.bin, os.stat(self.bin).st_mode | stat.S_IEXEC)
        self.cfg = os.path.join(p, "config.toml")
        open(self.cfg, "w").write(CONFIG)
        self.env = {"PATH": "/usr/bin:/bin", "INKVAULT_MAIL_CONFIG": self.cfg, "INKVAULT_MAIL_STATE": p, "INKVAULT_MAIL_BIN": self.bin}

    def tearDown(self):
        self.d.cleanup()

    def run_cmd(self, *args, stdin=""):
        return subprocess.run(["python3", "-I", SCRIPT, *args], input=stdin, capture_output=True, text=True, env=self.env)

    def log(self):
        f = os.path.join(self.d.name, "log")
        return [json.loads(l) for l in open(f)] if os.path.exists(f) else []

    def sendfiles(self, head, data=b"", *extra):
        return subprocess.run(["python3", "-I", SCRIPT, "sendfiles", "personal", "11", *extra], input=json.dumps(head).encode() + b"\n" + data, capture_output=True, env=self.env)

    def test_sendfiles_attaches_images(self):
        jpeg = b"\xff\xd8\xff\xe0" + b"j" * 20
        png = b"\x89PNG\r\n\x1a\n" + b"p" * 20
        r = self.sendfiles({"body": "写真です", "files": [{"name": "../a b.html", "size": len(jpeg)}, {"name": "c.jpg", "size": len(png)}]}, jpeg + png)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["files"], 2)
        rec = self.log()[0]
        self.assertEqual(rec["args"][4:6], ["message", "reply"])
        self.assertEqual(rec["args"][-2:], ["--send", "11"])
        self.assertEqual(rec["body"], "写真です")
        self.assertEqual([a["head"] for a in rec["attach"]], ["ffd8ffe0", "89504e47"])
        self.assertEqual([a["size"] for a in rec["attach"]], [len(jpeg), len(png)])
        self.assertTrue(rec["attach"][0]["name"].endswith(".jpg") and "/" not in rec["attach"][0]["name"] and " " not in rec["attach"][0]["name"])
        self.assertTrue(rec["attach"][1]["name"].endswith(".png"))
        self.assertEqual([x for x in os.listdir(self.d.name) if x.startswith("mail-")], [])

    def test_sendfiles_rejects_bad_input(self):
        jpeg = b"\xff\xd8\xff\xe0" + b"j" * 20
        f = lambda n=jpeg: {"name": "a.jpg", "size": len(n)}
        self.assertEqual(self.sendfiles({"body": "x", "files": [f(b"<html>")]}, b"<html>").returncode, 2)
        self.assertEqual(self.sendfiles({"body": "x", "files": []}).returncode, 2)
        self.assertEqual(self.sendfiles({"body": "x", "files": [f()] * 4}, jpeg * 4).returncode, 2)
        big = jpeg + b"y" * (5 * 1024 * 1024)
        self.assertEqual(self.sendfiles({"body": "x", "files": [f(big)]}, big).returncode, 2)
        self.assertEqual(self.sendfiles({"body": "x", "files": [f()]}, jpeg + b"zz").returncode, 2)
        self.assertEqual(self.sendfiles({"body": "  ", "files": [f()]}, jpeg).returncode, 2)
        self.assertNotEqual(self.sendfiles({"body": "x", "files": [f()]}, jpeg, "--x").returncode, 0)
        self.assertEqual(subprocess.run(["python3", "-I", SCRIPT, "sendfiles", "nope", "11"], input=b"{}\n", capture_output=True, env=self.env).returncode, 1)
        self.assertEqual(self.log(), [])

    def test_show_parses_headers_and_body(self):
        r = self.run_cmd("show", "personal", "11045")
        self.assertEqual(r.returncode, 0, r.stderr)
        v = json.loads(r.stdout)
        self.assertEqual(v["subject"], "ご利用のお知らせ")
        self.assertEqual(v["from"], "JCB <mail@example.jp>")
        self.assertEqual(v["text"], "本文です。\n2行目")
        # 既読にしない（--seen を付けない）・指定したアカウントで読む
        a = self.log()[0]["args"]
        self.assertNotIn("--seen", a)
        self.assertEqual(a[2:4], ["-a", "personal"])

    def test_show_converts_html_only_mail_to_text(self):
        r = self.run_cmd("show", "personal", "500")
        self.assertEqual(r.returncode, 0, r.stderr)
        text = json.loads(r.stdout)["text"]
        self.assertEqual(text, "1月2日\n\n配送予定日 1月5日\n\nご注文はこちら&確認")
        for bad in ("<", ">", "DOCTYPE", "color:red", "[if mso]"):
            self.assertNotIn(bad, text)

    def test_send_replies_from_the_receiving_account_only_to_sender(self):
        r = self.run_cmd("send", "gagans", "77", stdin="ありがとうございます。\n")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["from"], "info@example.org")
        rec = self.log()[0]
        self.assertEqual(rec["args"][2:4], ["-a", "gagans"])
        self.assertIn("--send", rec["args"])
        self.assertEqual(rec["args"][-1], "77")
        self.assertEqual(rec["body"], "ありがとうございます。")
        for bad in ("--all", "--to", "--cc", "--bcc"):
            self.assertNotIn(bad, rec["args"])

    def test_rejects_bad_input_without_calling_himalaya(self):
        for args, stdin in [
            (("send", "personal", "1; rm -rf"), "x"),
            (("send", "../etc", "1"), "x"),
            (("send", "nobody", "1"), "x"),
            (("send", "personal", "1"), "  \n"),
            (("send", "personal", "1"), "あ" * 20001),
            (("show", "personal", "-1"), ""),
            (("draft", "personal", "1"), ""),
        ]:
            r = self.run_cmd(*args, stdin=stdin)
            self.assertNotEqual(r.returncode, 0, args)
        self.assertEqual(self.log(), [])

    def test_unread_lists_read_only_and_filters_by_time(self):
        r = self.run_cmd("unread", "personal", "20", "2026-12-29T03:00:00Z")
        self.assertEqual(r.returncode, 0, r.stderr)
        v = json.loads(r.stdout)
        self.assertEqual([m["id"] for m in v["mails"]], ["12"])
        self.assertEqual(v["mails"][0]["from"], "t@example.jp")
        a = self.log()[0]["args"]
        self.assertIn("envelope", a)
        self.assertNotIn("--seen", a)
        self.assertIn("not", a)
        self.assertIn("after", a)
        self.assertIn("2026-12-28", a)
        for bad in (("unread", "nobody"), ("unread", "../x"), ("unread", "personal", "5", "yesterday")):
            self.assertNotEqual(self.run_cmd(*bad).returncode, 0, bad)

    def test_himalaya_failure_is_reported(self):
        r = self.run_cmd("show", "personal", "404")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("himalaya 失敗", r.stderr)


if __name__ == "__main__":
    unittest.main()
