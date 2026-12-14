// みんなのオフィスの設定
// state.json の置き場所（GitHubの公開リポ）。リポを作ったら owner と repo を入れる。
// 空のままなら、このページと同じ場所の state.json だけを読む。
window.OFFICE_CONFIG = {
  owner: "takumihidetyan-sys",
  repo: "trust-office",
  branch: "main",
  path: "site/state.json",
  pollMs: 60000,
  // 発信の案内ページ（3アカウントへの行き先ボタン）。代表が決めたら https:// から入れる。空のあいだは「準備中」と出す
  guideUrl: "",
  // タスクの保存先（Supabase）。key は公開用の鍵（ページに出してよいもの）。
  // 書き込みはログインした人のうち、名簿（office_editors）に入っている人だけ。
  supabase: {
    url: "https://yzfepkjpsojubqjraqtq.supabase.co",
    key: "sb_publishable_N6D-PXohVzp_udjeC83fIw_R9RK-jNI"
  }
};
