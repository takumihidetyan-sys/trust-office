// みんなのオフィスの設定
// state.json の置き場所（GitHubの公開リポ）。リポを作ったら owner と repo を入れる。
// 空のままなら、このページと同じ場所の state.json だけを読む。
window.OFFICE_CONFIG = {
  owner: "takumihidetyan-sys",
  repo: "trust-office",
  branch: "main",
  path: "site/state.json",
  pollMs: 60000
};
