# みんなのオフィス

眺めて楽しむオフィスのページ。実際の仕事の出来事を、7人の動きに翻訳して見せる。

- ページ本体：`site/`（HTML / CSS / JS、フレームワークなし）
- 状態ファイル：`site/state.json`（ページが60秒ごとに GitHub から読み直す）
- スプライト：`site/assets/sprites/*.png`（正式シート v10 から切り分け。描き直しはしていない）
- 切り分けの道具：`tools/cut_sprites.py`

公開URLはこのリポジトリには書かない（推測されにくくするため）。

## state.json の書き方

出来事があったら `site/state.json` を書き換えてコミットする。ページの作り直しはいらない。

| 項目 | 中身 |
|---|---|
| `updated_at` | 更新した時刻（日本時間） |
| `newspaper.date` / `newspaper.headlines` | 朝刊の日付（`YYYY-MM-DD`）と見出し（最大8本） |
| `events` | 出来事の一覧。`id` は毎回ちがう文字にする。新しい `id` を見つけると、ページが動きを1回再生する |
| `chat` | AIチャット欄にそのまま出す行（`at` / `who` / `to` / `text`） |
| `status.claude_working` | `true` の間、Claude の机のランプが点く |
| `status.moc_pending` | 未着手の依頼書の件数 |
| `tasks` | タスク一覧（`title` / `who` / `status`：`todo`・`doing`・`done`） |
| `posts` | 投稿予定（`weekday`：月〜日 または `date`、`time`、`account`、`platform`、`format`、`status`：予定・予約済み・投稿済み） |
| `lines` | 吹き出しセリフのプール（`morning` `post` `idle` `lunch` `snack` `meeting` `night`） |
| `weather` | `area` と `condition`（`sunny` `cloudy` `rain` `snow`。空なら「天気は未取得」） |
| `trophies` | 資料室の棚に並ぶトロフィーの数 |

### events の `type`

| type | 動き | AIチャットに出る行 |
|---|---|---|
| `newspaper` | ラスカるるが玄関へ行き、掲示板へ | 朝刊を貼りました |
| `post` | ミニたくが投稿、ミニたく・ちびしばが跳ねる | 投稿しました |
| `moc` | Obsidianくんが資料室から依頼書を Claude へ運ぶ | 依頼書を届けました／受け取りました |
| `dm` | ラスカるるが封筒をミニたくへ届ける（中身は出さない） | お手紙が届いたよ |
| `done` | 全員で跳ねてお祝い、完了書を棚へ | 完了しました |
| `consult` | ミニたくがチャッピーに相談 | 相談したい／整理するね |
| `research` | ジェミたんが資料室で調べる | 調査をまとめました |
| `boost` | 紙吹雪 | 投稿が伸びてるよ |
| `milestone` | 会議テーブルにケーキ | 節目です |

`chat` に `[{ "who": "...", "text": "..." }]` を入れると、決まった文の代わりにその文を出す。

### 入れてはいけないもの

DM の内容、個人の名前や連絡先、売上などの私的な情報。トークンや秘密の情報。
見出し・出来事の名前・件数だけを入れる。

## 1日のタイムテーブル（日本時間）

7:00〜7:30 AIたちが出社 → 7:55 ミニたく・7:57 ちびしばが出社 → 8:00 朝刊 → 9:00 仕事開始 →
10:00 会議 → 12:00 昼休み → 15:00 おやつ → 18:00 片付け → 投稿時刻 → 22:00 夜モード → 1:00 みんな帰宅

## 確かめ方（ローカル）

`site/` をそのまま静的に配信して開く。URL に次を付けると時刻などを変えられる。

- `?time=08:00`（その時刻から始める）、`?date=2026-12-25`、`?speed=20`（20倍速）
- `?local=1`（GitHub ではなく同じ場所の state.json を読む）
- `?replay=1`（state.json の出来事を全部再生する）

## 自動更新（tools/office_sync.py）

