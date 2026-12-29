"""inkvault-browser の試験。本物の Chromium の代わりに、デバッグ用ポートを開けて待つだけの偽物を使う。
実行: python3 -I -m unittest discover -s deploy/browser -p 'test_inkvault_browser.py'
"""
import json
import os
import stat
import subprocess
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "inkvault-browser")

FAKE = """#!/usr/bin/python3
import socket, sys, time
port = int([a for a in sys.argv if a.startswith("--remote-debugging-port=")][0].split("=")[1])
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", port)); s.listen(5)
time.sleep(60)
"""


class T(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.bin = os.path.join(self.d.name, "chromium")
        open(self.bin, "w").write(FAKE)
        os.chmod(self.bin, os.stat(self.bin).st_mode | stat.S_IEXEC)
        self.state = os.path.join(self.d.name, "state")
        self.env = {"PATH": "/usr/bin:/bin", "INKVAULT_BROWSER_BIN": self.bin, "INKVAULT_BROWSER_STATE": self.state}
        self.pids = []

    def tearDown(self):
        for p in self.pids:
            subprocess.run(["kill", "-9", "--", f"-{p}"], capture_output=True)
        self.d.cleanup()

    def run_cmd(self, *args):
        return subprocess.run(["python3", "-I", SCRIPT, *args], capture_output=True, text=True, env=self.env)

    def test_start_then_stop_removes_profile(self):
        r = self.run_cmd("start")
        self.assertEqual(r.returncode, 0, r.stderr)
        v = json.loads(r.stdout)
        self.pids.append(v["pid"])
        self.assertTrue(0 < v["port"] < 65536)
        self.assertEqual(len(os.listdir(self.state)), 1)
        r = self.run_cmd("stop", str(v["pid"]))
        self.assertEqual(r.returncode, 0, r.stderr)
        time.sleep(0.2)
        self.assertEqual(os.listdir(self.state), [])
        self.assertFalse(os.path.exists(f"/proc/{v['pid']}"))

    def test_stop_refuses_other_processes(self):
        p = subprocess.Popen(["sleep", "30"])
        try:
            r = self.run_cmd("stop", str(p.pid))
            self.assertNotEqual(r.returncode, 0)
            self.assertIsNone(p.poll())
        finally:
            p.kill()

    def test_rejects_bad_usage(self):
        for a in (("stop",), ("stop", "abc"), ("stop", "1"), ("stop", "-1"), ("run",), ()):
            self.assertNotEqual(self.run_cmd(*a).returncode, 0, a)


if __name__ == "__main__":
    unittest.main()
