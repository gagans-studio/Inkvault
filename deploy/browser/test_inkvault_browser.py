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


class FindBin(unittest.TestCase):
    """PATH に偽の snap 殻 chromium-browser と偽の google-chrome を置いて find_bin() の選択を見る。"""

    def load(self):
        import importlib.machinery, importlib.util
        l = importlib.machinery.SourceFileLoader("ivb", SCRIPT)
        m = importlib.util.module_from_spec(importlib.util.spec_from_loader("ivb", l))
        l.exec_module(m)
        return m

    def put(self, d, name, body):
        p = os.path.join(d, name)
        open(p, "w").write(body)
        os.chmod(p, 0o755)
        return p

    def test_snap_stub_skipped_and_deb_chrome_preferred(self):
        m = self.load()
        with tempfile.TemporaryDirectory() as d:
            stub = self.put(d, "chromium-browser", "#!/bin/sh\n# snap の殻\nexec /snap/bin/chromium \"$@\"\n")
            self.assertTrue(m.is_snap_stub(stub))
            chrome = self.put(d, "google-chrome", "#!/bin/sh\nexit 0\n")
            self.assertFalse(m.is_snap_stub(chrome))
            real = self.put(d, "chromium", "#!/bin/sh\nexit 0\n")
            self.assertFalse(m.is_snap_stub(real))

    def test_only_snap_stub_dies(self):
        m = self.load()
        with tempfile.TemporaryDirectory() as d:
            stub = self.put(d, "chromium-browser", "#!/bin/sh\nexec /snap/bin/chromium \"$@\"\n")
            orig = m.shutil.which
            m.shutil.which = lambda n, path=None: stub if n == "chromium-browser" else None
            os.environ.pop("INKVAULT_BROWSER_BIN", None)
            try:
                with self.assertRaises(SystemExit):
                    m.find_bin()
                m.shutil.which = lambda n, path=None: "/opt/x/google-chrome" if n == "google-chrome" else stub
                self.assertEqual(m.find_bin(), "/opt/x/google-chrome")
            finally:
                m.shutil.which = orig


if __name__ == "__main__":
    unittest.main()
