#!/usr/bin/env python3
"""みんなのオフィスの自動更新。

Obsidian の MOC フォルダ（依頼書・完了書）と、るるが書く MOC/オフィス/ のファイルを読み、
site/state.json を組み立て直す。中身が変わったときだけコミットして GitHub へ push する。
ページは GitHub の state.json を60秒ごとに読むので、Netlify の再デプロイはいらない。

使い方:
  python3 tools/office_sync.py            # 組み立てて、変わっていれば push
  python3 tools/office_sync.py --dry-run  # 組み立てた結果を表示するだけ（書き込まない）
  python3 tools/office_sync.py --no-push  # state.json を書き換えるが、コミット・push はしない
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

JST = timezone(timedelta(hours=9))
REPO = Path(__file__).resolve().parent.parent
STATE = REPO / 'site' / 'state.json'
MOC = Path.home() / 'Desktop' / 'Obsidian' / 'Knowledge' / 'MOC'
INBOX = MOC / 'オフィス'
SEEN = REPO / '.office_sync' / 'seen.json'   # 一度反映した依頼書・完了書（Gitには入れない）

MAX_EVENTS = 400  # 14日分の出来事を数えるため（今週と先週の比較。2026-12-15）
MAX_CHAT = 60
MAX_MOC_TASKS = 6

NAMES = {
    'ラスカるる': 'rascalulu', 'るる': 'rascalulu', 'ミニたく': 'minitaku', 'ちびしば': 'chibishiba',
    'ミニしば': 'chibishiba', 'claude': 'claude', 'クロード': 'claude', 'obsidianくん': 'obsidian',
    'obsidian': 'obsidian', 'オブシディアンくん': 'obsidian', 'チャッピー': 'chappy', 'chatgpt': 'chappy',
    'ジェミたん': 'gemini', 'gemini': 'gemini', 'ジェミニ': 'gemini',
}
KINDS = {
    '朝刊': 'newspaper', '投稿': 'post', '依頼書': 'moc', 'お手紙': 'dm', 'dm': 'dm', '完了': 'done',
    '相談': 'consult', '調査': 'research', '伸びた': 'boost', '節目': 'milestone',
    '作業': 'work', 'るる作業': 'work',
    # v13：作業の結果。今日の予定の ✓ は、この記録（と朝刊・巡回・投稿の記録）があるときだけ付く
    '作業完了': 'work_done', '済み': 'work_done', '作業失敗': 'work_fail', '失敗': 'work_fail',
    # v14：LINEスタンプ（担当 Rascalulu）。売上は「月の合計だけ」：- 日時 | スタンプ売上 | 2026-11 | 1,234円
    '新作スタンプ': 'stamp_new', 'スタンプ新作': 'stamp_new', 'スタンプ審査通過': 'stamp_ok', '審査通過': 'stamp_ok',
    'スタンプ売上': 'stamp_sales',
    '巡回': 'patrol',  # v12：Threads・Instagram巡回。3番目の欄＝アカウント、4番目＝件数／収穫なし／中止
}
# インスタのアカウント（v11）。できごと.md の3番目の欄・インスタ.md の1番目の欄に書く名前
ACCOUNTS = {
    'meguru': 'meguru', 'めぐる': 'meguru', '@meguru.app': 'meguru', 'meguru.app': 'meguru',
    'ちびたく': 'chibitaku', 'chibitaku': 'chibitaku', '@chibitaku.lab': 'chibitaku', 'chibitaku.lab': 'chibitaku',
    'トラスト': 'trust', 'trust': 'trust', '@trust.7700': 'trust', 'trust.7700': 'trust',
}
WEATHER = {'晴れ': 'sunny', 'はれ': 'sunny', 'くもり': 'cloudy', '曇り': 'cloudy', '雨': 'rain', 'あめ': 'rain', '雪': 'snow', 'ゆき': 'snow'}
STATUS_OK = {'予定', '予約済み', '投稿済み'}

# 公開ページに出してはいけないもの（念のための機械チェック）
PRIVATE = re.compile(r'[\w.+-]+@[\w-]+\.[\w.]+|\b0\d{1,4}-\d{1,4}-\d{3,4}\b|\b\d{10,11}\b|https?://\S+')


def now():
    return datetime.now(JST)


def iso(dt):
    return dt.replace(microsecond=0).isoformat()


def hid(*parts):
    return hashlib.sha1('|'.join(parts).encode()).hexdigest()[:10]


def clean(text, limit=60):
    text = re.sub(r'\s+', ' ', str(text or '')).strip()
    if PRIVATE.search(text):
        return None   # 連絡先やURLらしきものが入った行は出さない
    return text[:limit]


def read(path):
    try:
        return path.read_text(encoding='utf-8')
    except (FileNotFoundError, IsADirectoryError):
        return None


def frontmatter(text):
    """先頭の --- から次の --- までを「キー: 値」の辞書にする"""
    if not text or not text.startswith('---\n'):
        return {}, text or ''
    end = text.find('\n---', 4)
    if end < 0:
        return {}, text
    meta = {}
    for line in text[4:end].splitlines():
        if ':' in line:
            k, v = line.split(':', 1)
            meta[k.strip()] = v.strip()
    return meta, text[end + 4:]


def title_of(body, fallback):
    m = re.search(r'^# (.+)$', body, re.M)
    return (m.group(1).strip() if m else fallback)


def parse_when(s):
    """'2026-12-14 10:00' / '12-14 10:00' / '10:00'（今日）を日時にする"""
    s = s.strip()
    t = now()
    for fmt in ('%Y-%m-%d %H:%M', '%Y/%m/%d %H:%M'):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=JST)
        except ValueError:
            pass
    m = re.fullmatch(r'(\d{1,2})[-/](\d{1,2}) (\d{1,2}):(\d{2})', s)
    if m:
        return datetime(t.year, int(m[1]), int(m[2]), int(m[3]), int(m[4]), tzinfo=JST)
    m = re.fullmatch(r'(\d{1,2}):(\d{2})', s)
    if m:
        return t.replace(hour=int(m[1]), minute=int(m[2]), second=0, microsecond=0)
    return None


def bullet_rows(text):
    """「- a | b | c」の行を [a, b, c] にする（コメント行は飛ばす）"""
    text = re.sub(r'<!--.*?-->', '', text or '', flags=re.S)
    for line in text.splitlines():
        line = line.strip()
        if line.startswith('- ') or line.startswith('* '):
            yield line, [c.strip() for c in line[2:].split('|')]


def who_id(name):
    name = (name or '').strip()
    return NAMES.get(name) or NAMES.get(name.lower())


# ---------- るるのファイル ----------

URL_LIKE = re.compile(r'https?://[^\s)）\]]+|www\.[^\s)）\]]+')
MD_LINK = re.compile(r'\[([^\]]+)\]\([^)]*\)')
BULLET = re.compile(r'^(?:[-*・•●◦▪︎]\s*|\d{1,2}[.)．、]\s*|[①-⑳]\s*)')
HEAD = re.compile(r'^(?:#{2,4}\s*(.+)|【([^】]{1,20})】\s*$|[■◆▼▶︎▶]\s*(.{1,20}))$')


def news_line(text):
    """Muse の文をそのまま貼っても読めるように、リンク・URL・飾りを外す"""
    text = MD_LINK.sub(r'\1', text)
    text = URL_LIKE.sub('', text)
    text = re.sub(r'\*\*|__|`', '', text)
    text = re.sub(r'[（(]\s*(?:出典|ソース|source)[:：]?\s*[)）]', '', text, flags=re.I)
    text = re.sub(r'[（(\[]\s*[)）\]]', '', text)
    return re.sub(r'\s+', ' ', text).strip(' 　-–—:：|')


def read_newspaper(warn):
    path = INBOX / '朝刊.md'
    text = read(path)
    if text is None:
        return None, None
    meta, body = frontmatter(text)
    # 「## 欄の名前」「【欄の名前】」「■欄の名前」で欄を分けられる（なければ「トップ」の1欄）。欄は6つ・1欄6本まで
    # Muse（るる）の朝のニュースを、そのまま貼っても読めるようにする（番号・・・URL・太字はここで外す）
    # 見出しのあとに一言解説を付けられる：「- 見出し | 解説」、または次の行を下げて「  - 解説」「→ 解説」
    heads, sections, cur, last = [], [], None, None
    body = re.sub(r'<!--.*?-->', '', body or '', flags=re.S)
    for raw in body.splitlines():
        line = raw.strip()
        if not line or line.startswith('# ') or line == '#' or re.fullmatch(r'[-=_*]{3,}', line):
            continue
        indented = len(raw) - len(raw.lstrip(' \t　')) >= 2
        if last is not None and (re.match(r'^(?:→|⇒|└|＞|>)\s*', line) or (indented and BULLET.match(line))):
            note = clean(news_line(re.sub(r'^(?:→|⇒|└|＞|>)\s*', '', BULLET.sub('', line, count=1))), 80)
            if note and not last[0]['notes'][last[1]]:
                last[0]['notes'][last[1]] = note
            continue
        hm_ = HEAD.match(line)
        if hm_ and not BULLET.match(line):
            name = clean(news_line(next(g for g in hm_.groups() if g)), 12)
            cur = None
            last = None
            if name and len(sections) < 6:
                cur = next((x for x in sections if x['name'] == name), None) or {'name': name, 'items': [], 'notes': []}
                if cur not in sections:
                    sections.append(cur)
            continue
        if not BULLET.match(line):
            continue
        body_ = BULLET.sub('', line, count=1)
        note = ''
        mm = re.match(r'^(.+?)\s*[|｜]\s*(.+)$', body_) or re.match(r'^(.+?)\s+[—–]\s+(.+)$', body_)
        if mm:
            body_, note = mm.group(1), mm.group(2)
        h = news_line(body_)
        h = clean(h, 50)
        note = clean(news_line(note), 80) or '' if note else ''
        if h is None:
            warn(f'朝刊：連絡先らしきものがあるので出さない行 → {line[:30]}')
            continue
        if len(h) < 2:
            continue
        if cur is None:
            if sections and sections[0]['name'] == 'トップ':
                cur = sections[0]
            elif len(sections) < 6:
                cur = {'name': 'トップ', 'items': [], 'notes': []}
                sections.insert(0, cur)
            else:
                continue
        if len(cur['items']) < 6:
            cur['items'].append(h)
            cur['notes'].append(note)
            heads.append(h)
            last = (cur, len(cur['items']) - 1)
        else:
            last = None
    sections = [x for x in sections if x['items']]
    date = meta.get('日付', '').strip()
    if date and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
        warn(f'朝刊：日付の形がちがう（YYYY-MM-DD）→ {date}')
        date = ''
    if not date and heads:
        # 日付を書かずに貼ったときは、ファイルを保存した日にする
        date = datetime.fromtimestamp(path.stat().st_mtime, JST).strftime('%Y-%m-%d')
    w = meta.get('天気', '').strip()
    weather = WEATHER.get(w, '') if w else ''
    # 「見本: はい」と書いた朝刊は見本として出す（本数を数えず、過去の号にも残さない）
    sample = meta.get('見本', '').strip() in ('はい', 'yes', 'true', '1')
    if w and not weather:
        warn(f'朝刊：天気は 晴れ・くもり・雨・雪 のどれか → {w}')
    news = {'date': date, 'headlines': heads[:36], 'sections': sections}
    if sample:
        news['sample'] = True
    return news, weather


def read_posts(warn):
    text = read(INBOX / '投稿予定.md')
    if text is None:
        return None
    posts = []
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith('|') or re.fullmatch(r'\|[\s\-|:]+\|', line):
            continue
        cells = [c.strip() for c in line.strip('|').split('|')]
        if len(cells) < 6 or cells[0] in ('いつ', '曜日', '日付'):
            continue
        when, time, account, platform, fmt, status = cells[:6]
        if not re.fullmatch(r'\d{1,2}:\d{2}', time):
            warn(f'投稿予定：時刻の形がちがう（例 21:00）→ {line[:40]}')
            continue
        p = {'time': time, 'account': clean(account, 20) or '', 'platform': clean(platform, 20) or '',
             'format': clean(fmt, 20) or '', 'status': status if status in STATUS_OK else '予定'}
        if re.fullmatch(r'\d{4}-\d{2}-\d{2}', when):
            p['date'] = when
        elif when[:1] in '月火水木金土日':
            p['weekday'] = when[:1]
        else:
            warn(f'投稿予定：「いつ」は 月〜日 か YYYY-MM-DD → {line[:40]}')
            continue
        posts.append(p)
    return posts[:30]


ROUTINE_GROUPS = {'毎日': 'daily', '毎週': 'weekly', '毎月': 'monthly'}


def read_routines(warn):
    """ルーティン.md を {daily, weekly, monthly} にする。各行は 時刻・頃・内容（毎週は曜日、毎月は日）"""
    text = read(INBOX / 'ルーティン.md')
    if text is None:
        return None
    _, body = frontmatter(text)
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    out = {'daily': [], 'weekly': [], 'monthly': []}
    group = None
    for line in body.splitlines():
        line = line.strip()
        m = re.match(r'^#{2,3}\s*(毎日|毎週|毎月)', line)
        if m:
            group = ROUTINE_GROUPS[m[1]]
            continue
        if not group or not (line.startswith('- ') or line.startswith('* ')):
            continue
        item = line[2:].strip()
        r = {}
        if group == 'weekly':
            m = re.match(r'^([月火水木金土日])(?:曜日?)?\s+(.*)$', item)
            if not m:
                warn(f'ルーティン：毎週は「曜日 時刻 内容」→ {item[:40]}')
                continue
            r['weekday'], item = m[1], m[2]
        elif group == 'monthly':
            m = re.match(r'^(\d{1,2})日\s+(.*)$', item)
            if not m or not 1 <= int(m[1]) <= 31:
                warn(f'ルーティン：毎月は「日 時刻 内容」（例 1日 10:30）→ {item[:40]}')
                continue
            r['day'], item = int(m[1]), m[2]
        m = re.match(r'^毎時\s+(.*)$', item)
        if m:
            r['every'], rest = 'hour', m[1]
        else:
            m = re.match(r'^(\d{1,2}):(\d{2})(頃)?\s+(.*)$', item)
            if not m or int(m[1]) > 23 or int(m[2]) > 59:
                warn(f'ルーティン：時刻の形がちがう（例 08:00 / 10:00頃 / 毎時）→ {item[:40]}')
                continue
            r['time'] = f'{int(m[1]):02d}:{m[2]}'
            if m[3]:
                r['approx'] = True
            rest = m[4]
        t = clean(rest, 40)
        if not t:
            if t is None:
                warn(f'ルーティン：連絡先やURLらしきものがあるので出さない行 → {item[:30]}')
            continue
        r['text'] = t
        out[group].append(r)
    for k in out:
        out[k] = out[k][:20]
    return out


def load_custom_names(warn):
    """設定画面で変えたキャラの名前も、会話.md・できごと.md で使えるようにする（Supabase は読むだけ・公開用の鍵）"""
    try:
        cfg = (REPO / 'site' / 'config.js').read_text(encoding='utf-8')
        url = re.search(r'url:\s*"([^"]+)"', cfg)[1]
        key = re.search(r'key:\s*"([^"]+)"', cfg)[1]
        req = urllib.request.Request(f'{url}/rest/v1/office_characters?select=id,name', headers={'apikey': key})
        with urllib.request.urlopen(req, timeout=10) as r:
            for row in json.load(r):
                if row.get('name') and row.get('id'):
                    NAMES.setdefault(row['name'].strip(), row['id'])
                    NAMES.setdefault(row['name'].strip().lower(), row['id'])
    except Exception as e:  # 読めなくても、決まった名前で続ける
        warn(f'設定画面のキャラ名を読めなかった（決まった名前で続ける）：{e}')


def read_events(warn):
    text = read(INBOX / 'できごと.md')
    out = []
    for line, cells in bullet_rows(text):
        if len(cells) < 2:
            warn(f'できごと：「- 日時 | 種類 | 名前」の形にする → {line[:40]}')
            continue
        at = parse_when(cells[0])
        kind = KINDS.get(cells[1]) or KINDS.get(cells[1].lower())
        if not at or not kind:
            warn(f'できごと：日時か種類が読めない → {line[:40]}')
            continue
        # 3番目の欄がアカウント名（meguru・ちびたく・トラスト）なら、4番目の欄を名前として読む（v11）
        acct = account_id(cells[2]) if len(cells) > 2 and kind != 'stamp_sales' else None
        if kind == 'stamp_sales':
            # 月の合計だけ（2026-12-15 たくみ決定）。3番目＝月（YYYY-MM）、4番目＝金額。月のないもの・1件ごとの売上は出さない
            ym = re.fullmatch(r'(\d{4})[-/](\d{1,2})', cells[2].strip()) if len(cells) > 2 else None
            yen = to_int(re.sub(r'[円¥,\s]', '', cells[3])) if len(cells) > 3 else None
            if not ym or yen is None or not 1 <= int(ym[2]) <= 12:
                warn(f'できごと：スタンプ売上は「- 日時 | スタンプ売上 | 2026-11 | 1,234円」の形で → {line[:40]}')
                continue
            ymd = f'{ym[1]}-{int(ym[2]):02d}'
            out.append({'id': 'ev-' + hid(line), 'type': kind, 'at': iso(at), 'label': f'{int(ym[2])}月 {yen:,}円', 'ym': ymd, 'yen': yen})
            continue
        rest = cells[3] if acct and len(cells) > 3 else ('' if acct else (cells[2] if len(cells) > 2 else ''))
        label = clean(rest, 30)
        if label is None:
            warn(f'できごと：連絡先やURLらしきものがあるので出さない → {line[:30]}')
            continue
        e = {'id': 'ev-' + hid(line), 'type': kind, 'at': iso(at), 'label': label}
        if acct:
            e['acct'] = acct
        if kind == 'patrol':
            # 巡回の結果は件数だけ（URL・相手の名前・本文は書かない。書かれていても clean で落ちる）
            if re.search(r'中止|制限', label):
                e['res'] = 'stopped'
            elif re.search(r'収穫なし|なし|0件', label):
                e['res'], e['n'] = 'none', 0
            else:
                m = re.search(r'(\d+)\s*件', label) or re.fullmatch(r'(\d+)', label)
                if m:
                    e['res'], e['n'] = 'ok', int(m[1])
                else:
                    warn(f'できごと：巡回の件数が読めない（「5件」「収穫なし」「中止」のどれか）→ {line[:40]}')
        out.append(e)
    return out


def account_id(name):
    name = (name or '').strip()
    return ACCOUNTS.get(name) or ACCOUNTS.get(name.lower())


def to_int(cell):
    """「1,234」「1234人」「1.2万」を数にする。空・「-」・読めないものは None"""
    c = re.sub(r'[,，\s人件本]', '', cell or '')
    m = re.fullmatch(r'(\d+(?:\.\d+)?)万', c)
    if m:
        return int(round(float(m[1]) * 10000))
    return int(c) if re.fullmatch(r'\d{1,9}', c) else None


def loose_meta(body, keys):
    """先頭の --- がないとき用：本文の「キー: 値」（全角の：も可）の行から、決まったキーだけ拾う"""
    meta = {}
    for line in re.sub(r'<!--.*?-->', '', body, flags=re.S).splitlines():
        k, sep, v = line.partition(':')
        if not sep:
            k, sep, v = line.partition('：')
        if sep and k.strip() in keys and k.strip() not in meta:
            meta[k.strip()] = v.strip()
    return meta


def read_insta(warn):
    """MOC/オフィス/インスタ.md（v11）：プロフィールでだれでも見える数だけ（フォロワー数・投稿数・直近の投稿日）。
    書式：先頭に「取得日: YYYY-MM-DD」、本文に「- アカウント | フォロワー数 | 投稿数 | 直近の投稿日」"""
    path = INBOX / 'インスタ.md'
    text = read(path)
    if text is None:
        return None
    meta, body = frontmatter(text)
    if not meta:   # 「---」がなくても「取得日: …」の行を読む（2026-12-15、るるが --- を省いて書いたため）
        meta = loose_meta(body, ('取得日',))
    date = meta.get('取得日', '').strip()
    if date and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
        warn(f'インスタ：取得日の形がちがう（YYYY-MM-DD）→ {date}')
        date = ''
    accts = {}   # 取得日が空のときは「いつの数か分からない」ので、ページは日付を出さない（保存した日で埋めない）
    for line, cells in bullet_rows(body):
        acct = account_id(cells[0])
        if not acct:
            warn(f'インスタ：アカウント名は meguru・ちびたく・トラスト のどれか → {line[:30]}')
            continue
        last = cells[3].strip() if len(cells) > 3 else ''
        if last and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', last):
            last = ''
        accts[acct] = {'followers': to_int(cells[1]) if len(cells) > 1 else None,
                       'posts': to_int(cells[2]) if len(cells) > 2 else None,
                       'last': last or None}
    return {'date': date, 'accounts': accts}


def read_stamps(warn):
    """MOC/オフィス/LINEスタンプ.md（v14）：セットの数だけ。「取得: YYYY-MM-DD HH:MM」「下書き: 2」「審査中: 1」「販売中: 3」
    （セット名・売上はここには書かない。売上は できごと.md の「スタンプ売上」に月の合計で）"""
    text = read(INBOX / 'LINEスタンプ.md')
    if text is None:
        return None
    meta, body = frontmatter(text)
    keys = ('取得', '下書き', '審査中', '販売中')
    if not all(k in meta for k in keys[1:]):
        meta = {**loose_meta(body, keys), **meta}
    out = {'at': when_iso(meta.get('取得', ''))}
    for k, key in (('下書き', 'draft'), ('審査中', 'review'), ('販売中', 'sale')):
        v = to_int(re.sub(r'[件セット\s]', '', meta.get(k, '')))
        if meta.get(k, '').strip() and v is None:
            warn(f'LINEスタンプ：{k} は数で → {meta.get(k)}')
        out[key] = v
    return out


def read_plans(warn):
    """MOC/オフィス/予定.md（v11）：代表の予定。「## YYYY-MM-DD」の下に「- HH:MM 内容」（頃・「|」区切りも可）。
    今日から7日先までを state.json の plans に入れる。公開ページに出るので、出してよい書き方だけにしてもらう"""
    text = read(INBOX / '予定.md')
    if text is None:
        return None
    _, body = frontmatter(text)
    body = re.sub(r'<!--.*?-->', '', body, flags=re.S)
    today = now().date()
    out, day = [], None
    for line in body.splitlines():
        line = line.strip()
        m = re.match(r'^#{2,3}\s*(\d{4})-(\d{1,2})-(\d{1,2})', line)
        if m:
            try:
                day = datetime(int(m[1]), int(m[2]), int(m[3])).date()
            except ValueError:
                warn(f'予定：日付がちがう → {line[:30]}')
                day = None
            continue
        if not day or not (line.startswith('- ') or line.startswith('* ')):
            continue
        item = line[2:].strip()
        m = re.match(r'^(\d{1,2}):(\d{2})(頃)?\s*[|｜]?\s*(.*)$', item)
        if not m or int(m[1]) > 23 or int(m[2]) > 59:
            warn(f'予定：「- HH:MM 内容」の形で → {item[:40]}')
            continue
        if not 0 <= (day - today).days <= 7:
            continue
        t = clean(m[4].split('|')[0].split('｜')[0], 30)
        if not t:
            if t is None:
                warn(f'予定：連絡先やURLらしきものがあるので出さない行 → {item[:30]}')
            continue
        r = {'date': day.isoformat(), 'time': f'{int(m[1]):02d}:{m[2]}', 'text': t}
        if m[3]:
            r['approx'] = True
        out.append(r)
    return sorted(out, key=lambda r: (r['date'], r['time']))[:40]


CLAUDE_USAGE = Path.home() / '.claude' / 'office-usage.json'   # tools/claude_usage_statusline.py が書く（使用率とリセット日時だけ）


def pct(v):
    try:
        f = float(str(v).strip().rstrip('%'))
    except ValueError:
        return None
    return int(round(f)) if 0 <= f <= 100 else None


def when_iso(v):
    """「YYYY-MM-DD HH:MM」・ISO・UNIX秒 を JST の ISO 文字列にする（読めなければ None）"""
    if v is None or v == '':
        return None
    try:
        if isinstance(v, (int, float)) or re.fullmatch(r'\d{9,13}(\.\d+)?', str(v)):
            f = float(v)
            return iso(datetime.fromtimestamp(f / 1000 if f > 1e12 else f, JST))
        d = datetime.fromisoformat(str(v).strip().replace('Z', '+00:00').replace(' ', 'T'))
        return iso(d if d.tzinfo else d.replace(tzinfo=JST))
    except (ValueError, OSError, OverflowError):
        return None


def read_usage(warn):
    """使用量（v11）：るる（Muse）は MOC/オフィス/使用量.md、Claude は ~/.claude/office-usage.json。
    出すのは使用率とリセット日時と取得時刻だけ（アカウント情報・課金の詳細は読まない）"""
    out = {}
    text = read(INBOX / '使用量.md')
    if text is not None:
        meta, body = frontmatter(text)
        if not meta:   # 先頭と末尾の --- がなくても「キー: 値」の行を読む（るるが --- を省いて書いても出るように）
            meta = loose_meta(body, ('取得', '使用率', 'リセット'))
        m = {'week': pct(meta.get('使用率', '')), 'reset': when_iso(meta.get('リセット', '')), 'at': when_iso(meta.get('取得', ''))}
        if meta.get('使用率', '').strip() not in ('', '-') and m['week'] is None:
            warn(f'使用量：使用率は 0〜100 の数で → {meta.get("使用率")}')
        out['muse'] = m
    try:
        raw = json.loads(CLAUDE_USAGE.read_text(encoding='utf-8'))
        five, week = raw.get('five_hour') or {}, raw.get('seven_day') or {}
        out['claude'] = {'five': pct(five.get('used_percentage', '')), 'five_reset': when_iso(five.get('resets_at')),
                         'week': pct(week.get('used_percentage', '')), 'week_reset': when_iso(week.get('resets_at')),
                         'at': when_iso(raw.get('at'))}
    except FileNotFoundError:
        pass
    except Exception as e:
        warn(f'Claude の使用量ファイルを読めなかった：{e}')
    return out


def read_chat(warn):
    text = read(INBOX / '会話.md')
    out = []
    for line, cells in bullet_rows(text):
        if len(cells) < 3:
            warn(f'会話：「- 日時 | 話す人 → 相手 | 文」の形にする → {line[:40]}')
            continue
        at = parse_when(cells[0])
        pair = re.split(r'\s*(?:→|->)\s*', cells[1])
        who, to = who_id(pair[0]), (who_id(pair[1]) if len(pair) > 1 else None)
        body = clean(cells[2], 140)
        if not at or not who or body is None or not body:
            warn(f'会話：日時・話す人・文のどれかが読めない（または連絡先・URL入り）→ {line[:40]}')
            continue
        m = {'at': iso(at), 'who': who, 'text': body, 'src': 'file'}
        if to:
            m['to'] = to
        out.append(m)
    return out


# ---------- MOC（依頼書・完了書） ----------

def moc_docs(folder, want_status):
    docs = []
    if not folder.is_dir():
        return docs
    for p in sorted(folder.glob('*.md')):
        meta, body = frontmatter(read(p))
        if meta.get('状態') != want_status:
            continue
        public = meta.get('オフィス', '') == '公開'
        kind = meta.get('種類', '') or '依頼'
        label = clean(title_of(body, p.stem), 30) if public else f'{kind}の依頼書'
        st = p.stat()
        docs.append({'key': p.name, 'label': label or f'{kind}の依頼書', 'public': public, 'mtime': st.st_mtime,
                     'born': getattr(st, 'st_birthtime', st.st_mtime)})   # ファイルができた時刻（届いた時刻の代わり）
    return docs


def load_seen():
    try:
        return json.loads(SEEN.read_text())
    except (FileNotFoundError, ValueError):
        return None


# ---------- 組み立て ----------

def build(state, warn):
    load_custom_names(warn)
    t = now()
    s = json.loads(json.dumps(state))   # 写し
    s.setdefault('events', [])
    s.setdefault('chat', [])
    s.setdefault('status', {})
    s.setdefault('tasks', [])
    ids = {e.get('id') for e in s['events']}
    added = []

    def add_event(e):
        if e['id'] not in ids:
            s['events'].append(e)
            ids.add(e['id'])
            added.append(e)

    # 朝刊・天気
    news, weather = read_newspaper(warn)
    if news is not None:
        if news['date'] == t.strftime('%Y-%m-%d') and news['date'] != s.get('newspaper', {}).get('date') and t.hour * 60 + t.minute >= 8 * 60 + 5:
            # 8:05 以降に届いた朝刊は、ラスカるるが取りに行く動きを1回再生する（8:00 はページ側の時計で動く）
            add_event({'id': 'news-' + news['date'], 'type': 'newspaper', 'at': iso(t), 'label': ''})
        s['newspaper'] = news
        s['weather'] = {'area': '福岡', 'condition': weather}
        if news.get('date') and news.get('sections') and not news.get('sample'):
            arc = [x for x in s.get('newspaper_archive', []) if x.get('date') != news['date']]
            arc.append({'date': news['date'], 'sections': news['sections'], 'weather': weather})
            s['newspaper_archive'] = sorted(arc, key=lambda x: x['date'])[-14:]

    # インスタの数（v11）：ファイルがないときは消す（ページは「未取得」と出す）。フォロワー数は日ごとに30日分残してグラフにする
    stamps = read_stamps(warn)
    if stamps is not None:
        s['stamps'] = stamps
    else:
        s.pop('stamps', None)
    insta = read_insta(warn)
    if insta is None:
        s.pop('insta', None)
    else:
        s['insta'] = insta
        if insta['date'] and any(v.get('followers') is not None for v in insta['accounts'].values()):
            hist = [x for x in s.get('insta_history', []) if x.get('date') != insta['date']]
            hist.append({'date': insta['date'], **{k: v.get('followers') for k, v in insta['accounts'].items()},
                         **{k + '_posts': v.get('posts') for k, v in insta['accounts'].items() if v.get('posts') is not None}})   # 投稿数も（週の投稿数を出すため）
            s['insta_history'] = sorted(hist, key=lambda x: x['date'])[-90:]

    # 代表の予定・使用量（v11）。v13（2026-12-15 たくみ決定）：公開の state.json には時刻だけ。内容は plans.local.json（手元だけ）
    plans = read_plans(warn)
    if plans is None:
        s.pop('plans', None)
    else:
        s['plans'] = [{k: v for k, v in p.items() if k != 'text'} for p in plans]
    usage = read_usage(warn)
    if usage:
        s['usage'] = usage
    else:
        s.pop('usage', None)
    # 使用量の推移（2026-12-15）：週の使用率を、取得した時刻の「時」ごとに1点。7日ぶん。
    # 点の時刻は数を取った時刻（ファイルを読んだ時刻ではない）なので、古い数が新しい点にならない
    hist = {x['h']: dict(x) for x in s.get('usage_history', []) if isinstance(x, dict) and x.get('h')}
    for who, d, val in (('muse', (usage or {}).get('muse') or {}, 'week'), ('claude', (usage or {}).get('claude') or {}, 'week')):
        if d.get(val) is None or not d.get('at'):
            continue
        h = d['at'][:13]
        hist.setdefault(h, {'h': h})[who] = d[val]
    cut = (datetime.now(JST) - timedelta(days=14)).strftime('%Y-%m-%dT%H')  # 先週の同じ時点と比べるため14日分
    s['usage_history'] = [hist[k] for k in sorted(hist) if k >= cut][-336:]

    # 投稿予定
    posts = read_posts(warn)
    if posts is not None:
        s['posts'] = posts

    # ルーティンは設定画面（Supabase の office_routines）が正。ここでは読まない（state.json の routines は控え）

    # できごと・会話
    for e in read_events(warn):
        add_event(e)
    file_chat = read_chat(warn)
    s['chat'] = [m for m in s['chat'] if m.get('src') != 'file'] + file_chat

    # MOC：新しい依頼書（未着手）→ 着手（作業中）→ 完了書
    # 未着手が増えた：Rascalulu が Obsidian に手渡し、承認待ちの棚へ（moc）
    # 作業中になった：Claude が受け取りに行く（start）。たくみの承認＝「依頼書確認して」で着手したしるし
    # 完了書に移った：Claude が完了書を届ける（done）。作業中を5分の間に見逃したときは missed を付け、受け取り→完了の順で再生する
    pending = moc_docs(MOC / '依頼書', '未着手')
    working = moc_docs(MOC / '依頼書', '作業中')
    done = moc_docs(MOC / '完了書', '完了')
    seen = load_seen()
    first = seen is None
    seen = seen or {'moc': [], 'done': []}
    if 'start' not in seen:   # 着手の見分けを足した最初の回：いま作業中のものは覚えるだけ
        seen['start'] = [d['key'] for d in working]
    pend_keys = {d['key'] for d in pending}
    # 仕事の流れ（2026-12-15）：届いた・着手・完了の時刻を、手元の seen に覚えておく（公開しない）
    ma, sa, da = seen.setdefault('moc_at', {}), seen.setdefault('start_at', {}), seen.setdefault('done_at', {})
    if not seen.get('flow_backfilled'):   # 最初の1回だけ、今あるできごとから埋める
        byid = {e.get('id'): e for e in s['events']}
        for d in pending + working + done:
            k = d['key']
            e = byid.get('moc-' + hid(k))
            if e: ma.setdefault(k, e['at'])
            e = byid.get('done-' + hid(k))
            if e: da.setdefault(k, e['at'])
            for e in s['events']:
                if e.get('type') == 'start' and e.get('id') == 'start-' + hid(k, e.get('at', '')):
                    sa[k] = e['at']
        seen['flow_backfilled'] = True
    seen['start'] = [k for k in seen['start'] if k not in pend_keys]   # 途中で止めて未着手に戻したものは、次に着手したらもう一度受け取りに行く
    for d in pending + working:
        if d['key'] not in seen['moc']:
            seen['moc'].append(d['key'])
            if not first:
                add_event({'id': 'moc-' + hid(d['key']), 'type': 'moc', 'at': iso(t), 'label': d['label']})
                ma[d['key']] = iso(t)
    for d in working:
        if d['key'] not in seen['start']:
            seen['start'].append(d['key'])
            if not first:
                add_event({'id': 'start-' + hid(d['key'], iso(t)), 'type': 'start', 'at': iso(t), 'label': d['label']})
                sa[d['key']] = iso(t)
    for d in done:
        if d['key'] not in seen['done']:
            seen['done'].append(d['key'])
            if not first:
                e = {'id': 'done-' + hid(d['key']), 'type': 'done', 'at': iso(t), 'label': d['label']}
                da[d['key']] = iso(t)
                if d['key'] not in seen['start']:
                    e['missed'] = True
                    seen['start'].append(d['key'])
                add_event(e)
                s['trophies'] = int(s.get('trophies') or 0) + 1
    s['status']['moc_pending'] = len(pending)
    s['status']['moc_working'] = len(working)
    s['status']['claude_working'] = bool(working)
    # 連携の点検（2026-12-15）：それぞれのファイルが最後に書かれた時刻。ページの「連携のしくみ」で、止まっていないかを灯で出す（中身は出さない）
    def mt(path):
        try:
            return datetime.fromtimestamp(path.stat().st_mtime, JST).isoformat(timespec='minutes')
        except OSError:
            return None
    def latest(folder):
        ts = [q.stat().st_mtime for q in folder.glob('*.md')] if folder.is_dir() else []
        return datetime.fromtimestamp(max(ts), JST).isoformat(timespec='minutes') if ts else None
    s['links'] = {k: v for k, v in {
        'newspaper': mt(INBOX / '朝刊.md'), 'insta': mt(INBOX / 'インスタ.md'), 'usage': mt(INBOX / '使用量.md'),
        'plans': mt(INBOX / '予定.md'), 'posts': mt(INBOX / '投稿予定.md'), 'events': mt(INBOX / 'できごと.md'),
        'chat': mt(INBOX / '会話.md'), 'patrol': mt(INBOX / '巡回ネタ.md'), 'stamps': mt(INBOX / 'LINEスタンプ.md'), 'moc': latest(MOC / '依頼書'), 'done': latest(MOC / '完了書'),
        'claude_usage': mt(CLAUDE_USAGE), 'sync': iso(t),
    }.items() if v}
    # 仕事の流れの数（公開）：題名は出さず、時間（時間単位）と数だけ。届いた時刻が分からないものはファイルができた時刻で代える
    nw = datetime.now(JST)
    born = {d['key']: d['born'] for d in pending + working + done}
    def at_of(k, m):
        try:
            return datetime.fromisoformat(m[k]) if m.get(k) else None
        except ValueError:
            return None
    def got(k):
        return at_of(k, ma) or datetime.fromtimestamp(born.get(k, nw.timestamp()), JST)
    def hours(a, b):
        return max(0.0, round((b - a).total_seconds() / 3600, 1))
    log = []
    for d in done:
        dt = at_of(d['key'], da)
        if not dt or dt < nw - timedelta(days=30):
            continue
        st = at_of(d['key'], sa)
        log.append({'at': dt.isoformat(timespec='minutes'), 'lead_h': hours(got(d['key']), dt),
                    'work_h': hours(st, dt) if st and st <= dt else None})
    s['moc_flow'] = {
        'queue': sorted((hours(got(d['key']), nw) for d in pending), reverse=True)[:40],
        'working': sorted((hours(at_of(d['key'], sa) or got(d['key']), nw) for d in working), reverse=True)[:10],
        'log': sorted(log, key=lambda x: x['at'])[-200:],
    }   # 作業中の依頼書があれば、Claude は作業中
    # タスク欄：手で書いたタスクはそのまま、MOCの未着手は入れ替える
    manual = [x for x in s['tasks'] if x.get('src') != 'moc']
    # 公開の依頼書は1件ずつ、それ以外は「未着手の依頼書 N件」の1行にまとめる
    pub = [d for d in sorted(pending, key=lambda d: -d['mtime']) if d['public']][:MAX_MOC_TASKS]
    rest = len(pending) - len(pub)
    moc_tasks = [{'title': d['label'], 'who': 'claude', 'status': 'todo', 'src': 'moc'} for d in pub]
    if rest:
        moc_tasks.append({'title': f'未着手の依頼書 {rest}件' if not pub else f'ほかの依頼書 {rest}件',
                          'who': 'claude', 'status': 'todo', 'src': 'moc'})
    if working:   # 着手した依頼書（題名は「オフィス: 公開」のときだけ）
        wpub = [d for d in working if d['public']][:MAX_MOC_TASKS]
        moc_tasks += [{'title': f'{d["label"]}（作業中）', 'who': 'claude', 'status': 'doing', 'src': 'moc'} for d in wpub]
        if len(working) > len(wpub):
            moc_tasks.append({'title': f'作業中の依頼書 {len(working) - len(wpub)}件', 'who': 'claude', 'status': 'doing', 'src': 'moc'})
    s['tasks'] = manual + moc_tasks

    s['events'] = sorted(s['events'], key=lambda e: e.get('at', ''))[-MAX_EVENTS:]
    s['chat'] = sorted(s['chat'], key=lambda m: m.get('at', ''))[-MAX_CHAT:]
    return s, seen, added, first


def comparable(s):
    x = dict(s)
    x.pop('updated_at', None)
    return json.dumps(x, ensure_ascii=False, sort_keys=True)


def git(*args):
    return subprocess.run(['git', '-C', str(REPO), *args], capture_output=True, text=True)


PATROL = REPO / 'site' / 'patrol.local.json'   # 巡回ネタ：手元だけ。.gitignore で GitHub に送らない・Netlify でも出さない（v12）
PLANS_LOCAL = REPO / 'site' / 'plans.local.json'   # 代表の予定の内容：手元だけ（v13）。公開の state.json には時刻だけ入る


def read_patrol(warn):
    """巡回ネタ.md：「- 日付 | アカウント | 要旨 | 転用案 | 元の投稿のURL」／「- 日付 | アカウント | 収穫なし」／「- 日付 | アカウント | 中止（制限）」"""
    text = read(INBOX / '巡回ネタ.md')
    if text is None:
        return None
    out, skipped = [], []   # skipped：書き方が違って読まなかった行（巡回ネタ欄に「読めなかった行」として出す）
    for line, cells in bullet_rows(text):
        if len(cells) < 3:
            skipped.append(re.sub(r'\s*https?://\S+', '', line[2:]).strip()[:40])
            continue
        d = re.match(r'(\d{4})[-/](\d{1,2})[-/](\d{1,2})', cells[0])
        acct = account_id(cells[1])
        if not d or not acct:
            warn(f'巡回ネタ：日付かアカウントが読めない → {line[:40]}')
            skipped.append(line[2:42])
            continue
        date = f'{d[1]}-{int(d[2]):02d}-{int(d[3]):02d}'
        first = cells[2]
        if re.search(r'中止|制限', first) and len(cells) == 3:
            out.append({'date': date, 'acct': acct, 'res': 'stopped', 'note': first[:40]})
            continue
        if re.search(r'収穫なし', first) and len(cells) == 3:
            out.append({'date': date, 'acct': acct, 'res': 'none'})
            continue
        url = cells[4].strip() if len(cells) > 4 else ''
        if url and not re.fullmatch(r'https://[^\s<>"]+', url):
            warn(f'巡回ネタ：リンクは https:// で始まる形だけ出す → {line[:40]}')
            url = ''
        out.append({'date': date, 'acct': acct, 'res': 'ok', 'gist': first[:80], 'idea': (cells[3] if len(cells) > 3 else '')[:80], 'url': url})
    cut = (datetime.now(JST) - timedelta(days=60)).strftime('%Y-%m-%d')
    if skipped:
        warn(f'巡回ネタ：「|」で区切っていない行が {len(skipped)} 行あり、読んでいない')
    return {'updated_at': iso(now()), 'skipped': skipped[:20], 'n_skipped': len(skipped), 'items': sorted([x for x in out if x['date'] >= cut], key=lambda x: x['date'], reverse=True)}


def main():
    dry = '--dry-run' in sys.argv
    no_push = '--no-push' in sys.argv
    warnings = []
    warn = warnings.append
    if not dry and not no_push:
        r = git('pull', '--rebase', '--autostash', '-q')
        if r.returncode:
            print('pull に失敗:', r.stderr.strip())
    state = json.loads(STATE.read_text(encoding='utf-8'))
    new, seen, added, first = build(state, warn)
    patrol = read_patrol(warn)
    if patrol is not None and not dry:
        old = read(PATROL)
        body = json.dumps(patrol, ensure_ascii=False, indent=1)
        if not old or {k: v for k, v in json.loads(old).items() if k != 'updated_at'} != {k: v for k, v in patrol.items() if k != 'updated_at'}:
            PATROL.write_text(body + '\n', encoding='utf-8')
    plans = read_plans(lambda _w: None)   # 注意は build で1回出している
    if not dry:
        body = {'items': plans or []}
        old = read(PLANS_LOCAL)
        try:
            same = old is not None and {k: v for k, v in json.loads(old).items() if k != 'updated_at'} == body
        except ValueError:
            same = False
        if not same:
            PLANS_LOCAL.write_text(json.dumps({'updated_at': iso(now()), **body}, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    for w in warnings:
        print('注意:', w)
    if first:
        print('初回：いまある依頼書・完了書を「反映済み」として覚えた（出来事は出さない）')
    changed = comparable(new) != comparable(state)
    if dry:
        print(json.dumps(new, ensure_ascii=False, indent=2))
        print('変更あり' if changed else '変更なし', '／ 新しい出来事:', [e['type'] + ':' + e.get('label', '') for e in added])
        return 0
    SEEN.parent.mkdir(exist_ok=True)
    SEEN.write_text(json.dumps(seen, ensure_ascii=False, indent=1))
    if not changed:
        print(now().strftime('%H:%M'), '変更なし')
        return 0
    new['updated_at'] = iso(now())
    STATE.write_text(json.dumps(new, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(now().strftime('%H:%M'), '更新した ／ 新しい出来事:', [e['type'] + ':' + e.get('label', '') for e in added])
    if no_push:
        return 0
    git('add', 'site/state.json')
    r = git('commit', '-q', '-m', 'state.json: 自動更新', '--', 'site/state.json')
    if r.returncode:
        print('コミットに失敗:', r.stderr.strip() or r.stdout.strip())
        return 1
    r = git('push', '-q')
    if r.returncode:
        print('push に失敗:', r.stderr.strip())
        return 1
    print('push した')
    return 0


if __name__ == '__main__':
    sys.exit(main())
