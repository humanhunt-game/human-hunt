// 主催画面の「大まかな予想」。
// 以前のエージェント・シミュレーション（ハンター300〜1万人、○の半径1〜10km、5時間のゲーム）の結果表 grid3.json を引いて、
// 今の設定（人数・○の大きさ・間隔・確保の範囲・時間）に近い条件の結果から予想する。
// 人数が300人より少ないときは「○の面積あたりの人数（密度）」が同じ条件に置き換えて引く。
const RADII = [1000, 3000, 10000], NS = [300, 1000, 3000, 10000], INTS = [30, 60, 120], SRS = [5, 10, 30], FRS = [20, 50, 200, 500];
let GRID = null;
export async function loadGrid() {
  if (GRID) return GRID;
  try { GRID = await (await fetch('grid3.json')).json(); } catch (e) { GRID = null; }
  return GRID;
}

function bracketLog(arr, v) {
  if (v <= arr[0]) return [0, 0, 0];
  if (v >= arr[arr.length - 1]) return [arr.length - 1, arr.length - 1, 0];
  let i = 0; while (arr[i + 1] < v) i++;
  return [i, i + 1, (Math.log(v) - Math.log(arr[i])) / (Math.log(arr[i + 1]) - Math.log(arr[i]))];
}

// シミュレーション表を引く（元の予報ページと同じ引き方）
function sim(N, radius, interval, range, frags) {
  // 表の範囲（300〜1万人・半径1〜10km）の外は、○の面積あたりの人数（密度）が同じ組み合わせに置き換える
  let n = N, r = radius;
  if (n < 300) { r = r * Math.sqrt(300 / n); n = 300; }
  if (n > 10000) { r = r * Math.sqrt(10000 / n); n = 10000; }
  if (r < 1000) { n = n * (1000 / r) ** 2; r = 1000; }
  if (r > 10000) { n = n * (10000 / r) ** 2; r = 10000; }
  n = Math.min(10000, Math.max(300, n));
  const [n0, n1, nt] = bracketLog(NS, n), [r0, r1, rt] = bracketLog(RADII, r), [s0, s1, stt] = bracketLog(SRS, range), [f0, f1, ft] = bracketLog(FRS, frags);
  let spp = 0; const samples = [];
  for (const [ni, nw] of [[n0, 1 - nt], [n1, nt]]) for (const [ri, rw] of [[r0, 1 - rt], [r1, rt]]) for (const [si, sw] of [[s0, 1 - stt], [s1, stt]]) for (const [fi, fw] of [[f0, 1 - ft], [f1, ft]]) {
    const w = nw * rw * sw * fw; if (w <= 0) continue;
    const c = GRID[`${RADII[ri]}_${interval}_${SRS[si]}_${NS[ni]}_${FRS[fi]}`];
    if (!c) continue;
    spp += w * c.scans / NS[ni];
    c.caps.forEach((x) => samples.push({ c: x, w: w / c.caps.length }));
  }
  return { spp, samples };
}

// シミュレーションの○の時刻（開始30分後から、最後の1時間は20分ごと、5時間で終わり）
function simRoundTimes(interval) {
  const out = [];
  for (let t = 30; t < 300;) { out.push(t); t += t >= 240 ? 20 : interval; }
  return out;
}

// rounds: [{t, r}]（アプリの○の予定）, start/end: ミリ秒, N: ハンター数, captureR: m, frags: 小さい○に必要なかけら
export function forecast({ N, rounds, start, end, captureR, frags = 20 }) {
  if (!GRID || !rounds || !rounds.length || !N) return null;
  const D = (end - start) / 60000;
  const ours = rounds.map((r) => (r.t - start) / 60000);
  // ○の大きさ：決着がつきやすい後半の○を重く見て、半径の中央値を使う
  const rs = rounds.map((r) => r.r).slice().sort((a, b) => a - b);
  const radius = rs[Math.floor(rs.length / 2)];
  const gaps = ours.slice(1).map((t, i) => t - ours[i]);
  const avgGap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : D;
  // ○の間隔は、シミュレーションの「○の数」がこちらに近いものを選ぶ
  let interval = 60, best = 1e9;
  for (const I of INTS) { const d = Math.abs(simRoundTimes(I).length - ours.length); if (d < best) { best = d; interval = I; } }
  const range = Math.min(30, Math.max(5, captureR));
  // 表は1条件あたり数回分しかないので、広さを少しずつ変えた結果を混ぜてならす
  const sm = { spp: 0, samples: [] };
  const FAC = [0.7, 0.84, 1, 1.19, 1.42];
  for (const k of FAC) {
    const one = sim(N, radius * k, interval, range, Math.max(20, frags));
    sm.spp += one.spp / FAC.length;
    one.samples.forEach((x) => sm.samples.push({ c: x.c, w: x.w / FAC.length }));
  }
  // 時刻の対応：○の回数をそろえて、シミュレーションの分をこちらの分に直す
  const st = simRoundTimes(interval);
  const K = Math.min(ours.length, st.length);
  const simEnd = K < st.length ? st[K] : 300;
  const toOurs = (m) => {
    const xs = [0, ...st.slice(0, K), simEnd], ys = [0, ...ours.slice(0, K), D];
    for (let i = 0; i < xs.length - 1; i++) if (m <= xs[i + 1]) return ys[i] + ((m - xs[i]) / Math.max(1e-9, xs[i + 1] - xs[i])) * (ys[i + 1] - ys[i]);
    return D;
  };
  const tot = sm.samples.reduce((a, x) => a + x.w, 0) || 1;
  const hits = sm.samples.filter((x) => x.c != null && x.c <= simEnd).sort((a, b) => a.c - b.c);
  const pCap = hits.reduce((a, x) => a + x.w, 0) / tot;
  const q = (p) => { const ht = hits.reduce((a, x) => a + x.w, 0); let acc = 0; for (const x of hits) { acc += x.w; if (acc >= p * ht) return toOurs(x.c); } return null; };
  const scansPer = sm.spp * Math.min(1, D / 300); // スキャンは歩いた時間に比例するので、実際の分数で割り戻す
  return { pCap, early: q(0.25), median: q(0.5), late: q(0.75), scansPer, N, D };
}

// 五分五分に近い「最初の○の半径」を探す（makeRounds はアプリの○の作り方）
export function suggestR0({ N, start, durMin, firstMin, captureR, frags, makeRounds }) {
  if (!GRID) return null;
  let bestR = null, bestD = 1;
  for (const r0 of [100, 150, 200, 300, 400, 500, 600, 800, 1000, 1500, 2000, 3000, 5000]) {
    const rounds = makeRounds(start, durMin, firstMin, r0);
    const f = forecast({ N, rounds, start, end: start + durMin * 60000, captureR, frags });
    if (!f) continue;
    const d = Math.abs(f.pCap - 0.5);
    if (d < bestD) { bestD = d; bestR = r0; }
  }
  return bestR;
}
