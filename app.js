import { CONFIG, RULES } from './config.js';
import { makeFirebaseStore, makeLocalStore } from './store.js';
import { createMap, DEFAULT } from './map.js';
import { loadGrid, forecast, suggestR0 } from './forecast.js';

// ---------- 小道具 ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
export function dist(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function offset(lat, lng, dx, dy) {
  return { lat: lat + dy / 111320, lng: lng + dx / (111320 * Math.cos(rad(lat))) };
}
// 中心を (lat,lng) から最大 maxD m ずらした点。円の半径 > maxD なら元の点は必ず円の中に入る
function jitter(lat, lng, maxD) {
  const a = Math.random() * 2 * Math.PI, d = maxD * Math.sqrt(Math.random());
  return offset(lat, lng, Math.cos(a) * d, Math.sin(a) * d);
}
export function makeRounds(start, durMin, firstMin, r0) {
  const end = start + durMin * 60000;
  const out = [];
  let t = start + firstMin * 60000, r = r0, gap = Math.max(5, (durMin - firstMin) * 0.25);
  while (t < end && out.length < 40) {
    out.push({ t, r: Math.round(r) });
    r = Math.max(60, r * 0.72);
    t += gap * 60000;
    gap = Math.max(5, gap * 0.8);
  }
  return out;
}
const pad = (n) => String(n).padStart(2, '0');
const hm = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function left(ms) {
  if (ms <= 0) return '0:00';
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
}
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('out'), 2600);
  setTimeout(() => t.remove(), 3200);
}
// 懸賞：数字（円）で持つ。昔の手配書の「1万円」のような書き方も読めるようにする
function yenOf(e) {
  if (!e) return 0;
  if (typeof e.bountyYen === 'number') return e.bountyYen;
  const s = String(e.bounty || '').replace(/[,，\s円]/g, '');
  const m = s.match(/([\d.]+)(万|千)?/);
  if (!m) return 0;
  return Math.round(Number(m[1]) * (m[2] === '万' ? 10000 : m[2] === '千' ? 1000 : 1));
}
function yenText(v) {
  if (!v) return '';
  if (v >= 10000) return `${(Math.round(v / 1000) / 10).toString().replace(/\.0$/, '')}万円`;
  return `${v.toLocaleString()}円`;
}
function phase(e, now) {
  if (!e) return 'none';
  if (e.status === 'cancelled') return 'cancelled';
  if (e.status === 'captured') return 'captured';
  if (e.status === 'escaped' || now >= e.end) return 'escaped';
  if (now < e.start) return 'before';
  return 'live';
}

// ---------- 起動 ----------
let store;
let me = { name: '' };
const app = $('#app');

async function boot() {
  // LINEなどのアプリ内ブラウザで開かれたら、いつものブラウザ（Safariなど）で開き直す。
  // アプリ内ブラウザはログイン状態が別になり、作ったアカウントに入れないため
  try {
    const ua = navigator.userAgent || '';
    const u = new URL(location.href);
    if (/\bLine\//i.test(ua)) {
      if (!u.searchParams.has('openExternalBrowser')) {
        u.searchParams.set('openExternalBrowser', '1');
        location.replace(u.toString());
        return;
      }
      // 切り替わらずにLINEの中に残ったときは、開き直し方を案内する
      if (!sessionStorage.getItem('hh_line_ok')) {
        app.innerHTML = `<div class="pad center">
          <p class="logo big">HUMAN <b>HUNT</b></p>
          <h2>Safari（いつものブラウザ）で開いてください</h2>
          <p class="small">LINEの中のブラウザでは、いつものアカウントに入れません。</p>
          <ol class="small" style="text-align:left;line-height:1.9">
            <li>画面の右上（または右下）の「<b>︙</b>」か「<b>共有</b>」のボタンをタップ</li>
            <li>「<b>Safariで開く</b>」または「<b>ブラウザで開く</b>」をタップ</li>
          </ol>
          <div class="links small"><button class="link" id="lineok">このまま続ける（LINEの中で新しく始める）</button></div></div>`;
        $('#lineok').onclick = () => { try { sessionStorage.setItem('hh_line_ok', '1'); } catch (e) {} location.reload(); };
        return;
      }
    }
  } catch (e) {}
  const demoForced = new URLSearchParams(location.search).get('demo') === '1';
  const hasFb = CONFIG.firebase && CONFIG.firebase.apiKey;
  if (!hasFb && !demoForced && !window.HH_NO_LEAFLET) return viewSetup();
  try {
    store = hasFb && !demoForced ? await makeFirebaseStore(CONFIG.firebase) : makeLocalStore();
  } catch (e) {
    console.warn(e);
    app.innerHTML = `<div class="pad"><h2>サーバーにつながりませんでした</h2><p class="muted">${esc(e.message)}</p><p><a class="btn" href="?demo=1">デモモードで開く</a></p></div>`;
    return;
  }
  window.HH = { store };
  await loadMe();
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest('a[href^="#/"]');
    if (!a) return;
    ev.preventDefault();
    go(a.getAttribute('href'));
  });
  if (store.mode === 'demo') startDemoReferees();
  route();
}
async function loadMe() {
  me = (store.uid && (await store.get(`users/${store.uid}`))) || { name: '' };
}
let curRoute = '#/';
function go(h) { curRoute = h; route(); }

// ---------- 公開直後の設定画面 ----------
async function viewSetup() {
  let rules = '';
  try { rules = await (await fetch('firestore.rules')).text(); } catch (e) {}
  app.innerHTML = `<div class="pad form">
    <p class="logo big">HUMAN <b>HUNT</b></p>
    <h2>あと少しで公開できます</h2>
    <p class="small">このページは公開できています。Firebase（みんなのデータを置く場所）とつなぐと、みんなで遊べるようになります。手順は README_setup.txt を見てください。</p>
    <div class="card"><h3>1. Firestore のルール</h3><p class="small">Firebase の「Firestore Database」→「ルール」に、これを全部貼り付けて「公開」。</p>
      <textarea id="rl" class="code" readonly>${esc(rules || 'firestore.rules が読めませんでした')}</textarea><button class="btn" id="crl">ルールをコピー</button></div>
    <div class="card"><h3>2. config.js を作る</h3><p class="small">Firebase の「プロジェクトの設定」→ ウェブアプリの <b>firebaseConfig</b> の部分をまるごとここに貼り付けてください。</p>
      <textarea id="fc" class="code" placeholder="const firebaseConfig = { apiKey: ... };"></textarea>
      <button class="btn red" id="mk">config.js の中身を作る</button>
      <div id="out" hidden><p class="small">GitHub で config.js を開き、鉛筆マークで編集 → 中身を全部消してこれを貼り付け →「Commit changes」。</p><textarea id="cj" class="code" readonly></textarea><button class="btn" id="ccj">config.js の中身をコピー</button></div></div>
    <p><a class="btn ghost" href="?demo=1">デモモードで試す</a></p></div>`;
  $('#crl').onclick = () => copyText($('#rl').value, $('#rl'));
  $('#mk').onclick = () => {
    const src = $('#fc').value;
    const cfg = {};
    for (const k of ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId']) {
      const m = src.match(new RegExp(k + '\\s*:\\s*["\']([^"\']+)["\']'));
      if (m) cfg[k] = m[1];
    }
    if (!cfg.apiKey || !cfg.projectId || !cfg.appId) return toast('apiKey・projectId・appId が見つかりません。firebaseConfig をまるごと貼ってください', 'bad');
    $('#cj').value = `// HUMAN HUNT プロトタイプ設定\nexport const CONFIG = {\n  firebase: ${JSON.stringify(cfg, null, 4).replace(/\n}/, '\n  }')},\n};\n\nexport const RULES = ${JSON.stringify(RULES, null, 2)};\n`;
    $('#out').hidden = false;
  };
  $('#ccj').onclick = () => copyText($('#cj').value, $('#cj'));
}

