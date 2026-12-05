// データの置き場所。Firebase（本番テスト用）と、端末内だけのデモの2種類を同じ形で扱う。
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';

export async function makeFirebaseStore(cfg) {
  const { initializeApp } = await import(FB + 'firebase-app.js');
  const A = await import(FB + 'firebase-auth.js');
  const fs = await import(FB + 'firebase-firestore.js');
  const app = initializeApp(cfg);
  const auth = A.getAuth(app);
  const db = fs.getFirestore(app);
  await auth.authStateReady(); // 前回のログインを復元してから判断する
  const q = (c, w) => (w ? fs.query(fs.collection(db, c), fs.where(w[0], w[1], w[2])) : fs.collection(db, c));
  const warn = (e) => console.warn('[store]', e.code || e.message);
  const api = {
    mode: 'firebase',
    uid: null, anon: false, email: null,
    // アカウント：メールアドレスとパスワード。以前の「端末だけのアカウント」でログイン中なら、そのまま引き継ぐ
    async signUp(email, pw) {
      const cur = auth.currentUser;
      const c = cur && cur.isAnonymous
        ? await A.linkWithCredential(cur, A.EmailAuthProvider.credential(email, pw))
        : await A.createUserWithEmailAndPassword(auth, email, pw);
      sync(c.user);
    },
    async signIn(email, pw) { const c = await A.signInWithEmailAndPassword(auth, email, pw); sync(c.user); },
    async signOut() { await A.signOut(auth); sync(null); },
    resetPassword: (email) => A.sendPasswordResetEmail(auth, email),
    now: () => Date.now(),
    get: async (p) => { const s = await fs.getDoc(fs.doc(db, p)); return s.exists() ? s.data() : null; },
    set: (p, d, merge) => fs.setDoc(fs.doc(db, p), d, merge ? { merge: true } : {}),
    update: (p, d) => fs.updateDoc(fs.doc(db, p), d),
    add: async (c, d) => (await fs.addDoc(fs.collection(db, c), d)).id,
    del: (p) => fs.deleteDoc(fs.doc(db, p)),
    // まとめて書く（全部成功するか、全部失敗するか）。inc は数を1つ増やす
    batch: async (ops) => {
      const b = fs.writeBatch(db);
      for (const o of ops) {
        if (o.op === 'set') b.set(fs.doc(db, o.path), o.data);
        if (o.op === 'update') b.update(fs.doc(db, o.path), o.data);
        if (o.op === 'inc') b.update(fs.doc(db, o.path), { [o.field]: fs.increment(o.by || 1) });
      }
      await b.commit();
    },
    push: (p, field, item, extra = {}) => fs.setDoc(fs.doc(db, p), { ...extra, [field]: fs.arrayUnion(item) }, { merge: true }),
    watchDoc: (p, cb) => fs.onSnapshot(fs.doc(db, p), (s) => cb(s.exists() ? s.data() : null), warn),
    watchCol: (c, cb, w) => fs.onSnapshot(q(c, w), (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))), warn),
  };
  const sync = (u) => { api.uid = u ? u.uid : null; api.anon = !!(u && u.isAnonymous); api.email = (u && u.email) || null; };
  sync(auth.currentUser);
  return api;
}

