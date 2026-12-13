"""正式シートv10から7人を切り分けて透過PNGにする（描き直しはしない）。
使い方: python3 tools/cut_sprites.py <シートのパス> <出力フォルダ>
"""
import sys
from collections import deque
from PIL import Image
import numpy as np

src, out = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGB')
a = np.asarray(im).astype(int)
H, W, _ = a.shape
mn, mx = a.min(axis=2), a.max(axis=2)
# 背景候補: 明るく色味のない画素（白地と床の影）
bgish = (mn > 196) & ((mx - mn) < 26)
bg = np.zeros((H, W), bool)
q = deque()
for x in range(W):
    for y in (0, H - 1):
        if bgish[y, x] and not bg[y, x]:
            bg[y, x] = True; q.append((y, x))
for y in range(H):
    for x in (0, W - 1):
        if bgish[y, x] and not bg[y, x]:
            bg[y, x] = True; q.append((y, x))
while q:
    y, x = q.popleft()
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        ny, nx = y + dy, x + dx
        if 0 <= ny < H and 0 <= nx < W and bgish[ny, nx] and not bg[ny, nx]:
            bg[ny, nx] = True; q.append((ny, nx))
fg = ~bg
# 連結成分
lab = np.zeros((H, W), int); n = 0; comps = []
for y in range(H):
    for x in range(W):
        if fg[y, x] and lab[y, x] == 0:
            n += 1; lab[y, x] = n; q.append((y, x)); pts = []
            while q:
                cy, cx = q.popleft(); pts.append((cy, cx))
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < H and 0 <= nx < W and fg[ny, nx] and lab[ny, nx] == 0:
                        lab[ny, nx] = n; q.append((ny, nx))
            ys = [p[0] for p in pts]; xs = [p[1] for p in pts]
            comps.append((n, len(pts), min(xs), max(xs), min(ys), max(ys)))
big = sorted([c for c in comps if c[1] > 3000], key=lambda c: c[2])
for c in big: print(c)



# ---- 7人に切り分け ----
names = ['rascalulu', 'minitaku', 'chibishiba', 'claude', 'obsidian', 'chappy', 'gemini']
# 各キャラの中心の縦線から同時に広げ、近い方のキャラに画素を割り当てる
# （腕や尻尾が隣と触れていても、つながっている本人の側に入る）
centers = [271, 678, 994, 1345, 1706, 2045, 2565]
owner = np.full((H, W), -1, int); q = deque()
for i, cx in enumerate(centers):
    for y in range(H):
        if fg[y, cx]:
            owner[y, cx] = i; q.append((y, cx))
while q:
    y, x = q.popleft(); o = owner[y, x]
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
        ny, nx = y + dy, x + dx
        if 0 <= ny < H and 0 <= nx < W and fg[ny, nx] and owner[ny, nx] == -1:
            owner[ny, nx] = o; q.append((ny, nx))
# ちびしばの帽子のつばはClaudeの角と触れているため、その範囲だけちびしばに戻す
yy, xx = np.where(owner == 3)
sel = (xx < 1238) & (yy < 345)
owner[yy[sel], xx[sel]] = 2
# Claudeの右腕（オレンジ）がObsidianくん側に入るため、オレンジ系の画素はClaudeへ
yy, xx = np.where(owner == 4)
r, g, b = a[yy, xx, 0], a[yy, xx, 1], a[yy, xx, 2]
sel = (r > 170) & (g > 70) & (g < 190) & (b < 110) & (xx < 1640)
owner[yy[sel], xx[sel]] = 3
# その腕の黒い縁取りも、Obsidianくんの紫より左にあるものはClaudeへ
yy, xx = np.where(owner == 4)
r, g, b = a[yy, xx, 0], a[yy, xx, 1], a[yy, xx, 2]
purple = (b > 150) & (b > r + 20) & (g < r)
left = xx[purple].min()
sel = xx < left - 6
owner[yy[sel], xx[sel]] = 3
rgba = np.dstack([a, np.where(fg, 255, 0)]).astype('uint8')
for i, nm in enumerate(names):
    keepmask = owner == i
    # 本体とつながらない小さな飾り（Geminiの星のきらめき等）は、近い中心のキャラへ
    loose = fg & (owner == -1)
    if loose.any():
        ly, lx = np.where(loose)
        near = np.argmin(np.abs(lx[:, None] - np.array(centers)[None, :]), axis=1)
        keepmask[ly[near == i], lx[near == i]] = True
    x0 = 0
    ys, xs = np.where(keepmask)
    y0, y1, xa, xb = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    crop = rgba[y0:y1, xa:xb].copy()
    km = keepmask[y0:y1, xa:xb]
    crop[..., 3] = np.where(km, 255, 0)
    # 足元の影（明るい灰色）を下から抜く
    h = crop.shape[0]; c = crop[..., :3].astype(int)
    cmn, cmx = c.min(axis=2), c.max(axis=2)
    shadow = (cmn > 150) & ((cmx - cmn) < 30)
    seen = np.zeros(km.shape, bool); qq = deque()
    for yy in range(h):
        for xx in range(km.shape[1]):
            if crop[yy, xx, 3] == 255 and shadow[yy, xx] and yy > h * 0.85:
                # 透明画素に接しているものだけ起点にする
                for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    ny, nx = yy + dy, xx + dx
                    if not (0 <= ny < h and 0 <= nx < km.shape[1]) or crop[ny, nx, 3] == 0:
                        seen[yy, xx] = True; qq.append((yy, xx)); break
    while qq:
        yy, xx = qq.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = yy + dy, xx + dx
            if 0 <= ny < h and 0 <= nx < km.shape[1] and not seen[ny, nx] and shadow[ny, nx] and ny > h * 0.85 and crop[ny, nx, 3] == 255:
                seen[ny, nx] = True; qq.append((ny, nx))
    crop[seen, 3] = 0
    # 孤立した小さな点（隣の切れ端）を消す
    al = crop[..., 3] > 0; vis = np.zeros(al.shape, bool)
    for sy, sx in zip(*np.where(al)):
        if vis[sy, sx]: continue
        comp = [(sy, sx)]; vis[sy, sx] = True; qq.append((sy, sx))
        while qq:
            yy, xx = qq.popleft()
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
                ny, nx = yy + dy, xx + dx
                if 0 <= ny < al.shape[0] and 0 <= nx < al.shape[1] and al[ny, nx] and not vis[ny, nx]:
                    vis[ny, nx] = True; qq.append((ny, nx)); comp.append((ny, nx))
        if len(comp) < (80 if nm == 'gemini' else 400):
            for yy, xx in comp: crop[yy, xx, 3] = 0
    # 余白を詰める
    al = crop[..., 3] > 0; ys, xs = np.where(al)
    crop = crop[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    img = Image.fromarray(crop)

    s = 0.115  # 全員同じ倍率（シート上の大きさの比を保つ。Claudeは元から小さめ）。表示では拡大のみ＝pixelatedでくっきり
    small = img.resize((max(1, round(img.width * s)), round(img.height * s)), Image.BOX)
    small.save(f'{out}/{nm}.png')
    print(nm, img.size, small.size)