// ---------- 画面の切り替え ----------
let cleanup = [];
function reset() { cleanup.forEach((f) => { try { f(); } catch (e) {} }); cleanup = []; }
function route() {
  reset();
  window.scrollTo(0, 0);
  if (!store.uid) return viewAuth(authMode);
  if (!me.name || !me.handle) return viewName();
  const h = curRoute.replace(/^#/, '');
  if (h === '/new') return viewNew();
  const pu = h.match(/^\/u\/([a-z0-9_]+)/);
  if (pu) return viewProfile(pu[1]);
  const m = h.match(/^\/e\/([\w-]+)/);
  if (m) return viewEvent(m[1]);
  return viewHome();
}

function topbar(back) {
  const demo = store.mode === 'demo'
    ? `<button class="chip" id="who">人を切替</button>` : '';
  setTimeout(() => { const w = $('#who'); if (w) w.onclick = switcher; }, 0);
  return `<header class="top">${back ? '<a class="back" href="#/">‹</a>' : ''}<a href="#/" class="logo">HUMAN <b>HUNT</b></a><span class="sp"></span>${demo}<a class="me" href="#/u/${esc(me.handle || '')}">${esc(me.name)}</a></header>`;
}

// ---------- ログイン／アカウント作成 ----------
let authMode = 'start';
const AUTH_ERR = {
  'auth/email-already-in-use': 'このメールアドレスはもう登録されています。「ログイン」から入ってください',
  'auth/invalid-email': 'メールアドレスの形が正しくありません',
  'auth/weak-password': 'パスワードは6文字以上にしてください',
  'auth/missing-password': 'パスワードを入れてください',
  'auth/invalid-credential': 'メールアドレスかパスワードが違います',
  'auth/wrong-password': 'メールアドレスかパスワードが違います',
  'auth/user-not-found': 'メールアドレスかパスワードが違います',
  'auth/too-many-requests': '何度も失敗したので、少し時間をおいてからもう一度試してください',
  'auth/network-request-failed': '通信できませんでした。電波のよい場所でもう一度試してください',
  'auth/operation-not-allowed': 'メールでのログインがまだオンになっていません（運営者がFirebaseで設定します）',
  'auth/credential-already-in-use': 'このメールアドレスは別のアカウントで使われています',
  'demo/no-mail': 'デモではメールを送れません',
};
const authMsg = (e) => AUTH_ERR[e && e.code] || 'うまくいきませんでした。もう一度試してください';
function viewAuth(mode) {
  authMode = mode;
  const demo = store.mode === 'demo' ? '<p class="muted small">デモモード：アカウントはこの端末の中だけに作られます。</p>' : '';
  if (mode === 'start') {
    app.innerHTML = `<div class="pad center welcome">
      <p class="logo big">HUMAN <b>HUNT</b></p>
      <p class="tag">自分に懸賞をかけて、街に紛れる。<br>手配書を見て、街で探し出す。</p>
      <button class="btn red wide" id="toSign">アカウントを作成</button>
      <button class="btn ghost wide" id="toLogin">ログイン</button>${demo}</div>`;
    $('#toSign').onclick = () => viewAuth('signup');
    $('#toLogin').onclick = () => viewAuth('login');
    return;
  }
  const isSign = mode === 'signup', isReset = mode === 'reset';
  app.innerHTML = `<div class="pad center">
    <p class="logo big">HUMAN <b>HUNT</b></p>
    <h2>${isSign ? 'アカウントを作成' : isReset ? 'パスワードの再設定' : 'ログイン'}</h2>
    ${store.anon && isSign ? '<p class="small">今の端末のアカウント（ニックネーム・ID・フォロー）を、そのまま引き継ぎます。</p>' : ''}
    <form id="af">
      <label class="f">メールアドレス<input id="em" type="email" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false"></label>
      ${isReset ? '' : `<label class="f">パスワード${isSign ? '（6文字以上）' : ''}<input id="pw" type="password" autocomplete="${isSign ? 'new-password' : 'current-password'}"></label>`}
      <p class="err small" id="ae"></p>
      <button class="btn red wide" id="ab">${isSign ? '作成して次へ' : isReset ? '再設定のメールを送る' : 'ログイン'}</button>
    </form>
    <div class="links small">
      ${isSign ? '<button class="link" data-m="login">アカウントをお持ちの方はログイン</button>' : ''}
      ${mode === 'login' ? '<button class="link" data-m="signup">はじめての方はアカウントを作成</button><button class="link" data-m="reset">パスワードを忘れた</button>' : ''}
      ${isReset ? '<button class="link" data-m="login">ログインに戻る</button>' : ''}
      ${store.anon ? '' : '<button class="link" data-m="start">戻る</button>'}
    </div>${demo}</div>`;
  app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => (b.dataset.m === 'start' && store.anon ? go('#/') : viewAuth(b.dataset.m))));
  $('#af').onsubmit = async (ev) => {
    ev.preventDefault();
    const email = $('#em').value.trim();
    const pw = isReset ? '' : $('#pw').value;
    $('#ae').textContent = '';
    if (!email) return ($('#ae').textContent = 'メールアドレスを入れてください');
    $('#ab').disabled = true;
    try {
      if (isReset) { await store.resetPassword(email); toast('再設定のメールを送りました'); viewAuth('login'); return; }
      if (isSign) await store.signUp(email, pw); else await store.signIn(email, pw);
      await loadMe();
      authMode = 'start';
      go('#/');
    } catch (err) {
      console.warn(err);
      $('#ae').textContent = authMsg(err);
      $('#ab').disabled = false;
    }
  };
}
async function logout() {
  await store.signOut();
  me = { name: '' };
  authMode = 'start';
  go('#/');
}

// ---------- アカウント（ニックネームとユーザーID） ----------
const HANDLE_RE = /^[a-z0-9_]{3,15}$/;
function viewName() {
  app.innerHTML = `<div class="pad center">
    <p class="logo big">HUMAN <b>HUNT</b></p>
    <p class="muted">プロフィールを決めましょう</p>
    <label class="f">ニックネーム<input id="nm" maxlength="20" placeholder="例：ハンター1号" autocomplete="off" value="${esc(me.name || '')}"></label>
    <label class="f">ユーザーID（あとから変えられません）<span class="idin"><span>@</span><input id="hd" maxlength="15" placeholder="hunter_01" autocomplete="off" autocapitalize="off" spellcheck="false"></span></label>
    <p class="muted small" id="hdmsg">半角の英小文字・数字・_ で3〜15文字。ほかの人はこのIDであなたを探してフォローできます。</p>
    <button class="btn red wide" id="go">はじめる</button>
    <div class="links small"><button class="link" id="relog">すでにアカウントがある方は、ログインし直す</button></div></div>`;
  $('#relog').onclick = async () => { await logout(); viewAuth('login'); };
  const hd = $('#hd');
  hd.oninput = () => { hd.value = hd.value.toLowerCase().replace(/[^a-z0-9_]/g, ''); };
  $('#go').onclick = async () => {
    const name = $('#nm').value.trim();
    const handle = hd.value.trim();
    if (!name) return toast('ニックネームを入れてください');
    if (!HANDLE_RE.test(handle)) return toast('IDは英小文字・数字・_ で3〜15文字です', 'bad');
    $('#go').disabled = true;
    try {
      const taken = await store.get(`handles/${handle}`);
      if (taken && taken.uid !== store.uid) {
        $('#go').disabled = false;
        $('#hdmsg').innerHTML = `<span class="warn-t">@${esc(handle)} はもう使われています。</span>自分のIDなら、新しく作らずに下の「ログインし直す」から、そのアカウントのメールアドレスでログインしてください。`;
        return;
      }
      if (!taken) await store.set(`handles/${handle}`, { uid: store.uid, t: store.now() });
      me = { name, handle, createdAt: me.createdAt || store.now() };
      await store.set(`users/${store.uid}`, me);
      route();
    } catch (err) {
      console.warn(err);
      $('#go').disabled = false;
      toast(`@${handle} は使えませんでした。別のIDにしてください`, 'bad');
    }
  };
}

// ---------- プロフィール（IDで開く） ----------
function viewProfile(handle) {
  app.innerHTML = `${topbar(true)}<div class="pad" id="pf"><p class="muted">読み込み中…</p></div>`;
  (async () => {
    const h = await store.get(`handles/${handle}`);
    if (!h) { $('#pf').innerHTML = `<p>@${esc(handle)} は見つかりませんでした。</p>`; return; }
    const uid = h.uid, mine = uid === store.uid;
    let user = null, followers = [], following = [], amFollowing = false, events = [];
    const draw = () => {
      if (!user) return;
      const now = store.now();
      const evs = events.filter((e) => e.owner === uid).sort((x, y) => y.start - x.start);
      $('#pf').innerHTML = `<div class="prof">
        <div class="av">${esc((user.name || '?').slice(0, 1))}</div>
        <div><h2>${esc(user.name)}</h2><p class="muted">@${esc(user.handle)}</p></div></div>
        <div class="stats two"><div><span class="muted small">フォロワー</span><b>${followers.length}</b></div><div><span class="muted small">フォロー中</span><b>${following.length}</b></div></div>
        ${mine
          ? `<div class="card"><h3>あなたのID</h3><p class="small">このIDを友だちに教えると、検索してフォローしてもらえます。</p><div class="row"><input id="myid" readonly value="@${esc(user.handle)}"><button class="btn" id="cp">コピー</button></div></div>
             <div class="card"><h3>アカウント</h3>${store.email ? `<p class="small">ログイン中：${esc(store.email)}</p><button class="btn ghost" id="lo">ログアウト</button>` : `<p class="small">メールアドレスを登録すると、機種変更してもログインできます。</p><button class="btn red" id="reg">メールアドレスを登録</button>`}</div>`
          : `<button class="btn ${amFollowing ? '' : 'red'} wide" id="fb">${amFollowing ? 'フォロー中（タップで解除）' : 'フォローする'}</button>`}
        <div class="card"><h3>手配書</h3>${evs.length ? evs.map((e) => `<p><a class="lk" href="#/e/${esc(e.id)}">${esc(e.title)}</a> <span class="muted small">${hm(e.start)}・${{ live: '開催中', before: '開始前', captured: '確保された', escaped: '逃げ切った', cancelled: '中止' }[phase(e, now)]}</span></p>`).join('') : '<p class="muted small">まだありません</p>'}</div>`;
      const fb = $('#fb');
      if (fb) fb.onclick = async () => { fb.disabled = true; if (amFollowing) await unfollow(uid); else await follow(uid); };
      const cp = $('#cp');
      if (cp) cp.onclick = () => copyText('@' + user.handle, $('#myid'));
      const lo = $('#lo');
      if (lo) lo.onclick = logout;
      const rg = $('#reg');
      if (rg) rg.onclick = () => viewAuth('signup');
    };
    cleanup.push(store.watchDoc(`users/${uid}`, (v) => { user = v; draw(); }));
    cleanup.push(store.watchCol('follows', (v) => { followers = v; amFollowing = v.some((f) => f.follower === store.uid); draw(); }, ['target', '==', uid]));
    cleanup.push(store.watchCol('follows', (v) => { following = v; draw(); }, ['follower', '==', uid]));
    cleanup.push(store.watchCol('events', (v) => { events = v; draw(); }, ['owner', '==', uid]));
  })();
}
function copyText(text, input) {
  try { navigator.clipboard.writeText(text).then(() => toast('コピーしました'), () => { input && input.select(); toast('選択したのでコピーしてください'); }); }
  catch (e) { input && input.select(); toast('選択したのでコピーしてください'); }
}