// ---- デモ：同じブラウザのタブ同士でデータを共有する ----
export function makeLocalStore() {
  const KEY = 'hh_demo_db';
  let mem = {};
  let ls = null;
  try { localStorage.setItem('hh_t', '1'); ls = localStorage; } catch (e) { ls = null; }
  const load = () => { if (!ls) return mem; try { return JSON.parse(ls.getItem(KEY) || '{}'); } catch (e) { return {}; } };
  const save = (db) => { if (!ls) { mem = db; return; } ls.setItem(KEY, JSON.stringify(db)); };

  const params = new URLSearchParams(location.search);
  let uid = null;
  try {
    if (params.get('u') === 'new') sessionStorage.removeItem('hh_uid');
    uid = sessionStorage.getItem('hh_uid') || (params.get('u') === 'new' ? null : ls && ls.getItem('hh_uid_last'));
  } catch (e) {}
  const remember = (id) => {
    try { if (id) sessionStorage.setItem('hh_uid', id); else sessionStorage.removeItem('hh_uid'); } catch (e) {}
    try { if (ls) { if (id) ls.setItem('hh_uid_last', id); else ls.removeItem('hh_uid_last'); } } catch (e) {}
  };

  // テスト用の時間の早送り（?speed=20 で20倍）
  const speed = Number(params.get('speed') || 1);
  let t0 = Date.now();
  try { if (ls) { t0 = Number(ls.getItem('hh_t0')) || Date.now(); ls.setItem('hh_t0', String(t0)); } } catch (e) {}
  const now = () => (speed === 1 ? Date.now() : t0 + (Date.now() - t0) * speed);

  const listeners = new Set();
  let bc = null;
  try { bc = new BroadcastChannel('hh_demo'); bc.onmessage = () => fire(); } catch (e) {}
  const fire = () => listeners.forEach((f) => f());
  const changed = () => { fire(); if (bc) bc.postMessage(1); };
  const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  const match = (v, w) => {
    if (!w) return true;
    const [f, op, val] = w;
    if (op === '==') return (v[f] ?? null) === val;
    if (op === 'array-contains') return Array.isArray(v[f]) && v[f].includes(val);
    return true;
  };
  const id = () => Math.random().toString(36).slice(2, 12);

  const api = {
    mode: 'demo',
    uid,
    setUid(id) { api.uid = id; remember(id); },
    anon: false, email: null,
    // デモのアカウント（この端末の中だけ。パスワードは本物のサービスでは使わないでください）
    async signUp(email, pw) {
      email = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw { code: 'auth/invalid-email' };
      if (pw.length < 6) throw { code: 'auth/weak-password' };
      const db = load();
      if (db['auth/' + email]) throw { code: 'auth/email-already-in-use' };
      const id = api.uid || 'u' + Math.random().toString(36).slice(2, 9);
      db['auth/' + email] = { pw, uid: id }; save(db); changed();
      api.setUid(id); api.email = email;
    },
    async signIn(email, pw) {
      email = email.trim().toLowerCase();
      const a = load()['auth/' + email];
      if (!a || a.pw !== pw) throw { code: 'auth/invalid-credential' };
      api.setUid(a.uid); api.email = email;
    },
    async signOut() { api.setUid(null); api.email = null; },
    async resetPassword() { throw { code: 'demo/no-mail' }; },
    speed,
    now,
    get: async (p) => clone(load()[p] ?? null),
    set: async (p, d, merge) => { const db = load(); db[p] = merge ? { ...(db[p] || {}), ...clone(d) } : clone(d); save(db); changed(); },
    update: async (p, d) => { const db = load(); if (!db[p]) throw new Error('not found ' + p); db[p] = { ...db[p], ...clone(d) }; save(db); changed(); },
    add: async (c, d) => { const k = id(); const db = load(); db[c + '/' + k] = clone(d); save(db); changed(); return k; },
    del: async (p) => { const db = load(); delete db[p]; save(db); changed(); },
    batch: async (ops) => {
      const db = load();
      for (const o of ops) {
        if (o.op === 'set') db[o.path] = clone(o.data);
        if (o.op === 'update') db[o.path] = { ...(db[o.path] || {}), ...clone(o.data) };
        if (o.op === 'inc') { const d = db[o.path] || {}; d[o.field] = (d[o.field] || 0) + (o.by || 1); db[o.path] = d; }
      }
      save(db); changed();
    },
    push: async (p, field, item, extra = {}) => { const db = load(); const cur = db[p] || {}; db[p] = { ...cur, ...clone(extra), [field]: [...(cur[field] || []), clone(item)] }; save(db); changed(); },
    watchDoc: (p, cb) => {
      let last;
      const f = () => { const v = load()[p] ?? null; const s = JSON.stringify(v); if (s !== last) { last = s; cb(clone(v)); } };
      listeners.add(f); setTimeout(f, 0);
      return () => listeners.delete(f);
    },
    watchCol: (c, cb, w) => {
      let last;
      const f = () => {
        const db = load();
        const out = [];
        for (const [k, v] of Object.entries(db)) {
          if (!k.startsWith(c + '/')) continue;
          const rest = k.slice(c.length + 1);
          if (rest.includes('/')) continue;
          if (match(v, w)) out.push({ id: rest, ...v });
        }
        const s = JSON.stringify(out);
        if (s !== last) { last = s; cb(clone(out)); }
      };
      listeners.add(f); setTimeout(f, 0);
      return () => listeners.delete(f);
    },
    reset: () => { save({}); try { ls && ls.removeItem('hh_t0'); } catch (e) {} changed(); },
  };
  return api;
}
