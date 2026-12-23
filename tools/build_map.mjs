// Converts raw OpenStreetMap (Overpass JSON) extracts into the compact map.js the game loads.
// usage: node build_map.mjs <folder with water/lines/bridges/trees/poi/b1/b2/b3 .json> <out map.js>
import fs from 'fs'; import path from 'path';
const [,, dir, out] = process.argv;
const load = f => JSON.parse(fs.readFileSync(path.join(dir, f + '.json'), 'utf8')).elements;
const LAT0 = 52.37125, LON0 = 4.896, H = 1500, KY = 111250, KX = 111320 * Math.cos(LAT0 * Math.PI / 180);
const P = g => [(g.lon - LON0) * KX, -(g.lat - LAT0) * KY]; // x east, z south, metres
const closed = r => { const a = r[0], b = r[r.length - 1]; return Math.hypot(a[0] - b[0], a[1] - b[1]) < .05; };
const open = r => closed(r) ? r.slice(0, -1) : r;
const area = r => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return s / 2; };
const cen = r => { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return [x / r.length, y / r.length]; };
function stitch(ways) { // join relation member ways into rings
  const rings = []; ways = ways.map(w => w.slice());
  while (ways.length) {
    let r = ways.pop();
    for (let go = true; go && !closed(r);) { go = false;
      for (let i = 0; i < ways.length; i++) { const w = ways[i], e = r[r.length - 1], d = p => Math.hypot(p[0] - e[0], p[1] - e[1]) < .05;
        if (d(w[0]) || d(w[w.length - 1])) { if (!d(w[0])) w.reverse(); r = r.concat(w.slice(1)); ways.splice(i, 1); go = true; break; } } }
    if (r.length > 3) rings.push(open(r));
  } return rings;
}
function clip(r) { // Sutherland-Hodgman against the world box
  for (const [ax, s] of [[0, 1], [0, -1], [1, 1], [1, -1]]) { const o = [];
    for (let i = 0; i < r.length; i++) { const a = r[(i + r.length - 1) % r.length], b = r[i], da = H - s * a[ax], db = H - s * b[ax];
      if ((da < 0) !== (db < 0)) { const t = da / (da - db); o.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
      if (db >= 0) o.push(b); }
    r = o; if (r.length < 3) return []; } return r;
}
function simplify(r, tol) {
  const n = r.length; if (n < 5) return r;
  let far = 0, fd = 0; for (let i = 1; i < n; i++) { const d = Math.hypot(r[i][0] - r[0][0], r[i][1] - r[0][1]); if (d > fd) fd = d, far = i; }
  const dp = (a, b, pts) => { let m = 0, k = -1; const A = pts[a], B = pts[b], L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((B[0] - A[0]) * (A[1] - pts[i][1]) - (A[0] - pts[i][0]) * (B[1] - A[1])) / L; if (d > m) m = d, k = i; }
    return m > tol ? [...dp(a, k, pts), ...dp(k, b, pts).slice(1)] : [A, B]; };
  const q = [...r, r[0]]; const o = [...dp(0, far, q), ...dp(far, n, q).slice(1)]; o.pop(); return o.length >= 3 ? o : r;
}
// raster helpers, 1 m cells
const N = 2 * H, idx = (x, z) => { x = Math.floor(x + H); z = Math.floor(z + H); return x < 0 || z < 0 || x >= N || z >= N ? -1 : z * N + x; };
function fill(rings, fn) { let lo = 1e9, hi = -1e9; for (const r of rings) for (const p of r) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
  for (let j = Math.max(0, Math.floor(lo + H)); j < Math.min(N, hi + H + 1); j++) { const z = j - H + .5, xs = [];
    for (const r of rings) for (let i = 0, k = r.length - 1; i < r.length; k = i++) { const a = r[k], b = r[i]; if ((a[1] > z) !== (b[1] > z)) xs.push(a[0] + (z - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.round(xs[i] + H)); c < Math.min(N, Math.round(xs[i + 1] + H)); c++) fn(j * N + c); } }
function dist(src) { // chamfer distance (metres) to cells where src(i) is true
  const d = new Float32Array(N * N); for (let i = 0; i < d.length; i++) d[i] = src(i) ? 0 : 1e6; const D = Math.SQRT2;
  for (let z = 1; z < N; z++) for (let x = 1; x < N - 1; x++) { const i = z * N + x; d[i] = Math.min(d[i], d[i - 1] + 1, d[i - N] + 1, d[i - N - 1] + D, d[i - N + 1] + D); }
  for (let z = N - 2; z >= 0; z--) for (let x = N - 2; x > 0; x--) { const i = z * N + x; d[i] = Math.min(d[i], d[i + 1] + 1, d[i + N] + 1, d[i + N + 1] + D, d[i + N - 1] + D); }
  return d;
}
// --- water
let polys = [];
for (const e of load('water')) {
  if (e.type === 'way') polys.push([open(e.geometry.map(P))]);
  else { const g = role => stitch(e.members.filter(m => m.geometry && (role === 'inner') === (m.role === 'inner')).map(m => m.geometry.map(P))); polys.push([...g('outer'), ...g('inner')]); }
}
polys = polys.map(p => p.map(clip).filter(r => r.length > 2)).filter(p => p.length);
const water = new Uint8Array(N * N); for (const p of polys) fill(p, i => water[i] = 1);
// OSM often leaves out the water under a bridge. Follow the canal centrelines and open an 8 m channel through short gaps.
{ const land = dist(i => !water[i]), gaps = [];
  for (const e of load('lines')) { if (e.tags.tunnel === 'culvert' && !e.tags.name) continue; const g = e.geometry.map(P), pts = [];
    for (let i = 0; i + 1 < g.length; i++) { const L = Math.hypot(g[i + 1][0] - g[i][0], g[i + 1][1] - g[i][1]); for (let t = 0; t < L; t += 1) pts.push([g[i][0] + (g[i + 1][0] - g[i][0]) * t / L, g[i][1] + (g[i + 1][1] - g[i][1]) * t / L]); } pts.push(g[g.length - 1]);
    const bad = pts.map(p => { const c = idx(...p); return c >= 0 && land[c] < 3; });
    for (let i = 0; i < bad.length; i++) if (bad[i]) { let j = i; while (j + 1 < bad.length && bad[j + 1]) j++; if (j - i < 60) { const a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, j + 3)], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L > 1) { const dx = (b[0] - a[0]) / L * 4, dz = (b[1] - a[1]) / L * 4; gaps.push([[[a[0] - dz - dx * .4, a[1] + dx - dz * .4], [b[0] - dz + dx * .4, b[1] + dx + dz * .4], [b[0] + dz + dx * .4, b[1] - dx + dz * .4], [a[0] + dz - dx * .4, a[1] - dx - dz * .4]]]); } } i = j; } }
  console.log('channels opened', gaps.length); for (const p of gaps.map(p => p.map(clip).filter(r => r.length > 2)).filter(p => p.length)) { polys.push(p); fill(p, i => water[i] = 1); } }