// ---------- ホーム：手配書の一覧 ----------
function viewHome() {
  let events = [], follows = [], joins = [], tab = 'follow';
  try { tab = sessionStorage.getItem('hh_tab') || 'follow'; } catch (e) {}
  app.innerHTML = `${topbar()}
    <form class="search" id="sf"><span>@</span><input id="sq" placeholder="ユーザーIDで探す" autocapitalize="off" spellcheck="false"><button class="btn sm">探す</button></form>
    ${store.anon ? '<div class="banner small">今のアカウントはこの端末だけのものです。<button class="link" id="regb">メールアドレスを登録</button>すると、機種変更してもログインできます。</div>' : ''}
    <div class="tabs"><button data-t="follow">フォロー中</button><button data-t="all">みんなの手配書</button></div>
    <div id="list" class="list"></div>
    <a class="fab" href="#/new">＋ ターゲットとして開催</a>
    ${store.mode === 'demo' ? '<p class="pad muted small">デモモード：右上の「人を切替」で、ターゲットとハンターを1台で行き来できます。<button class="link" id="reset">デモのデータを消す</button></p>' : ''}`;
  const draw = () => {
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    const now = store.now();
    const following = new Set(follows.map((f) => f.target));
    const joined = new Set(joins.map((j) => j.id));
    let list = events.filter((e) => (e.status !== 'cancelled' || e.owner === store.uid) && (tab === 'all' || following.has(e.owner) || e.owner === store.uid));
    const rank = (e) => ({ live: 0, before: 1, captured: 2, escaped: 2, cancelled: 3 }[phase(e, now)]);
    list.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.start - a.start : a.start - b.start));
    if (!list.length) {
      $('#list').innerHTML = `<p class="pad muted">${tab === 'follow' ? 'フォロー中のターゲットの手配書はまだありません。「みんなの手配書」から探してみてください。' : 'まだ手配書がありません。右下から開催できます。'}</p>`;
      return;
    }
    const act = (e) => ['before', 'live'].includes(phase(e, now));
    const myJoin = events.find((e) => joined.has(e.id) && act(e) && e.owner !== store.uid);
    const busyCard = myJoin ? `参加中の手配書「${esc(myJoin.title)}」が終わったら参加できます` : '';
    $('#list').innerHTML = list.map((e) => {
      const p = phase(e, now);
      const own = e.owner === store.uid, fol = following.has(e.owner), jo = joined.has(e.id);
      const st = { live: `<span class="st live">開催中</span>`, before: `<span class="st">${hm(e.start)} 開始</span>`, captured: `<span class="st end">確保された</span>`, escaped: `<span class="st end">逃げ切った</span>`, cancelled: `<span class="st end">中止</span>` }[p];
      let btn;
      if (p === 'cancelled') btn = `<span class="muted small">この手配書は中止になりました</span>`;
      else if (own) btn = `<a class="btn" href="#/e/${e.id}">開催者として開く</a>`;
      else if (p === 'captured' || p === 'escaped') btn = `<a class="btn ghost" href="#/e/${e.id}">結果を見る</a>`;
      else if (jo) btn = `<a class="btn red" href="#/e/${e.id}">開く</a>`;
      else if (busyCard) btn = `<span class="muted small">${busyCard}</span>`;
      else if (fol) btn = `<button class="btn red" data-join="${e.id}">参加する</button>`;
      else btn = `<button class="btn red" data-join="${e.id}" data-follow="1">フォローして参加</button>`;
      const fbtn = own ? '' : `<button class="fol ${fol ? 'on' : ''}" data-fol="${e.owner}">${fol ? 'フォロー中' : 'フォロー'}</button>`;
      return `<div class="wanted">
        <div class="wtop"><span class="w">WANTED</span>${st}</div>
        <div class="wname"><b>${esc(e.ownerName)}</b>${fbtn}</div>
        ${e.ownerHandle ? `<a class="muted small" href="#/u/${esc(e.ownerHandle)}">@${esc(e.ownerHandle)}</a>` : ''}
        <p class="wtitle">${esc(e.title)}</p>
        ${yenOf(e) ? `<p class="bounty">懸賞 ${esc(yenText(yenOf(e)))}</p>` : ''}
        ${e.desc ? `<p class="small">${esc(e.desc)}</p>` : ''}
        <p class="muted small">${hm(e.start)}〜${clock(e.end)}・確保の範囲 ${e.captureR}m・<b class="cnt">参加 ${e.memberCount || 0}人</b></p>
        <div class="row">${btn}</div></div>`;
    }).join('');
  };
  cleanup.push(store.watchCol('events', (v) => { events = v; draw(); }));
  cleanup.push(store.watchCol('follows', (v) => { follows = v; draw(); }, ['follower', '==', store.uid]));
  $('#sf').onsubmit = (ev) => { ev.preventDefault(); const q = $('#sq').value.trim().toLowerCase().replace(/^@/, ''); if (q) go(`#/u/${q}`); };
  cleanup.push(store.watchCol(`users/${store.uid}/joins`, (v) => { joins = v; draw(); }));
  const iv = setInterval(draw, 15000); cleanup.push(() => clearInterval(iv));
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => { tab = b.dataset.t; try { sessionStorage.setItem('hh_tab', tab); } catch (e) {} draw(); }));
  $('#list').onclick = async (ev) => {
    const f = ev.target.closest('[data-fol]');
    if (f) {
      const target = f.dataset.fol;
      if (follows.some((x) => x.target === target)) return toast('フォロー中です');
      await follow(target);
      return toast('フォローしました');
    }
    const j = ev.target.closest('[data-join]');
    if (j) {
      const e = events.find((x) => x.id === j.dataset.join);
      j.disabled = true;
      const busy = await busyWith(e.id);
      if (busy) { j.disabled = false; return toast(`${busy.why === 'host' ? '主催中' : '参加中'}の手配書「${busy.title}」が終わるまで、ほかには参加できません`, 'bad'); }
      if (j.dataset.follow) await follow(e.owner);
      if (await join(e.id)) go(`#/e/${e.id}`); else j.disabled = false;
    }
  };
  const rb = $('#regb');
  if (rb) rb.onclick = () => viewAuth('signup');
  const rs = $('#reset');
  if (rs) rs.onclick = () => { store.reset(); store.setUid(null); me = { name: '' }; stopDemoReferees(); startDemoReferees(); go('#/'); };
}
async function follow(target) {
  await store.set(`follows/${store.uid}_${target}`, { follower: store.uid, target, t: store.now() });
}
async function unfollow(target) {
  await store.del(`follows/${store.uid}_${target}`);
}
// 参加できるのは、開始前か開催中の手配書1つだけ（自分の主催とは同時にできる）
async function busyWith(eid) {
  const now = store.now();
  const active = (e) => e && ['before', 'live'].includes(phase(e, now));
  const joins = await new Promise((res) => { const off = store.watchCol(`users/${store.uid}/joins`, (v) => { setTimeout(() => off(), 0); res(v); }); });
  for (const j of joins) {
    if (j.id === eid) continue;
    const e = await store.get(`events/${j.id}`);
    if (active(e)) return { id: j.id, ...e, why: 'join' };
  }
  return null;
}
async function join(eid) {
  const busy = await busyWith(eid);
  if (busy) {
    toast(busy.why === 'host' ? `主催中の手配書「${busy.title}」が終わるまで、ほかには参加できません` : `参加中の手配書「${busy.title}」が終わるまで、ほかには参加できません`, 'bad');
    return false;
  }
  const m = await store.get(`events/${eid}/members/${store.uid}`);
  if (!m) {
    // 参加と人数のカウントを同時に書く（ルールで「1人1回だけ+1」を確かめる）
    await store.batch([
      { op: 'set', path: `events/${eid}/members/${store.uid}`, data: { name: me.name, joinedAt: store.now(), points: RULES.startPoints, kakera: 0, scans: 0 } },
      { op: 'inc', path: `events/${eid}`, field: 'memberCount' },
    ]);
  }
  await store.set(`users/${store.uid}/joins/${eid}`, { t: store.now() });
  return true;
}

