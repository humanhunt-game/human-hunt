// 地図。Leaflet（OpenStreetMap）が読み込めればそれを使い、だめなら簡易表示にする。
// 共通の使い方: m.set(key, obj) / m.remove(key) / m.fit() / m.center(lat,lng) / m.onTap(fn)
// obj = {type:'circle', lat,lng,r,color,dash,fill} | {type:'point', lat,lng,color,size,label} | {type:'line', pts:[[lat,lng],...], color}
export const DEFAULT = [35.6595, 139.7005]; // 渋谷

export function createMap(el) {
  // 地図タイルが読めない環境では、途中で簡易表示に切り替える
  const state = new Map();
  let tapFn = null, panFn = null, impl = null, fitted = false;
  const toSvg = () => {
    if (impl && impl.kind === 'svg') return;
    try { impl && impl.destroy(); } catch (e) {}
    impl = svgMap(el);
    impl.onTap((a, b) => tapFn && tapFn(a, b));
    for (const [k, o] of state) impl.set(k, o);
    if (fitted) impl.fit();
  };
  if (window.L && !window.HH_NO_LEAFLET) {
    try { impl = leafletMap(el, toSvg); } catch (e) { console.warn(e); }
  }
  if (!impl) toSvg();
  impl.onTap((a, b) => tapFn && tapFn(a, b));
  impl.onUserPan(() => panFn && panFn());
  return {
    get kind() { return impl.kind; },
    set(k, o) { state.set(k, o); impl.set(k, o); },
    remove(k) { state.delete(k); impl.remove(k); },
    clear(p) { for (const k of [...state.keys()]) if (!p || k.startsWith(p)) state.delete(k); impl.clear(p); },
    has(k) { return state.has(k); },
    fit(keys) { fitted = true; impl.fit(keys); },
    center(a, b, z) { impl.center(a, b, z); },
    onTap(fn) { tapFn = fn; },
    onUserPan(fn) { panFn = fn; },
    invalidate() { impl.invalidate(); },
    destroy() { impl.destroy(); },
  };
}

function leafletMap(el, onFail) {
  const L = window.L;
  const m = L.map(el, { zoomControl: false, attributionControl: true }).setView(DEFAULT, 15);
  L.control.zoom({ position: 'topright' }).addTo(m);
  let userPan = null;
  m.on('dragstart', () => userPan && userPan());
  const tl = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
  let ok = 0, bad = 0;
  tl.on('tileload', () => ok++);
  tl.on('tileerror', () => { bad++; if (!ok && bad >= 4 && onFail) setTimeout(onFail, 0); });
  const objs = new Map();
  let tap = null;
  m.on('click', (e) => tap && tap(e.latlng.lat, e.latlng.lng));
  const make = (o) => {
    if (o.type === 'circle') return L.circle([o.lat, o.lng], { radius: o.r, color: o.color, weight: o.weight || 3, interactive: false, dashArray: o.dash ? '10 8' : null, fillColor: o.color, fillOpacity: o.fill ?? 0.08 });
    if (o.type === 'point') {
      const mk = L.circleMarker([o.lat, o.lng], { radius: o.size || 8, color: '#fff', weight: 2, fillColor: o.color, fillOpacity: 1 });
      if (o.label) mk.bindTooltip(o.label, { permanent: true, direction: 'top', offset: [0, -8], className: 'mlabel' });
      return mk;
    }
    if (o.type === 'line') return L.polyline(o.pts, { color: o.color, weight: o.weight || 3, opacity: o.opacity ?? 0.8 });
  };
  return {
    kind: 'leaflet',
    set(k, o) { const old = objs.get(k); if (old) m.removeLayer(old.layer); const layer = make(o); layer.addTo(m); objs.set(k, { o, layer }); },
    remove(k) { const old = objs.get(k); if (old) { m.removeLayer(old.layer); objs.delete(k); } },
    clear(prefix) { for (const k of [...objs.keys()]) if (!prefix || k.startsWith(prefix)) this.remove(k); },
    has(k) { return objs.has(k); },
    fit(keys) {
      const b = [];
      for (const [k, { o }] of objs) {
        if (keys && !keys.includes(k)) continue;
        if (o.type === 'line') b.push(...o.pts);
        else if (o.type === 'circle') { const d = o.r / 111320; b.push([o.lat - d, o.lng - d * 1.25], [o.lat + d, o.lng + d * 1.25]); }
        else b.push([o.lat, o.lng]);
      }
      if (b.length) m.fitBounds(b, { padding: [24, 24], maxZoom: 17 });
    },
    center(lat, lng, zoomIn) { if (zoomIn) m.setView([lat, lng], Math.max(m.getZoom(), 16)); else m.panTo([lat, lng], { animate: true }); },
    onTap(fn) { tap = fn; },
    onUserPan(fn) { userPan = fn; },
    invalidate() { m.invalidateSize(); },
    destroy() { m.remove(); },
  };
}

