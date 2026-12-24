#!/usr/bin/env python3
"""Inkvault のタスク（MCP の task_list の結果）を、format_task_report.py が読む JSON（issue の一覧と同じ形）にする。

  python3 tasks_report_json.py < tasks.json | python3 format_task_report.py --today YYYY-MM-DD --mode morning

- 入力（標準入力）: {"open": [開いているタスク（Inbox・やる・任せた）], "closed": [済み・不要のタスク]}。どちらも task_list の結果そのまま
- 開いているタスクと、直近24時間（--hours）に済み・不要になったタスクを出す
- 状態は一般的な名前に寄せる: Inbox・やる → Todo、任せた → In Progress、済み → Done、不要 → Canceled
- id は番号（TASK-123）、parentId は親の番号。本文に ID を出さないのは format_task_report.py の役目
"""
import argparse
import datetime
import json
import sys

STATUS = {"inbox": "Todo", "todo": "Todo", "doing": "In Progress", "waiting": "In Review", "done": "Done"}


def iso(ms):
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--hours", type=int, default=24, help="済み・不要を何時間前まで入れるか")
    a = p.parse_args()
    try:
        data = json.load(sys.stdin)
        open_, done = list(data["open"]), list(data.get("closed") or [])
    except (ValueError, KeyError, TypeError) as e:
        sys.exit(f"入力は {{\"open\": [...], \"closed\": [...]}} の JSON にする（{e}）")
    now = datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000
    closed = [t for t in done if now - (t.get("decidedAt") or t["updatedAt"]) <= a.hours * 3600_000]
    refs = {t["id"]: t.get("ref") or f"#{t['id']}" for t in open_ + closed}
    issues = [
        {
            "id": t.get("ref") or f"#{t['id']}",
            "title": t["title"],
            "status": "Canceled" if t.get("doneReason") == "unneeded" else STATUS.get(t["status"], "Todo"),
            "project": t.get("project"),
            "dueDate": t.get("due"),
            "updatedAt": iso(t["updatedAt"]),
            # 親子（サブタスクは本文に出さず、親に「（サブ：x）」と付ける。format_task_report.py の決まり）
            "parentId": refs.get(t.get("parentId")) if t.get("parentId") else None,
        }
        for t in open_ + closed
    ]
    json.dump({"issues": issues}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