// ---------- 開催する ----------
function viewNew() {
  const d = new Date(store.now() + 10 * 60000);
  const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  app.innerHTML = `${topbar(true)}<div class="pad form">
    <h2>手配書をつくる</h2>
    <label class="f">ひとこと<input id="title" maxlength="40" placeholder="例：渋谷のどこかにいます"></label>
    <label class="f">懸賞（円・テストでは表示だけ。あとから上げられますが、下げられません）<input id="bounty" type="number" min="0" step="1000" inputmode="numeric" placeholder="例：10000"></label>
    <label class="f">手配書に書くこと（開始前に出る）<textarea id="desc" maxlength="120" placeholder="例：今日は黒い服。駅の近くにはいません"></textarea></label>
    <div class="grid2">
      <label class="f">開始<input id="start" type="datetime-local" value="${local}"></label>
      <label class="f">時間（分）<input id="dur" type="number" min="3" value="60"></label>
      <label class="f">最初の○（開始の何分後）<input id="first" type="number" min="0" value="5"></label>
      <label class="f">最初の○の半径（m）<input id="r0" type="number" min="50" value="600"></label>
      <label class="f">確保の範囲（m）<input id="cap" type="number" min="${RULES.minCaptureM}" value="10"></label>
      <label class="f">来そうなハンターの人数<input id="nh" type="number" min="1" value="20"></label>
    </div>
    <p class="muted small">○は時間がたつほど小さく、出る間隔も短くなります。ヒントは開催中にターゲット画面から出せます。</p>
    <div class="card fc" id="fc"><h3>大まかな予想</h3><p class="muted small">計算しています…</p></div>
    <button class="btn red wide" id="mk">開催する</button></div>`;
  const readForm = () => {
    const start = new Date($('#start').value).getTime() || store.now() + 10 * 60000;
    const durMin = Math.max(3, Number($('#dur').value) || 60);
    const firstMin = Math.max(0, Math.min(durMin - 1, Number($('#first').value) || 0));
    const r0 = Math.max(50, Number($('#r0').value) || 600);
    const captureR = Math.max(RULES.minCaptureM, Number($('#cap').value) || 10);
    const N = Math.max(1, Number($('#nh').value) || 20);
    return { start, durMin, firstMin, r0, captureR, N };
  };
  const drawFc = () => {
    const s = readForm();
    const f = forecast({ N: s.N, rounds: makeRounds(s.start, s.durMin, s.firstMin, s.r0), start: s.start, end: s.start + s.durMin * 60000, captureR: s.captureR, frags: RULES.kakeraNeed });
    const box = $('#fc');
    if (!box) return;
    if (!f) { box.innerHTML = '<h3>大まかな予想</h3><p class="muted small">予想のデータを読み込めませんでした。</p>'; return; }
    const pc = Math.round(f.pCap * 100);
    const verdict = f.pCap < 0.35 ? ['ターゲット有利', '逃げ切られやすい設定です'] : f.pCap > 0.65 ? ['ハンター有利', 'すぐ見つかりやすい設定です'] : ['ちょうどいい勝負', '五分五分に近い設定です'];
    const mm = (x) => (x == null ? '-' : `${Math.max(1, Math.round(x))}分`);
    const pts = Math.round(f.scansPer) * RULES.scanCost;
    const sug = suggestR0({ N: s.N, start: s.start, durMin: s.durMin, firstMin: s.firstMin, captureR: s.captureR, frags: RULES.kakeraNeed, makeRounds });
    box.innerHTML = `<h3>大まかな予想 <span class="vchip">${verdict[0]}</span></h3>
      <div class="fcbar"><span style="width:${pc}%"></span></div>
      <div class="fcnums"><div><b>${pc}%</b><span class="muted small">確保される</span></div><div><b>${100 - pc}%</b><span class="muted small">逃げ切る</span></div></div>
      <p class="small">${verdict[1]}。${f.median != null ? `見つかるなら、だいたい<b>開始${mm(f.median)}後</b>（早ければ${mm(f.early)}、遅ければ${mm(f.late)}）。` : ''}</p>
      <p class="small">ハンター1人あたりのスキャンは約${Math.max(1, Math.round(f.scansPer))}回（${pts}pt）。${pts > RULES.startPoints ? `<span class="warn-t">参加時の${RULES.startPoints}ptでは足りなくなる人が出そうです。</span>` : ''}</p>
      ${sug && Math.abs(sug - s.r0) / s.r0 > 0.15 ? `<p class="small">五分五分に近いのは、最初の○の半径が<b>約${sug}m</b>のとき。<button class="link" id="usr">この半径にする</button></p>` : ''}
      <p class="muted small">以前のシミュレーション（数百〜1万人・5時間のゲーム）を、人数と○の広さの比率で置き換えた目安です。少人数・短時間ほどずれやすいので、テストの結果で確かめましょう。</p>`;
    const u = $('#usr');
    if (u) u.onclick = () => { $('#r0').value = sug; drawFc(); };
  };
  ['start', 'dur', 'first', 'r0', 'cap', 'nh'].forEach((k) => $('#' + k).addEventListener('input', drawFc));
  loadGrid().then(drawFc);
  $('#mk').onclick = async () => {
    const title = $('#title').value.trim() || 'どこかにいます';
    const start = new Date($('#start').value).getTime();
    const dur = Math.max(3, Number($('#dur').value) || 60);
    const first = Math.max(0, Math.min(dur - 1, Number($('#first').value) || 0));
    const r0 = Math.max(50, Number($('#r0').value) || 600);
    const cap = Math.max(RULES.minCaptureM, Number($('#cap').value) || 10);
    if (!start) return toast('開始時刻を入れてください');
    const bountyYen = Math.max(0, Math.round(Number($('#bounty').value) || 0));
    const nh = Math.max(1, Number($('#nh').value) || 20);
    const rounds = makeRounds(start, dur, first, r0);
    const f = forecast({ N: nh, rounds, start, end: start + dur * 60000, captureR: cap, frags: RULES.kakeraNeed });
    const ev = {
      owner: store.uid, ownerName: me.name, ownerHandle: me.handle, title, bountyYen, bounty: yenText(bountyYen), desc: $('#desc').value.trim(),
      start, end: start + dur * 60000, captureR: cap, rounds, firstMin: first, r0,
      plan: { hunters: nh, pCap: f ? Math.round(f.pCap * 100) : null, median: f && f.median != null ? Math.round(f.median) : null },
      status: 'scheduled', createdAt: store.now(),
    };
    $('#mk').disabled = true;
    const id = await store.add('events', ev);
    go(`#/e/${id}`);
  };
}