// --- buildings
const seen = new Set(), blds = [], tall = JSON.parse(fs.readFileSync(path.join(dir, 'heights.json'), 'utf8')); // roof height per BAG id, from 3DBAG
const rel = load('rel').flatMap(e => stitch(e.members.filter(m => m.geometry && m.role !== 'inner').map(m => m.geometry.map(P))).map((r, i) => ({ id: 'r' + e.id + i, tags: e.tags, r }))); // courtyard buildings
for (const e of [...load('b1'), ...load('b2'), ...load('b3'), ...rel]) { if (seen.has(e.id)) continue; seen.add(e.id);
  const t = e.tags, r = e.r || open(e.geometry.map(P)), k = t.building; if (r.length < 3 || ['roof', 'bridge', 'ruins', 'construction'].includes(k) || t.layer < 0 || t.location === 'underground' || /^(Parking|Westertoren|Munttoren|Montelbaanstoren)/.test(t.name)) continue;
  let n = 0, w = 0; fill([r], i => { n++; w += water[i]; });
  blds.push({ r, t, n, wet: n ? w / n : 0, boat: k === 'houseboat' }); }
const solid = new Uint8Array(N * N);
for (const b of blds) if (b.wet > .5) fill([b.r], i => solid[i] = 1);
// --- largest connected body a 4 m wide boat can use
const free = dist(i => !water[i] || solid[i]);
const comp = new Uint8Array(N * N); let best = 0, main = 0, id = 0; const q = new Int32Array(N * N);
for (let s = 0; s < N * N; s++) if (free[s] > 2 && !comp[s]) { if (id < 254) id++; let h = 0, t = 0; q[t++] = s; comp[s] = id;
  while (h < t) { const c = q[h++]; for (const o of [1, -1, N, -N]) { const m = c + o; if (m >= 0 && m < N * N && free[m] > 2 && !comp[m]) comp[m] = id, q[t++] = m; } }
  if (t > best) best = t, main = id; }
