/* Globezz: mark the countries, provinces and cities you've been to.
   Data files (see data/): countries.json, provinces.json, cities.json. */
(() => {
    const $ = id => document.getElementById(id);
    const STORE_KEY = 'funnytravel_globezz_v1';
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const RAD = Math.PI / 180;
    const phone = matchMedia('(max-width: 1023px)');
    let toastEl = null;
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
    const ccOf = code => code.slice(0, 2);
    const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
    const CONTINENTS = { AS: 'Asia', EU: 'Europe', AF: 'Africa', NA: 'North America', SA: 'South America', OC: 'Oceania', AN: 'Antarctica' };
    const NICKNAMES = { US: 'usa america', GB: 'uk england britain', AE: 'uae', KR: 'korea', NL: 'holland', CZ: 'czech republic' };

    // Vietnam's two island groups. The islands are too small to see as shapes, so they're always drawn as dots with a name.
    const ISLANDS = [
        { name: 'Hoàng Sa', code: 'VN.48', label: [112.73, 16.67], dots: [[112.34, 16.83], [111.61, 16.53], [112.73, 16.67], [111.2, 15.78], [111.71, 16.45]] },
        { name: 'Trường Sa', code: 'VN.56', label: [114.48, 10.38], dots: [[111.92, 8.64], [114.33, 11.43], [114.37, 10.18], [114.33, 9.89], [114.48, 10.38], [112.92, 7.89], [113.7, 8.97], [114.28, 11.05]] }
    ];

    /* ---------- Saved places ----------
       c: country codes, p: province codes, t: cities by id -> [name, lat*100, lng*100, province-or-country code]
       w: countries the visitor ticked themselves, so the whole country is coloured. Countries that are only in c
       were added by a province or city inside them, and just those places are coloured. */
    const inside = (map, cc) => Object.keys(map.p).some(k => ccOf(k) === cc) || Object.values(map.t).some(t => ccOf(t[3]) === cc);
    // Older saves have no w: a country with nothing inside it can only have been ticked by itself
    function tidy(map) {
        if (!map.w) { map.w = {}; for (const cc in map.c) if (!inside(map, cc)) map.w[cc] = 1; }
        for (const cc in map.w) if (!map.c[cc]) delete map.w[cc];
        for (const cc in map.c) if (!map.w[cc] && !inside(map, cc)) delete map.c[cc];
        return map;
    }
    let been = { v: 1, c: {}, p: {}, t: {}, w: {} };
    try {
        const saved = JSON.parse(localStorage.getItem(STORE_KEY));
        if (saved && saved.c && saved.p && saved.t) been = tidy(saved);
    } catch (e) { /* storage blocked: places last until the tab closes */ }
    const keep = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(been)); } catch (e) { /* see above */ } };
    // Coloured as a whole: ticked by the visitor, or visited and without provinces to colour instead (like Singapore)
    const wholeCountry = cc => !!been.c[cc] && (!!been.w[cc] || world.countries.get(cc)?.np === 0);
    const save = () => { keep(); window.dispatchEvent(new Event('globezz:changed')); };
    // Used by account.js to sync with the signed-in account
    window.globezzStore = {
        get: () => been,
        tidy,
        set: map => { been = tidy(map); keep(); toastEl?.remove(); if (hub.page() === 'globezz') refresh(); else { homeText(); previewPlaces(); } }
    };
    const count = o => Object.keys(o).length;
    const cityId = (code, name, lat, lng) => `${code}|${name}|${lat},${lng}`;

    /* ---------- World data ---------- */
    const world = { countries: new Map(), provinces: new Map(), byCountry: {}, cities: null, index: null, cShapes: [], pShapes: [], pByCode: new Map() };
    const loading = {};
    async function getJson(file) {
        const res = await fetch(`data/${file}.json`);
        if (!res.ok) throw new Error(`${file}: ${res.status}`);
        return res.json();
    }
    function once(name, fn) {
        return loading[name] ??= fn().catch(e => { delete loading[name]; throw e; });
    }
    const unit = ([x, y]) => [Math.cos(y * RAD) * Math.cos(x * RAD), Math.cos(y * RAD) * Math.sin(x * RAD), Math.sin(y * RAD)];
    const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
    // reach: farthest point from the centre (for culling)
    function prepare(feature, info) {
        const g = feature.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        const centre = info ? info.at : d3.geoCentroid(feature), c = unit(centre);
        let reach = 0;
        polys.forEach(p => {
            let far = 0;
            p[0].forEach(q => { far = Math.max(far, angle(c, unit(q))); });
            reach = Math.max(reach, far);
        });
        // size: radius of the largest single piece. view: circle around that piece and the sizeable ones near it,
        // so opening Malaysia shows both halves, but opening France doesn't zoom out to South America.
        const round = pts => {
            const lo = [2, 2, 2], hi = [-2, -2, -2];
            pts.forEach(u => u.forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); }));
            const m = lo.map((v, i) => (v + hi[i]) / 2), n = Math.hypot(...m) || 1, mid = m.map(v => v / n);
            return { mid, r: pts.reduce((a, u) => Math.max(a, angle(mid, u)), 0) };
        };
        const pieces = polys.map(p => { const pts = p[0].map(unit); return { pts, ...round(pts) }; }).sort((a, b) => b.r - a.r);
        const big = pieces[0], group = pieces.filter(q => q.r >= big.r * 0.25 && angle(q.mid, big.mid) < 0.4), all = round(group.flatMap(q => q.pts));
        const view = { at: [Math.atan2(all.mid[1], all.mid[0]) / RAD, Math.asin(all.mid[2]) / RAD], r: all.r };
        return { id: feature.id, feature, c, reach, size: big.r, view };
    }
    const loadCountries = () => once('countries', async () => {
        const d = await getJson('countries');
        d.list.forEach(([code, name, native, alias, cont, lng, lat, area, np, nc]) => {
            world.countries.set(code, { code, name, native, cont, at: [lng, lat], area, np, nc, key: norm([name, native, alias.replace(/\|/g, ' '), NICKNAMES[code] || ''].join(' | ')), nkey: norm(name) + (name.endsWith(' SAR China') ? '|' + norm(name.replace(' SAR China', '')) : '') });
        });
        world.cShapes = topojson.feature(d.shapes, d.shapes.objects.c).features.filter(f => f.geometry).map(f => prepare(f, world.countries.get(f.id)));
        world.borders = topojson.mesh(d.shapes, d.shapes.objects.c);
        world.cShapes.forEach(s => { const c = world.countries.get(s.id); if (c) c.shape = s; });
    });
    const loadProvinces = () => once('provinces', async () => {
        const d = await getJson('provinces');
        d.list.forEach(([code, name, lng, lat, area]) => {
            const p = { code, name, at: [lng, lat], area, nkey: norm(name) + (code.startsWith('VN') ? '|' + norm(name).replace(/ /g, '') : '') };
            world.provinces.set(code, p);
            (world.byCountry[ccOf(code)] ??= []).push(p);
        });
        Object.values(world.byCountry).forEach(l => l.sort((a, b) => a.name.localeCompare(b.name)));
        world.pShapes = topojson.feature(d.shapes, d.shapes.objects.p).features.filter(f => f.geometry).map(f => prepare(f, world.provinces.get(f.id)));
        world.pShapes.forEach(s => { const p = world.provinces.get(s.id); if (p) p.shape = s; });
    });
    // Vietnamese names also match when typed without spaces, plus a few well-known old names
    const OLD_NAMES = { 'ho chi minh city': 'sai gon|saigon|hcm|hcmc|tphcm', mumbai: 'bombay', kolkata: 'calcutta', yangon: 'rangoon', istanbul: 'constantinople', 'hoang sa': 'paracel islands|quan dao hoang sa', 'truong sa': 'spratly islands|quan dao truong sa' };
    const cityKey = (code, name) => {
        const k = norm(name), old = OLD_NAMES[k];
        return k + (ccOf(code) === 'VN' && k.includes(' ') ? '|' + k.replace(/ /g, '') : '') + (old ? '|' + old : '') + (code === 'VN.01' && k === 'hanoi' ? '|ha noi' : '');
    };
    const loadCities = () => once('cities', async () => {
        const d = await getJson('cities'), idx = { name: [], code: [], lat: [], lng: [], size: [], key: [] };
        world.cities = {};
        Object.entries(d).forEach(([code, flat]) => {
            const from = idx.name.length;
            for (let i = 0; i < flat.length; i += 4) {
                idx.name.push(flat[i]); idx.lat.push(flat[i + 1]); idx.lng.push(flat[i + 2]); idx.size.push(flat[i + 3]);
                idx.code.push(code); idx.key.push(cityKey(code, flat[i]));
            }
            world.cities[code] = [from, idx.name.length];
        });
        world.index = idx;
    });
    const cityAt = i => { const x = world.index; return { i, name: x.name[i], code: x.code[i], lat: x.lat[i], lng: x.lng[i], id: cityId(x.code[i], x.name[i], x.lat[i], x.lng[i]) }; };
    const countryName = cc => world.countries.get(cc)?.name || cc;
    const placeLine = code => code.length > 2 ? `${world.provinces.get(code)?.name || 'Other'}, ${countryName(ccOf(code))}` : countryName(code);

    /* ---------- Marking ---------- */
    function change(message, fn) {
        const before = JSON.stringify(been), hadCountries = count(been.c);
        fn();
        save();
        toast(message, () => { been = JSON.parse(before); save(); refresh(); });
        if (count(been.c) > hadCountries && !calm && typeof confetti === 'function') confetti({ particleCount: 60, spread: 70, origin: { y: 0.7 }, colors: ['#0EA5E9', '#38BDF8', '#FACC15', '#FB7185'] });
        refresh();
    }
    // Marking a city also marks its province and country. Unmarking a country or province clears what's inside it.
    // A country that was only added by a place inside it goes away with its last place.
    function leave(name, id, fn) {
        const cc = ccOf(id), after = JSON.parse(JSON.stringify(been));
        fn(after); tidy(after);
        change(`Removed ${name}${after.c[cc] ? '' : ` and ${countryName(cc)}`}`, () => { been = after; });
    }
    function toggle(kind, id) {
        if (kind === 'c') {
            const name = countryName(id);
            const more = Object.keys(been.p).filter(k => ccOf(k) === id).length + Object.values(been.t).filter(t => ccOf(t[3]) === id).length;
            if (been.c[id]) change(`Removed ${name}${more ? ` and ${plural(more, 'place', 'places')} in it` : ''}`, () => {
                delete been.c[id]; delete been.w[id];
                Object.keys(been.p).forEach(k => { if (ccOf(k) === id) delete been.p[k]; });
                Object.keys(been.t).forEach(k => { if (ccOf(been.t[k][3]) === id) delete been.t[k]; });
            });
            else change(`Marked ${name}`, () => { been.c[id] = 1; been.w[id] = 1; });
        } else if (kind === 'w') {
            const name = countryName(id);
            if (been.w[id]) change(`Showing only your places in ${name}`, () => { delete been.w[id]; });
            else change(`Colored all of ${name}`, () => { been.w[id] = 1; });
        } else if (kind === 'p') {
            const name = world.provinces.get(id)?.name || 'province';
            if (been.p[id]) leave(name, id, map => {
                delete map.p[id];
                Object.keys(map.t).forEach(k => { if (map.t[k][3] === id) delete map.t[k]; });
            });
            else change(`Marked ${name}`, () => { been.p[id] = 1; been.c[ccOf(id)] = 1; });
        } else if (been.t[id]) {
            const name = been.t[id][0];
            leave(name, id, map => { delete map.t[id]; });
        } else {
            const [code, name, at] = id.split('|'), [lat, lng] = at.split(',').map(Number);
            change(`Marked ${name}`, () => {
                been.t[id] = [name, lat, lng, code];
                if (code.length > 2) been.p[code] = 1;
                been.c[ccOf(code)] = 1;
            });
        }
    }
    function toast(message, undo) {
        toastEl?.remove();
        const el = toastEl = document.createElement('div');
        el.className = 'pointer-events-auto pl-4 pr-2 py-2 rounded-2xl shadow-lg text-sm font-bold bg-slate-900 text-white flex items-center gap-3';
        el.setAttribute('role', 'status');
        el.innerHTML = `<span>${esc(message)}</span><button type="button" class="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25">Undo</button>`;
        el.querySelector('button').onclick = () => { undo(); el.remove(); };
        $('toast-container').appendChild(el);
        setTimeout(() => el.remove(), 5000);
    }

    /* ---------- Globe ---------- */
    class Globe {
        constructor(canvas, mini) {
            this.canvas = canvas; this.mini = mini; this.ctx = canvas.getContext('2d');
            this.centre = [106, 16]; this.zoom = 1; this.w = this.h = 0; this.lift = 0;
            this.proj = d3.geoOrthographic().clipAngle(90).precision(0.6);
            this.path = d3.geoPath(this.proj, this.ctx);
            this.watch = new ResizeObserver(() => this.resize());
            this.watch.observe(canvas);
        }
        resize() {
            const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
            if (!w || !h) return;
            const dpr = Math.min(2, devicePixelRatio || 1);
            this.w = w; this.h = h;
            this.canvas.width = w * dpr; this.canvas.height = h * dpr;
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            this.draw();
        }
        get midY() { return this.h / 2 - this.lift; }
        get radius() { return Math.min(this.w, this.h) * 0.45 * this.zoom; }
        ask() { if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; this.draw(); }); } }
        aim() {
            this.proj.translate([this.w / 2, this.midY]).scale(this.radius).rotate([-this.centre[0], -this.centre[1]]).clipExtent([[-20, -20], [this.w + 20, this.h + 20]]);
            this.eye = unit(this.centre);
            const half = Math.hypot(this.w / 2, this.h / 2 + Math.abs(this.lift));
            this.cap = half >= this.radius ? Math.PI / 2 : Math.asin(half / this.radius);
        }
        sees(s) { return angle(this.eye, s.c) < this.cap + s.reach; }
        spot(at) { return angle(this.eye, unit(at)) < Math.PI / 2 - 0.01 ? this.proj(at) : null; }
        fill(shapes, color, stroke, width) {
            if (!shapes.length) return;
            const x = this.ctx;
            x.beginPath();
            shapes.forEach(s => this.path(s.feature));
            if (color) { x.fillStyle = color; x.fill(); }
            if (stroke) { x.strokeStyle = stroke; x.lineWidth = width; x.stroke(); }
        }
        dot(at, r, color, ring) {
            const q = this.spot(at);
            if (!q) return;
            const x = this.ctx;
            x.beginPath(); x.arc(q[0], q[1], r, 0, 7);
            x.fillStyle = color; x.fill();
            if (ring) { x.strokeStyle = ring; x.lineWidth = 1.5; x.stroke(); }
        }
        draw() {
            if (!this.w) return;
            const x = this.ctx, R = (this.aim(), this.radius), cx = this.w / 2, cy = this.midY;
            x.clearRect(0, 0, this.w, this.h);
            const glow = x.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.12);
            glow.addColorStop(0, 'rgba(186,230,253,.55)'); glow.addColorStop(1, 'rgba(186,230,253,0)');
            x.fillStyle = glow; x.beginPath(); x.arc(cx, cy, R * 1.12, 0, 7); x.fill();
            const sea = x.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
            sea.addColorStop(0, '#7DD3FC'); sea.addColorStop(1, '#0EA5E9');
            x.fillStyle = sea; x.beginPath(); x.arc(cx, cy, R, 0, 7); x.fill();
            x.beginPath(); this.path(Globe.grid ??= d3.geoGraticule10());
            x.strokeStyle = 'rgba(255,255,255,.22)'; x.lineWidth = 0.7; x.stroke();
            x.lineJoin = 'round';

            const filled = new Set(Object.keys(been.c).filter(wholeCountry));
            const shown = world.cShapes.filter(s => this.sees(s));
            const near = !this.mini && this.zoom >= 2.5 && world.pShapes.length;
            const inside = !this.mini && nav.cc ? world.pShapes.filter(s => ccOf(s.id) === nav.cc && this.sees(s)) : [];
            if (near) {
                const ps = world.pShapes.filter(s => this.sees(s));
                this.fill(ps.filter(s => !filled.has(ccOf(s.id)) && !been.p[s.id]), '#F8FAFC', '#CBD5E1', 0.6);
                this.fill(ps.filter(s => filled.has(ccOf(s.id))), '#FDE68A', '#E7B93C', 0.6);
                this.fill(ps.filter(s => been.p[s.id]), '#F59E0B', '#FFFBEB', 0.8);
                this.fill(inside, null, '#0369A1', 1);
            } else {
                this.fill(shown.filter(s => !filled.has(s.id)), '#F8FAFC');
                this.fill(shown.filter(s => filled.has(s.id)), this.mini ? '#FBBF24' : '#FDE68A');
                this.fill(world.pShapes.filter(s => been.p[s.id] && this.sees(s)), '#F59E0B');
                if (world.borders) { x.beginPath(); this.path(world.borders); x.strokeStyle = '#7FB4D3'; x.lineWidth = this.mini ? 0.5 : 0.7; x.stroke(); }
                this.fill(inside, null, '#94A3B8', 0.6);
            }
            // Provinces that would be only a speck at this size get a dot
            Object.keys(been.p).forEach(k => { const p = world.provinces.get(k); if (p && (!p.shape || p.shape.size * R < 4)) this.dot(p.at, this.mini ? 2.5 : 4, '#F59E0B', '#FFFFFF'); });
            if (this.mini) {
                this.islands();
                Object.values(been.t).forEach(t => this.dot([t[2] / 100, t[1] / 100], 3, '#E11D48', '#FFFFFF'));
                return;
            }

            if (nav.cc) this.fill(near && inside.length ? [] : shown.filter(s => s.id === nav.cc), null, '#0C4A6E', 2);
            const province = nav.p && world.provinces.get(nav.p);
            if (province?.shape) this.fill([province.shape], null, '#0C4A6E', 2.2);
            // Places too small for a shape, or without one in the map data
            const small = this.specks();     // visited ones last, so a neighbour's dot never covers them
            [false, true].forEach(on => small.forEach(c => { if (!!been.c[c.code] === on) this.dot(c.at, 3.2, on ? '#F59E0B' : '#F8FAFC', '#0C4A6E'); }));
            this.islands();
            openCities().forEach(c => { if (!been.t[c.id]) this.dot([c.lng / 100, c.lat / 100], 2.8, '#FFFFFF', '#0369A1'); });
            const names = this.zoom > 5;
            Object.values(been.t).forEach(([name, lat, lng]) => {
                const at = [lng / 100, lat / 100];
                this.dot(at, 4.5, '#E11D48', '#FFFFFF');
                const q = names && this.spot(at);
                if (q) {
                    x.font = '700 12px Inter, sans-serif'; x.lineWidth = 3; x.strokeStyle = '#FFFFFF'; x.fillStyle = '#0F172A';
                    x.strokeText(name, q[0] + 8, q[1] + 4); x.fillText(name, q[0] + 8, q[1] + 4);
                }
            });
        }
        // Countries still too small to see at this zoom: they get a dot
        specks() { return [...world.countries.values()].filter(c => c.area < 5 && (this.zoom < 12 || !c.shape || c.shape.size * this.radius < 6)); }
        islands() {
            const x = this.ctx, r = this.mini ? 1 : Math.min(3, 1.3 + this.zoom * 0.25);
            ISLANDS.forEach(g => {
                const color = been.p[g.code] ? '#F59E0B' : wholeCountry('VN') ? '#FDE68A' : '#F8FAFC';
                g.dots.forEach(at => {
                    const q = this.spot(at);
                    if (!q) return;
                    x.beginPath(); x.arc(q[0], q[1], r, 0, 7); x.fillStyle = color; x.fill();
                    if (!this.mini) { x.strokeStyle = '#0C4A6E'; x.lineWidth = 0.9; x.stroke(); }
                });
                const q = !this.mini && this.spot(g.label);
                if (!q) return;
                x.font = `700 ${this.zoom < 2.5 ? 10 : 12}px Inter, sans-serif`;
                x.lineWidth = 3; x.strokeStyle = 'rgba(255,255,255,.9)'; x.fillStyle = '#0C4A6E';
                const text = `${g.name} (Vietnam)`, wide = x.measureText(text).width;
                const left = q[0] + 7 + wide > this.w - 6 ? q[0] - 9 - wide : q[0] + 7;   // flip to the other side at the screen edge
                x.strokeText(text, left, q[1] + 3); x.fillText(text, left, q[1] + 3);
            });
        }
        // What is under a point on the canvas?
        hit(px, py) {
            const close = (at, r) => { const q = this.spot(at); return q && Math.hypot(q[0] - px, q[1] - py) < r; };
            if (this.zoom >= 5) {   // pins overlap whole countries when zoomed out, so they only react up close
            const city = openCities().find(c => close([c.lng / 100, c.lat / 100], 9));
            if (city) return { kind: 't', id: city.id, name: city.name };
            const mine = Object.entries(been.t).find(([, t]) => close([t[2] / 100, t[1] / 100], 9));
            if (mine) return { kind: 't', id: mine[0], name: mine[1][0] };
            }
            const isle = ISLANDS.find(g => g.dots.some(at => close(at, 9)));
            if (isle) return nav.cc === 'VN' ? { kind: 'p', id: isle.code, name: `${isle.name} (Vietnam)` } : { kind: 'c', id: 'VN', name: `${isle.name} (Vietnam)` };
            for (const c of this.specks()) if (close(c.at, 9)) return { kind: 'c', id: c.code, name: c.name };
            if (Math.hypot(px - this.w / 2, py - this.midY) > this.radius) return null;
            const at = this.proj.invert([px, py]);
            if (!at || Number.isNaN(at[0])) return null;
            const u = unit(at), find = list => list.find(s => s.id && angle(u, s.c) <= s.reach + 0.002 && d3.geoContains(s.feature, at));
            if (this.zoom >= 2.5 || nav.cc) {
                const s = find(world.pShapes);
                if (s) {
                    const p = world.provinces.get(s.id), cc = ccOf(s.id);
                    return p && cc === nav.cc ? { kind: 'p', id: s.id, name: p.name } : { kind: 'c', id: cc, name: countryName(cc) };
                }
            }
            const s = find(world.cShapes);
            return s ? { kind: 'c', id: s.id, name: countryName(s.id) } : null;
        }
        stop() { cancelAnimationFrame(this.flight); this.flight = 0; }
        fly(to, zoom) {
            this.stop();
            zoom = Math.max(1, Math.min(MAX_ZOOM, zoom));
            if (calm || !this.w) { this.centre = to; this.zoom = zoom; this.ask(); return; }
            const path = d3.geoInterpolate(this.centre, to), z0 = Math.log(this.zoom), z1 = Math.log(zoom), t0 = performance.now();
            const dip = Math.min(1, angle(unit(this.centre), unit(to))) * Math.min(z0, z1) * 0.8;   // zoom out a little on long trips
            const step = now => {
                const t = Math.min(1, (now - t0) / 850), e = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
                this.centre = path(e);
                this.zoom = Math.max(1, Math.exp(z0 + (z1 - z0) * e - dip * Math.sin(Math.PI * e)));
                this.draw();
                this.flight = t < 1 ? requestAnimationFrame(step) : 0;
            };
            this.flight = requestAnimationFrame(step);
        }
    }
    const MAX_ZOOM = 120;
    let globe = null, mini = null;
    // Where am I looking? cc: open country, p: open province ('VN.22', or just 'VN' for places without a province)
    const nav = { cc: null, p: null, tab: 'explore', cont: '', query: '', limit: 100 };
    const openCities = () => {
        if (!nav.p || !world.cities?.[nav.p]) return [];
        if (nav.dotsFor !== nav.p) {
            const [a, b] = world.cities[nav.p];
            nav.dots = Array.from({ length: Math.min(300, b - a) }, (_, i) => cityAt(a + i));
            nav.dotsFor = nav.p;
        }
        return nav.dots;
    };

    function open(cc, p, fly = true) {
        nav.cc = cc; nav.p = p; nav.tab = 'explore'; nav.limit = 100;
        // Countries with no provinces go straight to their cities
        if (cc && !p && world.provinces.size && !world.byCountry[cc]) nav.p = cc;
        const place = nav.p && nav.p !== cc ? world.provinces.get(nav.p) : cc && world.countries.get(cc);
        if (fly && globe && place) globe.fly(place.shape ? place.shape.view.at : place.at, place.shape ? 0.72 / Math.sin(Math.min(1.3, Math.max(0.006, place.shape.view.r))) : 30);
        if (!cc && fly) globe?.fly(globe.centre, 1);
        render(true);
    }

    function wireGlobe() {
        const c = globe.canvas, fingers = new Map();
        let moved = 0, pinch = 0;
        const zoomBy = f => { globe.stop(); globe.zoom = Math.max(1, Math.min(MAX_ZOOM, globe.zoom * f)); globe.ask(); };
        const turn = (dx, dy) => {
            const s = 1 / (globe.radius * RAD);
            globe.centre = [((globe.centre[0] - dx * s / Math.max(0.3, Math.cos(globe.centre[1] * RAD)) + 540) % 360) - 180, Math.max(-88, Math.min(88, globe.centre[1] + dy * s))];
            globe.ask();
        };
        const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
        c.addEventListener('pointerdown', e => {
            c.setPointerCapture(e.pointerId); globe.stop();
            fingers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
            if (fingers.size === 1) moved = 0; else { moved = 99; pinch = spread(); }
            c.style.cursor = 'grabbing'; $('gz-tip').classList.add('hidden');
        });
        c.addEventListener('pointermove', e => {
            const f = fingers.get(e.pointerId);
            if (!f) { if (e.pointerType === 'mouse') hover(e.offsetX, e.offsetY); return; }
            const dx = e.offsetX - f.x, dy = e.offsetY - f.y;
            f.x = e.offsetX; f.y = e.offsetY; moved += Math.abs(dx) + Math.abs(dy);
            if (fingers.size === 2) { const s = spread(); if (pinch) zoomBy(s / pinch); pinch = s; turn(dx / 2, dy / 2); }
            else if (fingers.size === 1 && moved > 4) turn(dx, dy);
        });
        const up = e => {
            if (!fingers.delete(e.pointerId)) return;
            pinch = 0; c.style.cursor = '';
            if (e.type === 'pointerup' && moved <= 6 && !fingers.size) {
                const h = globe.hit(e.offsetX, e.offsetY);
                if (!h) return;
                clearSearch();
                if (h.kind === 't') toggle('t', h.id);
                else if (h.kind === 'p') open(nav.cc, h.id);
                else open(h.id, null);
            }
        };
        c.addEventListener('pointerup', up);
        c.addEventListener('pointercancel', up);
        c.addEventListener('pointerleave', () => $('gz-tip').classList.add('hidden'));
        c.addEventListener('wheel', e => { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0016))); }, { passive: false });
        c.addEventListener('keydown', e => {
            const go = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[e.key];
            if (go) turn(...go); else if (e.key === '+' || e.key === '=') zoomBy(1.4); else if (e.key === '-') zoomBy(1 / 1.4); else return;
            e.preventDefault();
        });
        let waiting = false;
        function hover(px, py) {
            if (waiting) return;
            waiting = true;
            requestAnimationFrame(() => {
                waiting = false;
                const h = globe.hit(px, py), tip = $('gz-tip');
                tip.classList.toggle('hidden', !h);
                c.style.cursor = h ? 'pointer' : '';
                if (!h) return;
                tip.textContent = h.name;
                tip.style.left = Math.min(px + 14, globe.w - tip.offsetWidth - 6) + 'px';
                tip.style.top = Math.max(6, py - 34) + 'px';
            });
        }
        $('globezz-view').addEventListener('click', e => {
            const b = e.target.closest('[data-gz]');
            if (!b) return;
            const [act, id] = [b.dataset.gz, b.dataset.id];
            if (act === 'zoom-in') zoomBy(1.7);
            else if (act === 'zoom-out') zoomBy(1 / 1.7);
            else if (act === 'world') { clearSearch(); open(null, null); }
            else if (act === 'tab') { clearSearch(); nav.tab = id; render(true); }
            else if (act === 'cont') { nav.cont = id; render(true); }
            else if (act === 'more') { nav.limit += 200; render(); }
            else if (act === 'mark') toggle(b.dataset.kind, id);
            else if (act === 'retry') start();
            else if (act === 'list') { sheet.snap('half'); $('gz-scroll').scrollTop = $('gz-head').offsetTop - $('gz-scroll').offsetTop - 8; }
            else if (act === 'c') { clearSearch(); open(id, null); }
            else if (act === 'p') { clearSearch(); open(ccOf(id), id); }
            else if (act === 't') {
                const [code, , at] = id.split('|'), [lat, lng] = at.split(',').map(Number);
                globe.fly([lng / 100, lat / 100], Math.max(globe.zoom, 28));
                if (nav.tab === 'explore' && !nav.query) return;
                nav.cc = ccOf(code); nav.p = code; globe.ask();
            }
        });
    }
    /* ---------- Phone sheet: peek, half, full ---------- */
    const sheet = {
        el: $('gz-sheet'), at: 'peek', height: 176, run: 0,
        size(name) { const room = innerHeight - $('app-nav').offsetHeight; return name === 'peek' ? 176 : name === 'half' ? Math.round(room * 0.56) : room - 48; },
        put(h) { this.height = h; this.el.style.setProperty('--sheet', h + 'px'); },
        snap(name) {
            if (!phone.matches) return;
            this.at = name; this.el.dataset.snap = name; this.put(this.size(name));
            if (name === 'peek') $('gz-scroll').scrollTop = 0;
            // slide the globe into the part of the screen that's still visible
            const from = globe.lift, to = name === 'peek' ? 0 : (this.size('half') - 176) / 2, t0 = performance.now(), id = ++this.run;
            const step = now => {
                if (id !== this.run) return;
                const t = calm ? 1 : Math.min(1, (now - t0) / 240);
                globe.lift = from + (to - from) * t; globe.draw();
                if (t < 1) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        },
        wire() {
            let y0 = null, h0 = 0, moved = 0, last = 0, speed = 0;
            const el = this.el;
            el.addEventListener('pointerdown', e => {
                if (!phone.matches || !(e.target.closest('#gz-grip') || (this.at === 'peek' && !e.target.closest('input')))) return;
                y0 = last = e.clientY; h0 = this.height; moved = 0; speed = 0;
            });
            window.addEventListener('pointermove', e => {
                if (y0 === null) return;
                moved = Math.max(moved, Math.abs(e.clientY - y0)); speed = last - e.clientY; last = e.clientY;
                if (moved < 6) return;
                el.classList.add('dragging');
                this.put(Math.max(150, Math.min(this.size('full'), h0 + y0 - e.clientY)));
            });
            const end = () => {
                if (y0 === null) return;
                y0 = null; el.classList.remove('dragging');
                if (moved < 6) return;
                const aim = this.height + speed * 5;
                this.snap(['peek', 'half', 'full'].reduce((a, b) => Math.abs(this.size(b) - aim) < Math.abs(this.size(a) - aim) ? b : a));
            };
            window.addEventListener('pointerup', end);
            window.addEventListener('pointercancel', end);
            $('gz-grip').addEventListener('click', () => { if (moved < 6) this.snap({ peek: 'half', half: 'full', full: 'peek' }[this.at]); moved = 0; });
            $('gz-search').addEventListener('focus', () => this.snap('full'));
            window.addEventListener('resize', () => { if (phone.matches) this.snap(this.at); else if (globe.lift) { globe.lift = 0; globe.ask(); } });
        }
    };
    function clearSearch() { nav.query = ''; $('gz-search').value = ''; }

    /* ---------- Side panel ---------- */
    const CHECK = '<svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    const isOn = (kind, id) => !!(kind === 'c' ? been.c : kind === 'p' ? been.p : been.t)[id];
    function row(kind, id, name, sub) {
        const on = isOn(kind, id);
        return `<div class="flex items-center gap-2 border-b border-baby-100 last:border-0">
            <button type="button" data-gz="${kind}" data-id="${esc(id)}" class="flex-1 min-w-0 text-left py-2.5 px-2 rounded-xl hover:bg-baby-50">
                <span class="block text-sm font-bold text-slate-900 truncate">${esc(name)}</span>
                ${sub ? `<span class="block text-xs text-slate-500 truncate">${esc(sub)}</span>` : ''}
            </button>
            <button type="button" data-gz="mark" data-kind="${kind}" data-id="${esc(id)}" aria-pressed="${on}" aria-label="I've been to ${esc(name)}"
                class="w-11 h-11 shrink-0 rounded-2xl border-2 flex items-center justify-center transition-colors ${on ? 'bg-amber-400 border-amber-500 text-amber-950' : 'bg-white border-baby-200 text-baby-200 hover:border-amber-400 hover:text-amber-500'}">${CHECK}</button>
        </div>`;
    }
    const note = text => `<p class="text-sm text-slate-500 py-4 px-2">${text}</p>`;

    function stats() {
        const c = count(been.c), total = world.countries.size || 247, pct = c / total * 100;
        const tile = (n, one, many) => `<div class="rounded-2xl bg-baby-50 border border-baby-200 py-2.5 text-center"><p class="font-display font-extrabold text-2xl text-baby-900 leading-tight">${n}</p><p class="text-xs font-semibold text-slate-600">${n === 1 ? one : many}</p></div>`;
        $('gz-stats').innerHTML = `<div class="grid grid-cols-3 gap-2">${tile(c, 'country', 'countries')}${tile(count(been.p), 'province', 'provinces')}${tile(count(been.t), 'city', 'cities')}</div>
            <div class="mt-3 h-2.5 rounded-full bg-baby-100 overflow-hidden"><div class="h-full rounded-full bg-amber-400" style="width:${c ? Math.max(2, pct) : 0}%"></div></div>
            <p class="mt-1.5 text-xs font-semibold text-slate-600">${c ? `${pct < 1 ? 'Under 1' : Math.round(pct)}% of the world's ${total} countries and territories` : 'Tap a country on the globe, or search for one, to start.'}</p>`;
    }

    function search(q) {
        q = norm(q.trim());
        const found = [], add = (score, kind, id, name, sub) => found.push({ score, kind, id, name, sub });
        const one = k => k === q ? 0 : k.startsWith(q) ? 20 : k.includes(' ' + q) ? 40 : k.includes(q) ? 60 : 99;
        const rank = k => { const r = k.includes('|') ? Math.min(...k.split('|').map(one)) : one(k); return r === 99 ? -1 : r; };
        world.countries.forEach(c => {
            let r = rank(c.nkey);
            if (r < 0 || r > 20) { const other = c.key.split(/ \| | /).includes(q) ? 2 : c.key.includes(q) ? 45 : -1; r = r < 0 ? other : other < 0 ? r : Math.min(r, other); }
            if (r >= 0) add(r, 'c', c.code, c.name, 'Country or territory');
        });
        world.provinces.forEach(p => { const r = rank(p.nkey); if (r >= 0) add(r + 5 - (ccOf(p.code) === nav.cc ? 5 : 0), 'p', p.code, p.name, `Province or region, ${countryName(ccOf(p.code))}`); });
        const x = world.index;
        if (x) {
            const hits = [];
            for (let i = 0; i < x.key.length; i++) if (x.key[i].includes(q)) {
                const r = rank(x.key[i]);
                hits.push([r + 14 - x.size[i] * 2.5 - (ccOf(x.code[i]) === nav.cc ? 8 : 0), i]);
            }
            hits.sort((a, b) => a[0] - b[0]).slice(0, 60).forEach(([s, i]) => { const c = cityAt(i); add(s, 't', c.id, c.name, placeLine(c.code)); });
        }
        return found.sort((a, b) => a.score - b.score || a.name.length - b.name.length).slice(0, 40);
    }

    // Place search for the trip forms (trip.js)
    window.globezz = {
        async find(q) {
            await loadCountries(); await loadProvinces(); await loadCities();
            return search(q).slice(0, 7).map(f => {
                if (f.kind === 't') { const [lat, lng] = f.id.split('|')[2].split(',').map(Number); return { name: f.name, sub: f.sub, lat: lat / 100, lng: lng / 100 }; }
                const at = (f.kind === 'c' ? world.countries : world.provinces).get(f.id).at;
                return { name: f.name, sub: f.sub, lat: at[1], lng: at[0] };
            });
        }
    };

    function render(top) {
        stats();
        const list = $('gz-list'), scroller = phone.matches ? $('gz-scroll') : list, focus = document.activeElement?.closest?.('#globezz-view [data-gz]')?.dataset, scroll = scroller.scrollTop;
        const total = count(been.c) + count(been.p) + count(been.t);
        $('gz-tabs').innerHTML = [['explore', 'Explore'], ['mine', `My places (${total})`]].map(([id, label]) =>
            `<button type="button" data-gz="tab" data-id="${id}" aria-pressed="${nav.tab === id}" class="py-2.5 px-3 rounded-xl text-sm font-bold transition-colors ${nav.tab === id ? 'bg-baby-600 text-white' : 'text-slate-600 hover:text-baby-800'}">${label}</button>`).join('');
        let head = '', body = '';
        const h2 = t => `<h2 class="font-display font-extrabold text-lg text-slate-900 leading-tight truncate">${esc(t)}</h2>`;
        const back = (act, id, label) => `<button type="button" data-gz="${act}" data-id="${id}" class="py-1.5 text-sm font-bold text-baby-700 hover:text-baby-900">← ${esc(label)}</button>`;
        const markBig = (kind, id) => { const on = isOn(kind, id); return `<button type="button" data-gz="mark" data-kind="${kind}" data-id="${id}" aria-pressed="${on}" class="shrink-0 min-h-[44px] px-4 rounded-2xl text-sm font-bold border-2 inline-flex items-center gap-1.5 ${on ? 'bg-amber-400 border-amber-500 text-amber-950' : 'bg-white border-baby-300 text-baby-900 hover:border-amber-400'}">${on ? CHECK + 'Been here' : "I've been here"}</button>`; };

        if (nav.query) {
            const r = search(nav.query);
            body = r.map(f => row(f.kind, f.id, f.name, f.sub)).join('') || note(world.index ? `Nothing matches “${esc(nav.query)}”. Try the English or local spelling.` : '');
            if (!world.index) body += note('Still loading cities…');
        } else if (nav.tab === 'mine') {
            const groups = Object.keys(been.c).sort((a, b) => countryName(a).localeCompare(countryName(b)));
            body = groups.map(cc => {
                const ps = Object.keys(been.p).filter(k => ccOf(k) === cc), ts = Object.entries(been.t).filter(([, t]) => ccOf(t[3]) === cc);
                return `<div class="mb-3 rounded-2xl border border-baby-200 bg-baby-50/60 px-2 py-1">${row('c', cc, countryName(cc), [ps.length && plural(ps.length, 'province', 'provinces'), ts.length && plural(ts.length, 'city', 'cities')].filter(Boolean).join(', '))}
                    ${ps.map(k => `<div class="pl-3">${row('p', k, world.provinces.get(k)?.name || k, 'Province or region')}</div>`).join('')}
                    ${ts.map(([k, t]) => `<div class="pl-3">${row('t', k, t[0], `City, ${placeLine(t[3])}`)}</div>`).join('')}</div>`;
            }).join('') || note('Nothing marked yet. Your places will be listed here.');
        } else if (nav.p) {
            const c = world.countries.get(nav.cc), whole = nav.p === nav.cc, name = whole ? (world.byCountry[nav.cc] ? 'Other places' : c.name) : world.provinces.get(nav.p)?.name;
            const [a, b] = world.cities?.[nav.p] || [0, 0];
            head = `${whole && !world.byCountry[nav.cc] ? back('world', '', 'World') : back('c', nav.cc, c.name)}
                <div class="flex items-center justify-between gap-3"><div class="min-w-0">${h2(name)}<p class="text-xs text-slate-500">${world.cities ? plural(b - a, 'city or town', 'cities and towns') : 'Loading cities…'}</p></div>${whole ? (world.byCountry[nav.cc] ? '' : markBig('c', nav.cc)) : markBig('p', nav.p)}</div>`;
            for (let i = a; i < Math.min(b, a + nav.limit); i++) { const t = cityAt(i); body += row('t', t.id, t.name, ''); }
            if (b - a > nav.limit) body += `<button type="button" data-gz="more" class="w-full my-3 py-3 rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-sm font-bold text-baby-900">Show more (${(b - a - nav.limit).toLocaleString('en-US')} left)</button>`;
            if (world.cities && a === b) body = note('No cities listed here. You can still mark the place itself.');
        } else if (nav.cc) {
            const c = world.countries.get(nav.cc), ps = world.byCountry[nav.cc] || [];
            head = `${back('world', '', 'World')}<div class="flex items-center justify-between gap-3"><div class="min-w-0">${h2(c.name)}<p class="text-xs text-slate-500">${[plural(c.np, 'province or region', 'provinces and regions'), plural(c.nc, 'city or town', 'cities and towns')].join(', ')}</p></div>${markBig('c', nav.cc)}</div>`;
            body = ps.map(p => { const n = Object.values(been.t).filter(t => t[3] === p.code).length; return row('p', p.code, p.name, n ? `${plural(n, 'city', 'cities')} visited` : ''); }).join('') || (world.provinces.size ? '' : note('Loading provinces…'));
            if (world.cities?.[nav.cc] && ps.length) body += `<button type="button" data-gz="p" data-id="${nav.cc}" class="w-full text-left py-3 px-2 text-sm font-bold text-baby-700 hover:bg-baby-50 rounded-xl">Other places in ${esc(c.name)}</button>`;
        } else {
            head = `<div class="flex flex-wrap gap-1.5">${[['', 'All'], ...Object.entries(CONTINENTS)].map(([id, label]) => `<button type="button" data-gz="cont" data-id="${id}" aria-pressed="${nav.cont === id}" class="px-3 py-2 rounded-full text-xs font-bold border ${nav.cont === id ? 'bg-baby-900 border-baby-900 text-white' : 'bg-white border-baby-200 text-slate-700 hover:border-baby-400'}">${label}</button>`).join('')}</div>`;
            body = [...world.countries.values()].filter(c => !nav.cont || c.cont === nav.cont).map(c => {
                const n = Object.keys(been.p).filter(k => ccOf(k) === c.code).length;
                return row('c', c.code, c.name, n ? `${n} of ${plural(c.np, 'province', 'provinces')} visited` : c.native);
            }).join('');
        }
        // The open place, with its mark button, on the globe itself
        const pick = $('gz-pick'), whole = !nav.p || nav.p === nav.cc;
        pick.classList.toggle('hidden', !nav.cc);
        if (nav.cc) pick.innerHTML = `<p class="font-display font-extrabold text-base text-slate-900 truncate mb-2">${esc(whole ? countryName(nav.cc) : world.provinces.get(nav.p)?.name)}</p><div class="flex flex-wrap gap-2">${whole ? markBig('c', nav.cc) : markBig('p', nav.p)}${whole && been.c[nav.cc] && world.countries.get(nav.cc)?.np && inside(been, nav.cc) ? `<button type="button" data-gz="mark" data-kind="w" data-id="${nav.cc}" class="min-h-[44px] px-3 rounded-2xl text-sm font-bold text-baby-900 bg-white border-2 border-baby-300 hover:border-amber-400">${been.w[nav.cc] ? 'Show only my places' : 'Color whole country'}</button>` : ''}<button type="button" data-gz="list" class="lg:hidden min-h-[44px] px-3 rounded-2xl text-sm font-bold text-baby-800 bg-baby-100 hover:bg-baby-200">${whole && world.byCountry[nav.cc] ? 'Provinces' : 'Cities'}</button></div>`;
        $('gz-head').innerHTML = head;
        list.innerHTML = body;
        scroller.scrollTop = !top ? scroll : phone.matches && sheet.at !== 'peek' ? $('gz-tabs').offsetTop - $('gz-scroll').offsetTop - 8 : 0;
        if (focus) [...document.querySelectorAll('#globezz-view [data-gz]')].find(b => b.dataset.gz === focus.gz && b.dataset.id === focus.id && b.dataset.kind === focus.kind)?.focus({ preventScroll: true });
        globe?.ask();
    }
    function homeText() {
        const c = count(been.c), t = count(been.t);
        if (c) $('home-globe-text').textContent = `You've been to ${plural(c, 'country', 'countries')}${t ? ` and ${plural(t, 'city', 'cities')}` : ''}. Keep filling in your globe.`;
        else $('home-globe-text').textContent = "Mark every country, province and city you've been to on your own globe.";
    }
    function refresh() { homeText(); render(); }

    /* ---------- Start ---------- */
    async function start() {
        const status = $('gz-status');
        const say = t => { status.classList.toggle('hidden', !t); status.textContent = t; };
        try {
            say('Loading the map…');
            await loadCountries(); render(); globe.ask();
            say('Loading provinces…');
            await loadProvinces(); render(); globe.ask();
            say('Loading cities…');
            await loadCities(); render(); globe.ask();
            say('');
            if (nav.query) render(true);
        } catch (e) {
            console.warn('Globezz data did not load:', e);
            status.classList.remove('hidden');
            status.innerHTML = 'The map data didn\'t load. <button type="button" data-gz="retry" class="underline">Try again</button>';
        }
    }
    // The small globe on the home page needs the province shapes once something in them is marked
    const previewPlaces = () => mini && Promise.resolve(count(been.p) ? loadProvinces() : null).then(() => mini.ask()).catch(e => console.warn('Globe preview:', e));
    function showPage(page) {
        if (page === 'home') {
            homeText();
            mini ??= new Globe($('home-globe'), true);
            loadCountries().then(() => { mini.resize(); if (!calm) spin(); return previewPlaces(); }).catch(e => console.warn('Globe preview unavailable:', e));
        } else if (page === 'globezz') {
            if (!globe) {
                globe = new Globe($('gz-canvas'), false);
                wireGlobe();
                sheet.wire();
                let timer;
                $('gz-search').addEventListener('input', e => { clearTimeout(timer); timer = setTimeout(() => { nav.query = e.target.value.trim(); render(true); }, 120); });
            }
            globe.resize();
            sheet.snap('peek');
            start();
        }
    }
    let spinning = false;
    function spin() {
        if (spinning) return;
        spinning = true;
        let last = performance.now();
        const step = now => {
            if (hub.page() !== 'home') { spinning = false; return; }
            if (now - last > 33) { mini.centre = [((mini.centre[0] + Math.min(100, now - last) * 0.008 + 540) % 360) - 180, 16]; last = now; mini.draw(); }
            requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }
    if (!window.d3?.geoOrthographic || !window.topojson) {
        $('gz-status').textContent = "The map library didn't load. Check your connection and reload.";
        return;
    }
    window.addEventListener('hub:page', e => showPage(e.detail));
    showPage(hub.page());
})();