// ---------- 位置 ----------
function startLocation(onPos, map) {
  if (store.mode === 'demo') {
    const uid = store.uid;
    let p = demoPos[uid];
    if (!p) { const j = jitter(DEFAULT[0], DEFAULT[1], 300); p = { ...j, acc: 5 }; }
    const put = (q) => { p = { lat: q.lat, lng: q.lng, acc: 5, t: store.now() }; demoPos[uid] = p; store.set(`pos/${uid}`, p); onPos(p); };
    put(p);
    map.onTap((lat, lng) => put({ lat, lng }));
    window.HH.setPos = (lat, lng) => put({ lat, lng });
    return () => {};
  }
  if (!navigator.geolocation) { toast('この端末では位置情報が使えません', 'bad'); return () => {}; }
  const id = navigator.geolocation.watchPosition(
    (g) => onPos({ lat: g.coords.latitude, lng: g.coords.longitude, acc: Math.round(g.coords.accuracy), t: store.now() }),
    (e) => toast('位置情報を許可してください（' + e.message + '）', 'bad'),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}
// その場で測り直した位置（精度優先・最大 ms ミリ秒待つ）。取れなければ null
function freshFix(ms = 6000) {
  if (store.mode === 'demo' || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((res) => {
    const timer = setTimeout(() => res(null), ms + 500);
    navigator.geolocation.getCurrentPosition(
      (g) => { clearTimeout(timer); res({ lat: g.coords.latitude, lng: g.coords.longitude, acc: Math.round(g.coords.accuracy), t: store.now() }); },
      () => { clearTimeout(timer); res(null); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: ms },
    );
  });
}
const better = (a, b) => (!a ? b : !b ? a : (b.acc ?? 999) <= (a.acc ?? 999) || b.t - a.t > 15000 ? b : a);
async function keepAwake() {
  try { const l = await navigator.wakeLock.request('screen'); cleanup.push(() => l.release()); } catch (e) {}
}

// ---------- イベント画面 ----------
function viewEvent(id) {
  let shown = null;
  app.innerHTML = `${topbar(true)}<div id="ev"><p class="pad muted">読み込み中…</p></div>`;
  let ev = null, member = undefined;
  const pick = () => {
    if (!ev || member === undefined) return;
    const now = store.now();
    const p = phase(ev, now);
    const role = ev.owner === store.uid ? 'target' : member ? 'hunter' : 'guest';
    const kind = p === 'cancelled' ? 'cancelled' : p === 'captured' || p === 'escaped' ? 'result' : role;
    if (kind === shown) return;
    shown = kind;
    sub.forEach((f) => f()); sub = [];
    const box = $('#ev');
    if (kind === 'cancelled') { box.innerHTML = `<div class="pad"><h2 class="res">中止</h2><p>${esc(ev.ownerName)} さんの手配書「${esc(ev.title)}」は中止になりました。</p><p><a class="btn" href="#/">ホームへ</a></p></div>`; return; }
    if (kind === 'result') return viewResult(id, ev, box);
    if (kind === 'target') return viewTarget(id, () => ev, box);
    if (kind === 'hunter') return viewHunter(id, () => ev, box);
    return viewGuest(id, ev, box);
  };
  let sub = [];
  cleanup.push(() => sub.forEach((f) => f()));
  cleanup.push(store.watchDoc(`events/${id}`, (v) => { ev = v ? { id, ...v } : null; if (!v) { $('#ev').innerHTML = '<p class="pad">見つかりません</p>'; return; } pick(); }));
  cleanup.push(store.watchDoc(`events/${id}/members/${store.uid}`, (v) => { member = v; pick(); }));
  const iv = setInterval(pick, 1000); cleanup.push(() => clearInterval(iv));
  // 子の画面が登録する後片付け
  window.HH.sub = (f) => sub.push(f);
}
const addSub = (f) => window.HH.sub(f);

function rulesBox(e) {
  return `<div class="card"><h3>ルール</h3><ol class="small">
    <li>開始すると、ターゲットがいる場所を含む<b>○</b>が地図に出ます（最初は ${e.rounds[0] ? clock(e.rounds[0].t) : '-'}、全${e.rounds.length}回）</li>
    <li>ターゲットは<b>ヒント</b>を好きなときに出します</li>
    <li>似た人の近くで<b>スキャン</b>（1回 ${RULES.scanCost}pt・参加時に ${RULES.startPoints}pt）</li>
    <li>${e.captureR}m 以内（GPSの誤差の分、最大${CAPTURE_MARGIN_MAX}mまで広げて判定）にターゲットがいれば<b>確保</b>。外れると<b>かけら</b>が1つ。${RULES.kakeraNeed}つで次の○と一緒に<b>小さい○</b>が届く</li>
    <li>${clock(e.end)} まで逃げ切ればターゲットの勝ち</li></ol></div>`;
}

function viewGuest(id, e, box) {
  box.innerHTML = `<div class="pad"><div class="wanted big">
    <div class="wtop"><span class="w">WANTED</span></div>
    <div class="wname"><b>${esc(e.ownerName)}</b></div>
    <p class="wtitle">${esc(e.title)}</p>${yenOf(e) ? `<p class="bounty">懸賞 ${esc(yenText(yenOf(e)))}</p>` : ''}
    ${e.desc ? `<p>${esc(e.desc)}</p>` : ''}<p class="muted small">${hm(e.start)}〜${clock(e.end)}</p>
    <p class="small"><b class="cnt" id="gc">参加 ${e.memberCount || 0}人</b></p>
    <div class="row"><button class="btn red" id="jn">参加する</button></div></div>${rulesBox(e)}</div>`;
  addSub(store.watchDoc(`events/${id}`, (v) => { const g = $('#gc'); if (g && v) g.textContent = `参加 ${v.memberCount || 0}人`; }));
  let following = false;
  addSub(store.watchDoc(`follows/${store.uid}_${e.owner}`, (v) => { following = !!v; $('#jn').textContent = following ? '参加する' : 'フォローして参加'; }));
  $('#jn').onclick = async () => {
    $('#jn').disabled = true;
    const busy = await busyWith(id);
    if (busy) { $('#jn').disabled = false; return toast(`${busy.why === 'host' ? '主催中' : '参加中'}の手配書「${busy.title}」が終わるまで、ほかには参加できません`, 'bad'); }
    if (!following) await follow(e.owner);
    if (!(await join(id))) $('#jn').disabled = false;
  };
}

function statusBar(e, now) {
  const p = phase(e, now);
  const cnt = `<span>参加 ${e.memberCount || 0}人</span>`;
  if (p === 'before') return `<b>開始まで ${left(e.start - now)}</b>${cnt}`;
  const next = e.rounds.find((r) => r.t > now);
  return `<b>残り ${left(e.end - now)}</b>${next ? `<span>次の○まで ${left(next.t - now)}</span>` : '<span>最後の○が出ています</span>'}${cnt}`;
}
function latestCircle(circles) {
  return circles.filter((c) => !c.skip).sort((a, b) => b.k - a.k)[0] || null;
}

// ---- ハンター ----
function viewHunter(id, getE, box) {
  box.innerHTML = `<div class="live">
    <div class="sbar" id="sb"></div>
    <div class="mapwrap"><div id="map" class="map"></div>
      <button class="scan" id="scan">SCAN</button>
      <button class="toc" id="toc" title="○へ移動">○</button>
      <button class="loc" id="loc" title="自分の位置へ">◎</button></div>
    <div class="panel">
      <p class="bounty-l" id="hb2"></p>
      <div class="stats"><div><span class="muted small">ポイント</span><b id="pt">-</b></div><div><span class="muted small">かけら</span><b id="kk">-</b></div><div><span class="muted small">スキャン</span><b id="sc">-</b></div></div>
      ${store.mode === 'demo' ? '<p class="muted small">デモ：地図をタップすると自分がそこへ移動します</p>' : ''}
      <div class="card"><h3>ヒント</h3><div id="hints" class="muted small">まだありません</div></div>
      <div id="rules"></div>
    </div></div>`;
  const map = createMap($('#map'));
  addSub(() => map.destroy());
  let pos = null, member = null, circles = [], smalls = [], myScans = [], fitted = false, lastScanAt = 0, lastTrail = 0;
  const seen = new Set();
  let pending = 0; // 判定待ちのスキャン数（かけら欄に「…」を出す）
  const draw = () => {
    const e = getE(), now = store.now();
    $('#sb').innerHTML = statusBar(e, now);
    const c = latestCircle(circles);
    if (c) map.set('c', { type: 'circle', lat: c.lat, lng: c.lng, r: c.r, color: '#E8402A', dash: true }); else map.remove('c');
    const s = smalls.sort((a, b) => b.k - a.k)[0];
    if (s && c && s.k === c.k) map.set('s', { type: 'circle', lat: s.lat, lng: s.lng, r: s.r, color: '#F2C744', fill: 0.18 }); else map.remove('s');
    if (pos) {
      if (store.mode !== 'demo' && pos.acc) map.set('acc', { type: 'circle', lat: pos.lat, lng: pos.lng, r: pos.acc, color: '#3D8BFF', weight: 1, fill: 0.12 });
      map.set('me', { type: 'point', lat: pos.lat, lng: pos.lng, color: '#3D8BFF', label: '自分' });
    }
    if (!fitted && c) { map.fit(); fitted = true; }
    const live = phase(e, now) === 'live';
    const btn = $('#scan');
    const cool = now - lastScanAt < RULES.scanCooldownSec * 1000 * (store.speed || 1);
    btn.disabled = !live || !pos || cool || (member && member.points < RULES.scanCost);
    btn.textContent = !live ? (phase(e, now) === 'before' ? '開始前' : '終了') : member && member.points < RULES.scanCost ? 'pt不足' : 'SCAN';
    if (member) { $('#pt').textContent = member.points; $('#kk').textContent = `${member.kakera}/${RULES.kakeraNeed}${pending ? '…' : ''}`; $('#sc').textContent = member.scans; }
    // 足あと（あとで再生する用）
    if (live && pos && now - lastTrail > 30000) { lastTrail = now; store.push(`events/${id}/htrail/${store.uid}`, 'pts', { lat: pos.lat, lng: pos.lng, acc: pos.acc ?? null, t: now }, { uid: store.uid, name: me.name }); }
  };
  $('#rules').innerHTML = rulesBox(getE());
  let follow = true;
  map.onUserPan(() => { follow = false; });
  addSub(startLocation((p) => { const first = !pos; pos = p; if (first) map.center(p.lat, p.lng, true); else if (follow && store.mode !== 'demo') map.center(p.lat, p.lng); draw(); }, map));
  addSub(store.watchDoc(`events/${id}/members/${store.uid}`, (v) => { member = v; draw(); }));
  addSub(store.watchCol(`events/${id}/circles`, (v) => {
    const had = circles.length; circles = v; if (v.length > had && had) { toast('新しい○が出ました'); fitted = false; } draw();
  }));
  addSub(store.watchCol(`events/${id}/small`, (v) => { const had = smalls.length; smalls = v; if (v.length > had) toast('かけらがたまって、小さい○が届きました', 'gold'); draw(); }, ['uid', '==', store.uid]));
  addSub(store.watchCol(`events/${id}/hints`, (v) => {
    v.sort((a, b) => b.t - a.t);
    $('#hints').innerHTML = v.length ? v.map((h) => `<p><span class="muted">${clock(h.t)}</span> ${esc(h.text)}</p>`).join('') : 'まだありません';
  }));
  addSub(store.watchCol(`events/${id}/scans`, (v) => {
    myScans = v;
    for (const s of v) {
      if (!s.result || seen.has(s.id)) continue;
      seen.add(s.id);
      pending = Math.max(0, pending - 1);
      if (store.now() - (s.judgedAt || 0) > 20000 * (store.speed || 1)) continue;
      if (s.result === 'hit') toast('確保！', 'gold');
      else if (s.result === 'miss') toast('はずれ。かけら +1');
      else if (s.result === 'nopoints') toast('ポイントが足りません', 'bad');
      else toast('スキャンできませんでした', 'bad');
    }
  }, ['uid', '==', store.uid]));
  $('#scan').onclick = async () => {
    if (!pos) return;
    lastScanAt = store.now();
    pending++;
    draw();
    // スキャンの瞬間に位置を測り直す（歩いた直後の古い位置で判定しないように）
    if (store.mode !== 'demo') { toast('位置を測っています…'); pos = better(pos, await freshFix(4000)); }
    const sentAt = store.now();
    await store.add(`events/${id}/scans`, { uid: store.uid, name: me.name, lat: pos.lat, lng: pos.lng, acc: pos.acc ?? null, t: sentAt, result: null });
    toast('スキャン中…');
    setTimeout(() => { if (pending > 0 && store.now() - sentAt > 12000 * (store.speed || 1)) toast('ターゲットの端末から返事がありません。ターゲットの画面が閉じているかもしれません', 'bad'); }, 13000);
  };
  $('#loc').onclick = () => { if (pos) { follow = true; map.center(pos.lat, pos.lng, true); } };
  $('#toc').onclick = () => {
    if (!map.has('c')) return toast('まだ○は出ていません');
    follow = false;
    map.fit(map.has('s') ? ['s', 'c'] : ['c']);
  };
  let lastYen = null;
  addSub(store.watchDoc(`events/${id}`, (v) => {
    if (!v) return;
    const y = yenOf(v);
    $('#hb2').textContent = y ? `懸賞 ${yenText(y)}` : '';
    if (lastYen != null && y > lastYen) toast(`懸賞が${yenText(y)}に上がりました！`, 'gold');
    lastYen = y;
  }));
  const iv = setInterval(draw, 1000); addSub(() => clearInterval(iv));
  keepAwake();
}

// ---- ターゲット（判定もこの端末が行う） ----
function viewTarget(id, getE, box) {
  box.innerHTML = `<div class="live">
    <div class="sbar" id="sb"></div>
    <div class="mapwrap"><div id="map" class="map"></div><button class="toc" id="toc" title="○へ移動">○</button><button class="loc" id="loc" title="自分の位置へ">◎</button></div>
    <div class="panel">
      <p class="warn small">${store.mode === 'demo' ? 'デモでは、○を出す・スキャンを判定する審判がこの端末の中で自動で動きます。' : 'この画面を開いたままにしてください。○を出す・スキャンを判定するのはこの端末です。'}</p>
      <div class="stats"><div><span class="muted small">ハンター</span><b id="hn">0</b></div><div><span class="muted small">スキャン（10分）</span><b id="s10">0</b></div><div><span class="muted small">確保の範囲</span><b>${getE().captureR}m</b></div></div>
      ${store.mode === 'demo' ? '<p class="muted small">デモ：地図をタップすると自分（ターゲット）がそこへ移動します</p>' : ''}
      <div class="card"><h3>ヒントを出す</h3>
        <div class="row"><input id="ht" maxlength="40" placeholder="例：赤いキャップ"><button class="btn red" id="hb">出す</button></div>
        <p class="muted small">一度出したヒントは変えられません。</p><div id="hints" class="small"></div></div>
      <div id="rules"></div>
      <div class="card"><h3>テスト用：直近のスキャン</h3><p class="muted small">ターゲットにだけ見えます。距離はGPSで測った値です。「判定の距離」は、確保の範囲にGPSの誤差の分を足したものです。</p><div id="slog" class="small"><p class="muted">まだありません</p></div><p class="small" id="gpsst"></p></div>
      <div class="card"><h3>あなたの設定</h3><div id="cfg" class="small"></div></div>
      <div class="card"><h3>懸賞を上げる</h3><p class="small">今の懸賞：<b id="cb"></b>。懸賞は上げることはできますが、下げることはできません。上げるとハンター全員に知らせます。</p>
        <div class="row"><input id="nb" type="number" min="0" step="1000" inputmode="numeric" placeholder="新しい金額（円）"><button class="btn red" id="ub">上げる</button></div>
        <p class="err small" id="be"></p></div>
      <div class="card"><h3>中止する</h3><p class="small">天気や体調などで続けられないときは、手配書を中止できます。参加しているハンターにも「中止」と表示されます。</p>
        <div id="cx"><button class="btn ghost" id="cx1">この手配書を中止する</button></div></div>
    </div></div>`;
  const drawCfg = () => {
    const e = getE();
    const rows = [
      ['ひとこと', esc(e.title)],
      ['懸賞', esc(yenText(yenOf(e)) || 'なし') + (e.bountyLog && e.bountyLog.length ? `（${e.bountyLog.length}回アップ）` : '')],
      ['手配書の文', esc(e.desc || 'なし')],
      ['時間', `${hm(e.start)}〜${clock(e.end)}（${Math.round((e.end - e.start) / 60000)}分）`],
      ['確保の範囲', `${e.captureR}m`],
      ['○', `全${e.rounds.length}回：` + e.rounds.map((r) => `${clock(r.t)} ${r.r}m`).join('、')],
      ['予想（開催時）', e.plan ? `ハンター${e.plan.hunters}人で、確保${e.plan.pCap ?? '-'}%${e.plan.median != null ? `・見つかるなら開始${e.plan.median}分後ごろ` : ''}` : '—'],
    ];
    $('#cfg').innerHTML = `<table>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
    $('#cb').textContent = yenText(yenOf(e)) || 'なし';
  };
  addSub(store.watchDoc(`events/${id}`, () => setTimeout(drawCfg, 0)));
  drawCfg();
  $('#ub').onclick = async () => {
    const e = getE(), cur = yenOf(e), nv = Math.round(Number($('#nb').value) || 0);
    $('#be').textContent = '';
    if (!nv) return ($('#be').textContent = '新しい金額を入れてください');
    if (nv <= cur) return ($('#be').textContent = `今の懸賞（${yenText(cur) || '0円'}）より高い金額にしてください。懸賞は下げられません`);
    $('#ub').disabled = true;
    try {
      await store.update(`events/${id}`, { bountyYen: nv, bounty: yenText(nv), bountyLog: [...(e.bountyLog || []), { from: cur, to: nv, t: store.now() }] });
      $('#nb').value = '';
      toast(`懸賞を${yenText(nv)}に上げました`);
    } catch (err) { console.warn(err); $('#be').textContent = '上げられませんでした。もう一度試してください'; }
    $('#ub').disabled = false;
  };
  addSub(store.watchCol(`events/${id}/scanlog`, (v) => {
    const rows = v.sort((x, y) => y.t - x.t).slice(0, 10);
    $('#slog').innerHTML = rows.length ? `<table><tr><th>時刻</th><th>名前</th><th>距離</th><th>判定の距離</th><th>誤差 相手/自分</th><th>結果</th></tr>${rows.map((l) => `<tr><td>${clock(l.t)}</td><td>${esc(l.name)}</td><td>${l.dist}m</td><td>${l.limit ?? '-'}m</td><td>${l.accH ?? '-'}/${l.accT ?? '-'}m</td><td>${l.hit ? '確保' : '外れ'}</td></tr>`).join('')}</table>` : '<p class="muted">まだありません</p>';
  }));
  const gpsTimer = setInterval(() => {
    const g = $('#gpsst'); if (!g) return;
    if (store.mode === 'demo') { g.textContent = ''; return; }
    g.innerHTML = !pos ? '<span class="warn-t">あなたの位置がまだ取れていません。位置情報を許可して、空が見える場所へ。取れるまでスキャンは判定されません。</span>' : `あなたの位置の誤差：約${pos.acc ?? '-'}m（${Math.round((store.now() - pos.t) / 1000)}秒前に測定）`;
  }, 2000);
  addSub(() => clearInterval(gpsTimer));
  const askCancel = () => {
    $('#cx').innerHTML = `<p class="small warn-t">本当に中止しますか？ 元には戻せません。</p><div class="row"><button class="btn red" id="cx2">中止する</button><button class="btn ghost" id="cx3">やめる</button></div>`;
    $('#cx2').onclick = async () => { $('#cx2').disabled = true; await store.update(`events/${id}`, { status: 'cancelled', cancelledAt: store.now() }); toast('中止しました'); };
    $('#cx3').onclick = () => { $('#cx').innerHTML = '<button class="btn ghost" id="cx1">この手配書を中止する</button>'; $('#cx1').onclick = askCancel; };
  };
  $('#cx1').onclick = askCancel;
  const map = createMap($('#map'));
  addSub(() => map.destroy());
  let pos = null, members = {}, circles = [], scans = [], fitted = false;
  if (store.mode !== 'demo') {
    // 判定の直前に、ターゲットの位置が古い・粗いときは測り直す
    const fresh = async () => { if (!pos || store.now() - pos.t > 10000 || (pos.acc ?? 999) > 20) pos = better(pos, await freshFix(4000)); return pos; };
    const ref = makeReferee(id, getE, () => pos, fresh); addSub(ref.stop);
  }
  if (store.mode === 'demo' && store.now() < getE().start) {
    const b = document.createElement('button');
    b.className = 'btn red wide'; b.textContent = '今すぐ始める（デモ用）';
    b.onclick = () => { const e = getE(); const dur = (e.end - e.start) / 60000; const first = e.rounds[0] ? (e.rounds[0].t - e.start) / 60000 : 1; const s = store.now(); store.update(`events/${id}`, { start: s, end: s + dur * 60000, rounds: makeRounds(s, dur, Math.min(first, 1), e.rounds[0] ? e.rounds[0].r : 600) }); b.remove(); };
    $('.panel').prepend(b);
  }
  const draw = () => {
    const e = getE(), now = store.now();
    $('#sb').innerHTML = statusBar(e, now) + '<span class="you">あなたはターゲット</span>';
    const c = latestCircle(circles);
    if (c) map.set('c', { type: 'circle', lat: c.lat, lng: c.lng, r: c.r, color: '#E8402A', dash: true }); else map.remove('c');
    if (pos) {
      if (store.mode !== 'demo' && pos.acc) map.set('acc', { type: 'circle', lat: pos.lat, lng: pos.lng, r: pos.acc, color: '#FF6A4D', weight: 1, fill: 0.12 });
      map.set('me', { type: 'point', lat: pos.lat, lng: pos.lng, color: '#E8402A', size: 10, label: '自分' });
    }
    if (!fitted && c) { map.fit(); fitted = true; }
    $('#hn').textContent = Object.keys(members).length;
    $('#s10').textContent = scans.filter((s) => now - s.t < 600000).length;
  };
  $('#rules').innerHTML = rulesBox(getE());
  let follow = true;
  map.onUserPan(() => { follow = false; });
  addSub(startLocation((p) => { const first = !pos; pos = p; if (first) map.center(p.lat, p.lng, true); else if (follow && store.mode !== 'demo') map.center(p.lat, p.lng); draw(); }, map));
  addSub(store.watchCol(`events/${id}/members`, (v) => { members = {}; v.forEach((m) => (members[m.id] = m)); draw(); }));
  addSub(store.watchCol(`events/${id}/circles`, (v) => { circles = v; draw(); }));
  addSub(store.watchCol(`events/${id}/scans`, (v) => { scans = v; draw(); }));
  addSub(store.watchCol(`events/${id}/hints`, (v) => {
    v.sort((a, b) => b.t - a.t);
    $('#hints').innerHTML = v.map((h) => `<p><span class="muted">${clock(h.t)}</span> ${esc(h.text)}</p>`).join('');
  }));
  $('#hb').onclick = async () => {
    const text = $('#ht').value.trim();
    if (!text) return;
    $('#hb').disabled = true;
    await store.add(`events/${id}/hints`, { text, t: store.now() });
    $('#ht').value = ''; $('#hb').disabled = false;
    toast('ヒントを出しました');
  };
  $('#loc').onclick = () => { if (pos) { follow = true; map.center(pos.lat, pos.lng, true); } };
  $('#toc').onclick = () => { if (!map.has('c')) return toast('まだ○は出ていません'); follow = false; map.fit(['c']); };
  const iv = setInterval(draw, 1000); addSub(() => clearInterval(iv));
  keepAwake();
}


// ---------- 審判（○を出す・スキャンを判定する） ----------
// 本番テスト版ではターゲットの端末で動く。デモでは全イベント分をこの端末で動かす。
// 確保の判定：距離が「確保の範囲＋GPSの誤差の分（最大20m）」以内なら確保
const CAPTURE_MARGIN_MAX = 20;
function captureLimit(captureR, accH, accT) { return captureR + Math.min(CAPTURE_MARGIN_MAX, ((accH || 0) + (accT || 0)) / 2); }
function makeReferee(id, getE, getPos, getFresh) {
  let members = {}, circles = [], scans = [], lastTrail = 0;
  const processed = new Set(), issuing = new Set(), subs = [];
  const tick = async () => {
    const e = getE(), now = store.now();
    const pos = getPos();
    if (!pos || e.status !== 'scheduled') return;
    if (now >= e.end) { await store.update(`events/${id}`, { status: 'escaped', endedAt: e.end }); return; }
    if (now < e.start) return;
    if (now - lastTrail > 30000) { lastTrail = now; store.push(`events/${id}/trail/main`, 'pts', { lat: pos.lat, lng: pos.lng, acc: pos.acc ?? null, t: now }); }
    // 出す時刻を過ぎた○のうち、最新の1つだけを出す（端末が止まっていた間の分はまとめない）
    let k = -1;
    e.rounds.forEach((r, i) => { if (r.t <= now) k = i; });
    if (k < 0 || issuing.has(k) || circles.some((c) => c.k === k)) return;
    issuing.add(k);
    const r = e.rounds[k];
    const cc = jitter(pos.lat, pos.lng, r.r * 0.7);
    await store.set(`events/${id}/circles/r${k}`, { k, t: now, lat: cc.lat, lng: cc.lng, r: r.r });
    await store.push(`events/${id}/trail/main`, 'pts', { lat: pos.lat, lng: pos.lng, acc: pos.acc ?? null, t: now, round: k });
    const sr = Math.max(30, Math.round(r.r * 0.35));
    for (const [uid, m] of Object.entries(members)) {
      if ((m.kakera || 0) < RULES.kakeraNeed) continue;
      const sc = jitter(pos.lat, pos.lng, sr * 0.7);
      await store.set(`events/${id}/small/r${k}_${uid}`, { uid, k, t: now, lat: sc.lat, lng: sc.lng, r: sr });
      m.kakera -= RULES.kakeraNeed;
      await store.update(`events/${id}/members/${uid}`, { kakera: m.kakera });
    }
  };
  const judge = async (s) => {
    const e = getE(), now = store.now();
    const ref = `events/${id}/scans/${s.id}`;
    if (e.status !== 'scheduled' || now >= e.end) return store.update(ref, { result: 'ended', judgedAt: now });
    if (now < e.start) return store.update(ref, { result: 'early', judgedAt: now });
    const m = members[s.uid];
    if (!m) return store.update(ref, { result: 'notmember', judgedAt: now });
    if (m.points < RULES.scanCost) return store.update(ref, { result: 'nopoints', judgedAt: now });
    const pos = (getFresh && (await getFresh())) || getPos();
    const d = dist(pos, s);
    const limit = captureLimit(e.captureR, s.acc, pos.acc);
    const hit = d <= limit;
    m.points -= RULES.scanCost; m.scans = (m.scans || 0) + 1; if (!hit) m.kakera = (m.kakera || 0) + 1;
    // 判定の結果（かけら・ポイント・記録・確保）を1回の書き込みでまとめて送る（ハンターへの反映が速くなる）
    const ops = [
      { op: 'update', path: `events/${id}/members/${s.uid}`, data: { points: m.points, scans: m.scans, kakera: m.kakera } },
      { op: 'update', path: ref, data: { result: hit ? 'hit' : 'miss', judgedAt: now } },
      { op: 'set', path: `events/${id}/scanlog/${s.id}`, data: { uid: s.uid, name: s.name, lat: s.lat, lng: s.lng, dist: Math.round(d), limit: Math.round(limit), accH: s.acc ?? null, accT: pos.acc ?? null, t: now, hit } },
    ];
    if (hit) ops.push({ op: 'update', path: `events/${id}`, data: { status: 'captured', winner: s.uid, winnerName: s.name, endedAt: now } });
    await store.batch(ops);
  };
  const judgeAll = async () => {
    if (!getPos()) return;
    // 届いたスキャンは待たずに次々判定する（同じハンターの連続スキャンだけは順番に）
    const byUser = {};
    for (const s of scans) {
      if (s.result != null || processed.has(s.id)) continue;
      processed.add(s.id);
      (byUser[s.uid] = byUser[s.uid] || []).push(s);
    }
    await Promise.all(Object.values(byUser).map(async (list) => {
      for (const s of list.sort((x, y) => x.t - y.t)) {
        try { await judge(s); } catch (err) { console.warn(err); processed.delete(s.id); }
      }
    }));
  };
  subs.push(store.watchCol(`events/${id}/members`, (v) => {
    // 自分で減らした値が古いデータで戻らないよう、届いた最新を採用
    const next = {};
    v.forEach((m) => (next[m.id] = { ...m }));
    members = next;
  }));
  subs.push(store.watchCol(`events/${id}/circles`, (v) => { circles = v; }));
  subs.push(store.watchCol(`events/${id}/scans`, (v) => { scans = v; judgeAll(); }));
  const iv = setInterval(() => { tick(); judgeAll(); }, 1000);
  return { stop: () => { clearInterval(iv); subs.forEach((f) => f()); } };
}

// ---------- デモ：人の切り替えと、裏で動く審判 ----------
const demoPos = {};
let demoStops = [];
function startDemoReferees() {
  const refs = new Map();
  let events = {};
  demoStops.push(store.watchCol('pos', (v) => v.forEach((p) => (demoPos[p.id] = p))));
  demoStops.push(store.watchCol('events', (v) => {
    events = {};
    v.forEach((e) => (events[e.id] = e));
    for (const e of v) {
      if (e.status === 'scheduled' && !refs.has(e.id)) {
        refs.set(e.id, makeReferee(e.id, () => ({ id: e.id, ...events[e.id] }), () => demoPos[events[e.id].owner] || null));
      }
      if (e.status !== 'scheduled' && refs.has(e.id)) { refs.get(e.id).stop(); refs.delete(e.id); }
    }
  }));
  demoStops.push(() => { refs.forEach((r) => r.stop()); refs.clear(); });
}
function stopDemoReferees() { demoStops.forEach((f) => f()); demoStops = []; }

async function switcher() {
  const users = [];
  const off = store.watchCol('users', (v) => { users.splice(0, users.length, ...v); draw(); });
  const sh = document.createElement('div');
  sh.className = 'sheet';
  const close = () => { off(); sh.remove(); };
  const draw = () => {
    sh.innerHTML = `<div class="sheetbox"><h3>だれとして操作しますか</h3>
      ${users.map((u) => `<button class="btn wide ${u.id === store.uid ? 'red' : ''}" data-u="${esc(u.id)}">${esc(u.name)}${u.id === store.uid ? '（いま）' : ''}</button>`).join('')}
      <button class="btn ghost wide" data-u="__new">＋ 新しい人を追加</button>
      <button class="link" data-x="1">閉じる</button></div>`;
  };
  draw();
  sh.onclick = async (ev) => {
    if (ev.target === sh || ev.target.closest('[data-x]')) return close();
    const b = ev.target.closest('[data-u]');
    if (!b) return;
    close();
    if (b.dataset.u === '__new') { await logout(); return; }
    store.setUid(b.dataset.u);
    await loadMe();
    route();
  };
  document.body.appendChild(sh);
}

// ---- 結果と神の視点 ----
function viewResult(id, e, box) {
  const end = e.endedAt || e.end;
  const title = e.status === 'captured'
    ? `<h2 class="res red">確保！</h2><p><b>${esc(e.winnerName)}</b> さんが ${esc(e.ownerName)} さんを見つけました</p>`
    : `<h2 class="res">逃げ切り</h2><p>${esc(e.ownerName)} さんが最後まで見つかりませんでした</p>`;
  box.innerHTML = `<div class="pad">${title}
    <div id="sv"></div>
    <div class="card"><h3>神の視点（再生）</h3><div id="map" class="map rmap"></div>
      <input type="range" id="tt" min="0" max="1000" value="1000" class="wide"><div class="row small"><span id="tl" class="muted"></span><span class="sp"></span><button class="btn ghost sm" id="play">▶ 再生</button></div>
      <p class="muted small">赤＝ターゲット、青＝ハンター、黄＝その時刻のスキャン</p></div>
    <div class="card"><h3>スキャン回数ランキング</h3><div id="rank" class="small"></div><p class="muted small">本番では、逃げ切り時の分配に使う予定の順位です。</p></div>
    <div class="card"><h3>位置の精度（テスト用）</h3><div id="gps" class="small"></div></div>
    <div class="card"><h3>テスト結果を Claude に渡す</h3>
      <p class="small">このゲームの記録（距離・GPSの誤差・足あと・○・ヒント・アンケート）をまとめてコピーします。チャットに貼れば、面白さとGPSの判定を分析できます。全員のアンケートが終わってから押すのがおすすめです。</p>
      <p class="muted small" id="svn"></p>
      <button class="btn red" id="cpy">結果をコピー</button><textarea id="cpt" class="code" hidden readonly></textarea></div></div>`;
  const map = createMap($('#map'));
  addSub(() => map.destroy());
  let trail = [], trailDoc = null, htrail = [], scans = [], circles = [], members = [], logs = [], hints = [];
  const T = () => e.start + ((end - e.start) * Number($('#tt').value)) / 1000;
  const lastBefore = (arr, t) => { let r = null; for (const p of arr) if (p.t <= t && (!r || p.t > r.t)) r = p; return r; };
  const draw = () => {
    const t = T();
    $('#tl').textContent = clock(t);
    map.clear();
    const c = circles.filter((x) => x.t <= t).sort((a, b) => b.k - a.k)[0];
    if (c) map.set('c', { type: 'circle', lat: c.lat, lng: c.lng, r: c.r, color: '#E8402A', dash: true });
    const tr = trail.filter((p) => p.t <= t).sort((a, b) => a.t - b.t);
    if (tr.length > 1) map.set('tl', { type: 'line', pts: tr.map((p) => [p.lat, p.lng]), color: '#E8402A' });
    const byU = {};
    htrail.forEach((d) => (byU[d.uid || d.id] = (d.pts || []).map((p) => ({ ...p, name: d.name }))));
    for (const [uid, arr] of Object.entries(byU)) {
      const pts = arr.filter((p) => p.t <= t).sort((a, b) => a.t - b.t);
      if (pts.length > 1) map.set('hl' + uid, { type: 'line', pts: pts.map((p) => [p.lat, p.lng]), color: '#3D8BFF', weight: 2, opacity: 0.5 });
      const lp = pts[pts.length - 1];
      if (lp) map.set('hp' + uid, { type: 'point', lat: lp.lat, lng: lp.lng, color: '#3D8BFF', size: 6, label: lp.name });
    }
    const win = (end - e.start) / 40;
    scans.filter((s) => s.t <= t && s.t > t - win).forEach((s) => s.lat != null && map.set('s' + s.id, { type: 'point', lat: s.lat, lng: s.lng, color: s.hit ? '#FFFFFF' : '#F2C744', size: 5 }));
    const tp = lastBefore(trail, t);
    if (tp) map.set('tp', { type: 'point', lat: tp.lat, lng: tp.lng, color: '#E8402A', size: 10, label: e.ownerName });
  };
  let touched = false;
  const refresh = () => { draw(); if (!touched) map.fit(); };
  // 終了後の再生は、まとめたデータだけを読む（人数が増えても読み取り回数が増えにくい）
  addSub(store.watchDoc(`events/${id}/trail/main`, (v) => { trailDoc = v; trail = (v && v.pts) || []; refresh(); survey(); }));
  addSub(store.watchCol(`events/${id}/htrail`, (v) => { htrail = v; refresh(); survey(); }));
  addSub(store.watchCol(`events/${id}/hints`, (v) => { hints = v; }));
  addSub(store.watchCol(`events/${id}/circles`, (v) => { circles = v; refresh(); }));
  addSub(store.watchCol(`events/${id}/members`, (v) => {
    members = v.sort((a, b) => (b.scans || 0) - (a.scans || 0));
    survey();
    $('#rank').innerHTML = members.length ? `<table><tr><th>順位</th><th>名前</th><th>スキャン</th><th>かけら</th></tr>${members.map((m, i) => `<tr><td>${i + 1}</td><td>${esc(m.name)}</td><td>${m.scans || 0}</td><td>${m.kakera || 0}</td></tr>`).join('')}</table>` : '<p class="muted">参加者はいませんでした</p>';
  }));
  addSub(store.watchCol(`events/${id}/scanlog`, (v) => {
    logs = v; scans = v; refresh();
    if (!v.length) { $('#gps').innerHTML = '<p class="muted">スキャンはありませんでした</p>'; return; }
    const avg = (a) => { const x = a.filter((n) => n != null); return x.length ? Math.round(x.reduce((s, n) => s + n, 0) / x.length) : '-'; };
    const near = [...v].sort((a, b) => a.dist - b.dist).slice(0, 8);
    $('#gps').innerHTML = `<p>スキャン ${v.length}回／ハンター側の誤差の平均 <b>${avg(v.map((l) => l.accH))}m</b>／ターゲット側 <b>${avg(v.map((l) => l.accT))}m</b>（端末の自己申告）</p>
      <table><tr><th>名前</th><th>距離</th><th>ハンター誤差</th><th>判定</th></tr>${near.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.dist}m</td><td>${l.accH ?? '-'}m</td><td>${l.hit ? '確保' : '外れ'}</td></tr>`).join('')}</table>
      <p class="muted small">近かったスキャン上位。距離が確保の範囲（${e.captureR}m）に近いのに外れたものが多ければ、GPSの誤差が判定に効いています。</p>`;
  }));
  $('#tt').oninput = () => { touched = true; draw(); };
  let timer = null;
  $('#play').onclick = () => {
    if (timer) { clearInterval(timer); timer = null; $('#play').textContent = '▶ 再生'; return; }
    touched = true; $('#tt').value = 0; $('#play').textContent = '■ 停止';
    timer = setInterval(() => { const v = Number($('#tt').value) + 5; $('#tt').value = Math.min(1000, v); draw(); if (v >= 1000) { clearInterval(timer); timer = null; $('#play').textContent = '▶ 再生'; } }, 60);
  };
  addSub(() => timer && clearInterval(timer));

  // ---- 終了後アンケート（ターゲットは trail/main、ハンターは自分の htrail に保存。追加のルール設定は不要） ----
  const answers = () => {
    const out = [];
    if (trailDoc && trailDoc.survey) out.push({ role: 'ターゲット', name: e.ownerName, ...trailDoc.survey });
    htrail.forEach((d) => d.survey && out.push({ role: 'ハンター', name: d.name, ...d.survey }));
    return out;
  };
  let draft = { fun: 0, again: '' };
  function survey() {
    const role = e.owner === store.uid ? 'target' : members.some((m) => m.id === store.uid) ? 'hunter' : null;
    const mine = role === 'target' ? trailDoc && trailDoc.survey : role === 'hunter' ? (htrail.find((d) => d.id === store.uid) || {}).survey : null;
    const n = answers().length, total = members.length + 1;
    const svn = $('#svn');
    if (svn) svn.textContent = `アンケート回答：${n}／${total}人`;
    const box2 = $('#sv');
    if (!box2) return;
    if (!role) { box2.innerHTML = ''; return; }
    if (mine) { box2.innerHTML = `<div class="card"><p class="small">アンケートありがとうございました（面白さ ${'★'.repeat(mine.fun)}）。</p></div>`; return; }
    if (box2.dataset.open) return;
    box2.dataset.open = '1';
    box2.innerHTML = `<div class="card survey"><h3>30秒アンケート</h3>
      <p class="small">面白さ</p><div class="row" id="fun">${[1, 2, 3, 4, 5].map((i) => `<button class="btn sm" data-f="${i}">${i}</button>`).join('')}</div>
      <p class="muted small">1＝つまらない　5＝最高</p>
      <label class="f">一番盛り上がった瞬間<input id="pk" maxlength="80" placeholder="例：○が小さくなって駅前に人が集まったとき"></label>
      <label class="f">ダレた・困った瞬間<input id="dl" maxlength="80" placeholder="例：最初の30分なにもすることがなかった"></label>
      <p class="small">また遊びたい？</p><div class="row" id="ag">${['はい', 'たぶん', 'いいえ'].map((x) => `<button class="btn sm" data-a="${x}">${x}</button>`).join('')}</div>
      <button class="btn red wide" id="svb" style="margin-top:12px">送る</button></div>`;
    $('#fun').onclick = (ev) => { const b = ev.target.closest('[data-f]'); if (!b) return; draft.fun = Number(b.dataset.f); $('#fun').querySelectorAll('button').forEach((x) => x.classList.toggle('red', x === b)); };
    $('#ag').onclick = (ev) => { const b = ev.target.closest('[data-a]'); if (!b) return; draft.again = b.dataset.a; $('#ag').querySelectorAll('button').forEach((x) => x.classList.toggle('red', x === b)); };
    $('#svb').onclick = async () => {
      if (!draft.fun) return toast('面白さを1〜5で選んでください');
      const ans = { fun: draft.fun, peak: $('#pk').value.trim(), dull: $('#dl').value.trim(), again: draft.again, t: store.now() };
      $('#svb').disabled = true;
      try {
        if (role === 'target') await store.set(`events/${id}/trail/main`, { survey: ans }, true);
        else await store.set(`events/${id}/htrail/${store.uid}`, { uid: store.uid, name: me.name, survey: ans }, true);
        delete box2.dataset.open;
        toast('送りました');
      } catch (err) { console.warn(err); $('#svb').disabled = false; toast('送れませんでした。もう一度押してください', 'bad'); }
    };
  }

  // ---- Claude に渡す用のまとめ ----
  const mins = (t) => Math.round(((t - e.start) / 60000) * 10) / 10;
  const r5 = (x) => (x == null ? null : Math.round(x * 1e5) / 1e5);
  const pts = (arr) => (arr || []).slice().sort((p, q) => p.t - q.t).map((p) => [mins(p.t), r5(p.lat), r5(p.lng), p.acc ?? null]);
  $('#cpy').onclick = () => {
    const sum = {
      kind: 'HUMAN HUNT test result v1',
      note: '時刻は開始からの分。点は[分,緯度,経度,GPS誤差m]。scansは[分,名前,ターゲットとの距離m,ハンター誤差m,ターゲット誤差m,確保1/外れ0]',
      title: e.title, status: e.status === 'captured' ? '確保' : '逃げ切り', winner: e.winnerName || null,
      start: new Date(e.start).toISOString(), plannedMin: Math.round((e.end - e.start) / 60000), endedMin: mins(end),
      captureR: e.captureR, rules: RULES,
      rounds: (e.rounds || []).map((r) => [mins(r.t), r.r]),
      circles: circles.slice().sort((p, q) => p.k - q.k).map((c) => [c.k, mins(c.t), c.r, r5(c.lat), r5(c.lng)]),
      hints: hints.slice().sort((p, q) => p.t - q.t).map((h) => [mins(h.t), h.text]),
      target: { name: e.ownerName, trail: pts(trail) },
      hunters: members.map((m) => {
        const d = htrail.find((x) => x.id === m.id) || {};
        return { name: m.name, joinedMin: m.joinedAt ? mins(m.joinedAt) : null, scans: m.scans || 0, kakera: m.kakera || 0, points: m.points, trail: pts(d.pts) };
      }),
      scans: logs.slice().sort((p, q) => p.t - q.t).map((l) => [mins(l.t), l.name, l.dist, l.accH ?? null, l.accT ?? null, l.hit ? 1 : 0]),
      survey: answers().map(({ t, ...rest }) => rest),
    };
    const text = 'HUMAN HUNT のテスト結果です。分析してください。\n' + JSON.stringify(sum);
    const ta = $('#cpt');
    ta.value = text;
    ta.hidden = false;
    copyText(text, ta);
  };
}

boot();