console.log('navigable m2', best, 'of water', water.reduce((a, b) => a + b, 0));
const near = dist(i => comp[i] === main);
const touches = p => { let ok = false; fill(p, i => { if (comp[i] === main) ok = true; }); return ok; };
polys = polys.filter(touches).map(p => p.map(r => simplify(r, .15)));
// --- names
const names = [], label = [];
for (const e of load('lines')) { if (!e.tags.name) continue; let k = names.indexOf(e.tags.name); if (k < 0) k = names.push(e.tags.name) - 1;
  const g = e.geometry.map(P); for (let i = 0; i + 1 < g.length; i++) { const [a, b] = [g[i], g[i + 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.round(L / 25));
    for (let j = 0; j < m; j++) { const p = [a[0] + (b[0] - a[0]) * (j + .5) / m, a[1] + (b[1] - a[1]) * (j + .5) / m], c = idx(...p); if (c >= 0 && near[c] < 3) label.push([...p, k]); } } }
// --- encode
const B = [], push = (...v) => { for (const x of v) B.push(Math.max(-32767, Math.min(32767, Math.round(x)))); };
const pack = f => { B.length = 0; f(); return Buffer.from(new Int16Array(B).buffer).toString('base64'); };
const ring = r => { push(r.length); for (const p of r) push(p[0] * 10, p[1] * 10); };
const M = { names };
M.water = pack(() => { for (const p of polys) { push(p.length); p.forEach(ring); } });
let nb = 0, nh = 0;
M.buildings = pack(() => { for (const b of blds) { const c = cen(b.r), i = idx(...c); if (i < 0) continue;
  let d = near[i]; for (const p of b.r) { const j = idx(...p); if (j >= 0) d = Math.min(d, near[j]); }
  if (b.n < 12 || (b.boat && d > 12)) continue; if (b.boat && b.wet < .3) continue;
  const r = simplify(clip(b.r), .35); if (r.length < 3) continue; if (area(r) < 0) r.reverse();
  let h = tall[(b.t['ref:bag'] || '').replace(/^0+/, '')] || parseFloat(b.t.height) || (parseFloat(b.t['building:levels']) || 0) * 3.1; if (!(h > 2)) h = 0;
  const kind = b.boat ? 1 : b.wet > .5 ? 3 : /church|synagogue|cathedral/.test(b.t.building) ? 2 : 0;
  push(kind, Math.min(h, 70) * 10); ring(r); nb++; nh += b.boat; } });
let nbr = 0;
const bridges = load('bridges'), covered = new Uint8Array(N * N), decks = [];
for (const e of bridges) if (e.tags.man_made === 'bridge' && e.geometry) { const r = open(e.geometry.map(P)); if (r.length > 2 && touches([r])) { fill([r], i => covered[i] = 1); decks.push(r); } }
for (const e of bridges) if (e.tags.man_made !== 'bridge' && e.geometry && !(e.tags.layer < 0)) { const g = e.geometry.map(P), w = e.tags.railway ? 2.2 : /foot|cycle|steps|path/.test(e.tags.highway) ? 1.6 : 3.2;
  for (let i = 0; i + 1 < g.length; i++) { const [a, b] = [g[i], g[i + 1]], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1) continue; const nx = -(b[1] - a[1]) / L * w, nz = (b[0] - a[0]) / L * w;
    const r = [[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]]; if (!touches([r])) continue;
    let n = 0, c = 0; fill([r], i => { n++; c += covered[i]; }); if (c < n * .5) { fill([r], i => covered[i] = 1); decks.push(r); } } }
