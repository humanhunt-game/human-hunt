// HUMAN HUNT プロトタイプ設定
export const CONFIG = {
  firebase: {
    apiKey: "AIzaSyBAdPdH2hvYn4Um2p41O9m0H-P57yyW494",
    authDomain: "humanhunt-a0fa5.firebaseapp.com",
    projectId: "humanhunt-a0fa5",
    storageBucket: "humanhunt-a0fa5.firebasestorage.app",
    messagingSenderId: "779405658865",
    appId: "1:779405658865:web:d0b9d82a4dfdfe47373750",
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
