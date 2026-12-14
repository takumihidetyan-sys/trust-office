#!/bin/bash
# 字の重なり・はみ出しの点検（2026-12-15）。手元のページ（8791）を、幅と時刻を変えて開き、全部のタブで調べる
# 使い方: tools/check_layout.sh [URL]   既定は http://127.0.0.1:8791/
# 見つかったら1件ずつ出して、終わりのコードを 1 にする
BASE="${1:-http://127.0.0.1:8791/}"
C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ng=0
for t in 11:00 23:30; do
  for w in 1440 1280 1100 800 520; do
    out=$("$C" --headless=new --disable-gpu --hide-scrollbars --window-size=$w,1000 --virtual-time-budget=12000 --dump-dom "${BASE}?local&check&time=$t" 2>/dev/null | python3 -c "
import sys,re,html
m=re.search(r'LAYOUT-CHECK (.*?)LAYOUT-CHECK-END',sys.stdin.read(),re.S)
print(html.unescape(m.group(1)).strip() if m else '読めませんでした')")
    echo "== $t ${out}"
    case "$out" in *" 0件"*) ;; *) ng=1 ;; esac
  done
done
exit $ng