M.bridges = pack(() => { for (let r of decks) { r = clip(simplify(r, .3)); if (r.length < 3) continue; if (area(r) < 0) r.reverse(); ring(r); nbr++; } });
let nt = 0;
M.trees = pack(() => { for (const e of load('trees')) { const p = P(e), i = idx(...p); if (i < 0 || water[i] || near[i] > 30) continue; push(p[0] * 10, p[1] * 10); nt++; } });
M.labels = pack(() => { for (const l of label) push(l[0] * 10, l[1] * 10, l[2]); });
// --- landmarks: stops are the nearest roomy water to the real location
const poi = load('poi'), stops = [];
const want = { 'Anne Frank Huis': 0, 'Westerkerk': 'Westertoren', 'Koninklijk Theater Carré': 0, 'Magere Brug': 0, 'Nemo': 'NEMO', 'Rembrandthuis': 0, 'Munttoren': 0, 'Montelbaanstoren': 0, 'Museum Van Loon': 0, 'Noorderkerk': 0, 'Het Scheepvaartmuseum': 0, "H'ART Museum": 0, 'Bloemenmarkt': 0, 'Houseboat Museum': 0, 'Schreierstoren': 0, 'Huis Marseille': 0, 'Opera & Ballet': 0, 'Multatuli Museum': 0, 'Heineken Experience': 0, 'Rijksmuseum': 0 };
for (const [k, alt] of Object.entries(want)) { const e = poi.find(x => x.tags.name === k); if (!e) { console.log('no poi', k); continue; } const p = P(e.center || e); let bd = 1e9, bp;
  for (let z = -160; z <= 160; z += 2) for (let x = -160; x <= 160; x += 2) { const i = idx(p[0] + x, p[1] + z); if (i < 0 || comp[i] !== main || free[i] < 5) continue; const d = x * x + z * z; if (d < bd) bd = d, bp = [p[0] + x, p[1] + z]; }
  if (bp) stops.push([alt || k, ...bp.map(Math.round)]); else console.log('too far from water', k); }
M.stops = stops;
M.towers = Object.fromEntries(['Westertoren', 'Zuiderkerkstoren', 'Oude Kerk', 'Munttoren', 'Montelbaanstoren', 'Co-kathedrale Basiliek van Sint Nicolaas', 'Posthoornkerk'].map(k => { const e = poi.find(x => x.tags.name === k); return [k, e ? P(e.center || e).map(v => Math.round(v * 10) / 10) : null]; }).filter(x => x[1]));
fs.writeFileSync(out, '// Map data © OpenStreetMap contributors, ODbL 1.0 (openstreetmap.org/copyright). Building heights © 3DBAG by tudelft3d and 3DGI, CC BY 4.0, changed. Generated by tools/build_map.mjs\nwindow.MAP=' + JSON.stringify(M).replace(/","/g, '",\n"') + ';\n');
console.log({ polys: polys.length, nb, nh, nbr, nt, labels: label.length, stops: stops.length, towers: M.towers, kb: fs.statSync(out).size / 1024 | 0 });
// tiny overview for eyeballing
const S = 40; for (let z = 0; z < N; z += S * 1.8 | 0) { let s = ''; for (let x = 0; x < N; x += S) { let c = 0, n = 0; for (let j = 0; j < S * 1.8 && z + j < N; j += 4) for (let i = 0; i < S; i += 4) { n++; c += comp[(z + j) * N + x + i] === main; } s += ' .:+#@'[Math.min(5, Math.ceil(c / n * 5))]; } console.log(s); }