function svgMap(el) {
  const NS = 'http://www.w3.org/2000/svg';
  el.innerHTML = '';
  el.classList.add('svgmap');
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  el.appendChild(svg);
  const note = document.createElement('div');
  note.className = 'svgnote';
  note.textContent = window.HH_NO_LEAFLET ? 'デモ用の簡易地図（1マス100m）' : '簡易表示（地図を読み込めませんでした）';
  el.appendChild(note);
  const objs = new Map();
  let tap = null;
  let view = { lat: DEFAULT[0], lng: DEFAULT[1], span: 1200 }; // span = 画面の短辺が何mか
  const size = () => ({ w: el.clientWidth || 360, h: el.clientHeight || 300 });
  const proj = (lat, lng) => {
    const { w, h } = size();
    const s = Math.min(w, h) / view.span;
    const x = (lng - view.lng) * 111320 * Math.cos((view.lat * Math.PI) / 180) * s + w / 2;
    const y = -(lat - view.lat) * 111320 * s + h / 2;
    return [x, y, s];
  };
  const unproj = (x, y) => {
    const { w, h } = size();
    const s = Math.min(w, h) / view.span;
    return [view.lat - (y - h / 2) / s / 111320, view.lng + (x - w / 2) / s / 111320 / Math.cos((view.lat * Math.PI) / 180)];
  };
  const draw = () => {
    const { w, h } = size();
    let out = `<rect width="${w}" height="${h}" fill="#1a1d24"/>`;
    const [, , s] = proj(view.lat, view.lng);
    const step = 100 * s;
    if (step > 6) {
      for (let x = (w / 2) % step; x < w; x += step) out += `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="#262a33"/>`;
      for (let y = (h / 2) % step; y < h; y += step) out += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#262a33"/>`;
    }
    const order = [...objs.values()].sort((a, b) => (a.type === 'point') - (b.type === 'point'));
    for (const o of order) {
      if (o.type === 'circle') {
        const [x, y, sc] = proj(o.lat, o.lng);
        out += `<circle cx="${x}" cy="${y}" r="${o.r * sc}" fill="${o.color}" fill-opacity="${o.fill ?? 0.08}" stroke="${o.color}" stroke-width="${o.weight || 3}" ${o.dash ? 'stroke-dasharray="10 8"' : ''}/>`;
      } else if (o.type === 'line') {
        const pts = o.pts.map((p) => proj(p[0], p[1]).slice(0, 2).join(',')).join(' ');
        out += `<polyline points="${pts}" fill="none" stroke="${o.color}" stroke-width="${o.weight || 3}" stroke-opacity="${o.opacity ?? 0.8}"/>`;
      } else {
        const [x, y] = proj(o.lat, o.lng);
        out += `<circle cx="${x}" cy="${y}" r="${o.size || 8}" fill="${o.color}" stroke="#fff" stroke-width="2"/>`;
        if (o.label) out += `<text x="${x}" y="${y - 14}" fill="#fff" font-size="12" text-anchor="middle" font-family="sans-serif">${String(o.label).replace(/[<&]/g, '')}</text>`;
      }
    }
    svg.innerHTML = out;
  };
  svg.addEventListener('click', (e) => {
    const r = svg.getBoundingClientRect();
    const [lat, lng] = unproj(e.clientX - r.left, e.clientY - r.top);
    tap && tap(lat, lng);
  });
  return {
    kind: 'svg',
    set(k, o) { objs.set(k, o); draw(); },
    remove(k) { objs.delete(k); draw(); },
    clear(prefix) { for (const k of [...objs.keys()]) if (!prefix || k.startsWith(prefix)) objs.delete(k); draw(); },
    has(k) { return objs.has(k); },
    fit(keys) {
      let a = 90, b = -90, c = 180, d = -180;
      const add = (lat, lng, r = 0) => { const dl = r / 111320, dg = dl / Math.cos((lat * Math.PI) / 180); a = Math.min(a, lat - dl); b = Math.max(b, lat + dl); c = Math.min(c, lng - dg); d = Math.max(d, lng + dg); };
      for (const [k, o] of objs) {
        if (keys && !keys.includes(k)) continue;
        if (o.type === 'line') o.pts.forEach((p) => add(p[0], p[1]));
        else add(o.lat, o.lng, o.type === 'circle' ? o.r : 0);
      }
      if (a > b) return;
      view.lat = (a + b) / 2; view.lng = (c + d) / 2;
      const spanM = Math.max((b - a) * 111320, (d - c) * 111320 * Math.cos((view.lat * Math.PI) / 180));
      view.span = Math.max(200, spanM * 1.15);
      draw();
    },
    center(lat, lng) { view.lat = lat; view.lng = lng; draw(); },
    onTap(fn) { tap = fn; },
    onUserPan() {},
    invalidate() { draw(); },
    destroy() { el.innerHTML = ''; },
  };
}