Mac が5分ごとに `tools/office_sync.py` を動かし、次を読んで `site/state.json` を組み立て直す。中身が変わったときだけコミットして push する（ページは GitHub から60秒ごとに読むので、再デプロイはいらない）。

- Obsidian の `MOC/依頼書`（状態: 未着手）と `MOC/完了書`（状態: 完了）：新しく増えたものを「依頼書」「完了」の出来事にする。題名は、メタ情報に `オフィス: 公開` があるものだけ出し、それ以外は「（種類）の依頼書」とだけ出す
- `MOC/オフィス/朝刊.md`・`投稿予定.md`・`できごと.md`・`会話.md`：るるが書くファイル（書き方は各ファイルの中）
- メールアドレス・電話番号・URLらしきものが入った行は出さない

手で試すとき：`python3 tools/office_sync.py --dry-run`（書き込まない）。ログは `~/Library/Logs/trust-office-sync.log`。

## 設定画面（settings.html）
ヘッダー右上の「⚙ 設定」から開く。だれでも見られるが、直せるのはタスクと同じ共用アカウントでログインしたときだけ（名簿 `office_editors` と RLS で守る）。

- **キャラ**：名前（12字まで）・役割（16字まで）・チャットのアイコン。保存先は Supabase の `office_characters`。アイコン画像は正方形に切り抜いて160pxにし、Storage の `office-icons`（だれでも見られる・置けるのは名簿の人だけ・1枚512KBまで）に置く。オフィスを歩くドット絵は変わらない
- **ルーティン**：毎日・毎週・毎月の追加・修正・削除。保存先は `office_routines`（**設定画面が正**。`state.json` の `routines` は、Supabase が読めないときの控え）
- 直すと Realtime でオフィスにすぐ出る
- 名前を変えても、るるの 会話.md・できごと.md では前の名前も新しい名前も使える（`tools/office_sync.py` が設定画面の名前も読む）
- 部品：`site/sb.js`（Supabase へのつなぎ方。オフィスと設定画面で共通）、`site/settings.js`・`settings.css`（設定画面）、`site/office-settings.js`（オフィスへの反映）

## ルーティン
右パネルの第3区画は「ルーティン」（るるの定期作業）。毎日／毎週／毎月に分けて時刻と内容を出し、今の時刻から見て次に来る1件を強調する。時刻になるとラスカるるがひとこと言う。中身は設定画面で直す。

## タスク（Supabase）
右パネルの「タスク」は Supabase に保存する（朝刊・AIチャット・投稿予定は state.json のまま）。

- 保存先：TRUST BBS (dev) の `office_tasks`（オフィス専用の表。BBS の表とはつながっていない）
- だれでも一覧を見られる。追加・完了チェック・文の修正・削除は、ログインした人のうち名簿 `office_editors` に入っている人だけ（RLS で守る）
- ログインは2人で使う共用アカウント1つ。一度ログインすると、その端末ではログインしたまま
- 変化は Realtime ですぐ全員の画面に届き、担当のキャラが反応する。机の前には、まだ終わっていない件数が出る（期限切れがあると赤）
- 表の作り方：`supabase/office_tasks.sql`
- 画面の処理：`site/tasks.js`（設定は `site/config.js` の `supabase`。key は公開用の鍵で、ページに出してよいもの）

### 共用アカウントの足し方
1. Supabase の管理画面で TRUST BBS (dev) を開き、Authentication → Users → Add user → Create new user
2. メールとパスワードを入れ、「Auto Confirm User」にチェックを入れて作る（メールとパスワードはリポに書かない）
3. 作ったユーザーの User UID を名簿に入れる（SQL Editor で）：
   `insert into public.office_editors(user_id) values ('<User UID>');`

### 別のプロジェクトへ分けるとき
新しいプロジェクトで `supabase/office_tasks.sql` を流し、タスクの行を移し、共用アカウントを作り直して名簿に入れ、`site/config.js` の url と key を書き換えてデプロイする。最後に TRUST BBS (dev) から `office_` の表と `office_private` スキーマを消す。
