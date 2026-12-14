#!/usr/bin/env python3
"""Claude Code のステータスライン用（v11）。

Claude Code はステータスラインのスクリプトに、画面の状態を JSON で渡す。その中の rate_limits
（5時間枠と7日枠の使用率・リセット日時）だけを ~/.claude/office-usage.json に書き出し、
オフィスの読み取り（tools/office_sync.py）が「Claude の使用量」としてページに出す。

書き出すのは使用率とリセット日時と書いた時刻だけ。アカウント情報・課金・会話の中身は書かない。
画面の下には「5時間 23%｜7日 41%」のような短い1行を出す。
"""
import json
import os
import sys
import tempfile
import time
from pathlib import Path

OUT = Path.home() / '.claude' / 'office-usage.json'


def window(v):
    if not isinstance(v, dict):
        return None
    p = v.get('used_percentage')
    if not isinstance(p, (int, float)):
        return None
    r = v.get('resets_at')
    return {'used_percentage': round(float(p), 1), 'resets_at': r if isinstance(r, (int, float, str)) else None}


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        data = {}
    rl = data.get('rate_limits') if isinstance(data, dict) else None
    five = window((rl or {}).get('five_hour'))
    week = window((rl or {}).get('seven_day'))
    if five or week:
        rec = {'at': int(time.time()), 'five_hour': five, 'seven_day': week}
        try:
            fd, tmp = tempfile.mkstemp(dir=OUT.parent, prefix='.office-usage-')
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(rec, f)
            os.replace(tmp, OUT)
        except OSError:
            pass
    parts = []
    if five:
        parts.append(f"5時間 {five['used_percentage']:.0f}%")
    if week:
        parts.append(f"7日 {week['used_percentage']:.0f}%")
    model = ((data.get('model') or {}).get('display_name') if isinstance(data, dict) else None) or ''
    print('｜'.join([x for x in [model] + parts if x]))


if __name__ == '__main__':
    main()
