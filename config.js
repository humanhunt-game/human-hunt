// HUMAN HUNT プロトタイプ設定
// Firebase のプロジェクトを作ったら、下の firebase に「ウェブアプリの構成」を貼り付けてください。
// 空のままなら、端末の中だけで動く「デモモード」になります。
export const CONFIG = {
  firebase: {
    // apiKey: "...",
    // authDomain: "...",
    // projectId: "...",
    // appId: "...",
  },
};

// ゲームの決まり（テスト用の値）
export const RULES = {
  startPoints: 1000,   // 参加時にもらえる仮ポイント
  scanCost: 50,        // スキャン1回のポイント
  kakeraNeed: 5,       // 小さい○に必要なかけら
  scanCooldownSec: 5,  // 連打防止
  minCaptureM: 5,      // 確保の範囲の下限
};
