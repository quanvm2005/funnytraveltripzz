/* The trip page: everything about one trip, opened with its code.
   Itinerary comes live from the organizer's Google Sheet, weather from Open-Meteo, driving time from OSRM. */
(() => {
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().trim();
    const icon = (name, cls = 'w-4 h-4') => `<i data-lucide="${name}" class="${cls}"></i>`;
    const icons = () => window.lucide?.createIcons();
    const DAY = 864e5;

    /* ---------- Small helpers ---------- */
    const store = {
        get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } },
        del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage blocked */ } }
    };
    // Keeps the last good answer, so the page still works with no signal on the road
    async function remember(key, load) {
        try {
            const value = await load();
            store.set(key, { at: Date.now(), value });
            return { value, at: Date.now(), old: false };
        } catch (e) {
            const kept = store.get(key);
            if (kept) return { value: kept.value, at: kept.at, old: true };
            throw e;
        }
    }
    async function getText(url) {
        const res = await fetch(url, { signal: AbortSignal.timeout?.(15000) });
        if (!res.ok) throw Object.assign(new Error(`${res.status}`), { status: res.status });
        return res.text();
    }
    const getJson = async url => JSON.parse(await getText(url));
    const clock = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const day = s => new Date(s + 'T00:00:00');
    const addDays = (s, n) => { const d = day(s); d.setDate(d.getDate() + n); return iso(d); };
    const pretty = (s, opts) => day(s).toLocaleDateString('en-US', opts || { weekday: 'short', month: 'short', day: 'numeric' });
    const card = 'soft-card rounded-3xl p-5 sm:p-6 shadow-lg shadow-baby-900/5';
    const title = (name, text) => `<h2 class="font-display font-extrabold text-lg text-slate-900 flex items-center gap-2">${icon(name, 'w-5 h-5 text-baby-600')}${text}</h2>`;
    const quiet = t => `<p class="text-sm text-slate-600 mt-2">${t}</p>`;

    const st = { code: '', trip: null, stop: null, plan: null, sheetTimer: 0, run: 0 };

    /* ---------- Sample trip (code DEMO) ---------- */
    const SAMPLE = [
        ['DEMO TRIP'], ['Date', 'Time', 'Activities', 'Price', 'Note', 'Link', 'Pay'],
        ['Day 1', '07:00', 'Leave Hanoi', '350,000', 'Limousine bus, about 6 hours', 'Hanoi Opera House', 'Group fund'],
        ['', '13:00', 'Lunch in Sa Pa town', '150,000', '', 'Sa Pa Market', 'Group fund'],
        ['', '15:00', 'Walk through Cat Cat village', '150,000', 'Wear shoes with grip', 'Cat Cat Village', 'Pay yourself'],
        ['', '19:00', 'Hot pot dinner', '200,000', '', '', 'Group fund'],
        ['Day 2', '08:00', 'Cable car up Fansipan', '800,000', 'Bring a warm jacket', 'Sun World Fansipan Legend', 'Pay yourself'],
        ['', '14:00', 'Herbal hot bath', '200,000', '', '', 'Pay yourself'],
        ['', '16:00', 'Head home', '350,000', '', '', 'Group fund'],
        ['Total', '', '', '2,200,000', '', '', '']
    ];
    const SAMPLE_DETAILS = { dest: { name: 'Sa Pa', lat: 22.34, lng: 103.84 }, from: { name: 'Hanoi', lat: 21.03, lng: 105.85 } };
    const isDemo = () => st.code === 'DEMO';
    const details = () => ({ ...(isDemo() ? SAMPLE_DETAILS : {}), ...(st.trip?.details || {}) });

    /* ---------- Opening a trip ---------- */
    const cleanCode = raw => String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase();
    function open(raw) {
        const code = cleanCode(raw);
        if (!code) return;
        store.set('ftt_last_trip', code);
        if (code !== st.code) close();
        st.code = code;
        if (hub.page() === 'trip') show(); else hub.go('trip');
    }
    function close() {
        pay.leave();
        st.stop?.(); st.stop = null;
        clearInterval(st.sheetTimer);
        pack.stop?.(); pack.stop = null;
        st.trip = null; st.plan = null; st.code = ''; st.run++;
    }
    function askCode(message) {
        $('trip-page').classList.add('hidden');
        $('trip-ask').classList.remove('hidden');
        $('trip-ask-note').textContent = message || '';
        $('trip-ask-note').classList.toggle('hidden', !message);
    }
    async function show() {
        if (!st.code) { askCode(''); return; }
        if (st.stop) { renderAll(); return; }
        const code = st.code, run = ++st.run;
        $('trip-ask').classList.add('hidden');
        $('trip-page').classList.remove('hidden');
        $('trip-head').innerHTML = `<div class="${card}"><p class="text-sm font-semibold text-slate-600" role="status">Opening trip ${esc(code)}…</p></div>`;
        $('trip-body').classList.add('hidden');
        await window.appReady;
        if (run !== st.run) return;
        const cacheKey = `ftt_trip_${code}`;
        let answered = false;
        const use = trip => { answered = true; const first = !st.trip; st.trip = trip; first ? renderAll() : refresh(); };
        st.stop = app.watchTrip(code, trip => {
            if (run !== st.run) return;
            if (trip) {
                const small = { ...trip, votes: {}, tripPlan: trip.tripPlan?.url?.startsWith('data:') ? null : trip.tripPlan || null };
                store.set(cacheKey, small);
                use(trip);
            } else if (trip === null) {
                store.del(cacheKey); store.del('ftt_last_trip');
                close();
                askCode(`No trip has the code “${code}”. Check it with your organizer.`);
            } else offline();
        });
        const offline = () => {
            if (answered || run !== st.run) return;
            const kept = store.get(cacheKey);
            if (kept) use(kept);
            else { close(); askCode('Couldn\'t open the trip. Check your connection and try again.'); }
        };
        setTimeout(offline, 8000);
    }

    /* ---------- Dates ---------- */
    // Locked dates win; while two schedules are being compared, the one with more votes; otherwise whatever the itinerary says.
    function dates() {
        const t = st.trip;
        if (t.status === 'ended') {
            if (t.finalMode === 'compare' && t.optionA && t.optionB) {
                let a = 0, b = 0;
                Object.values(t.guests || {}).forEach(g => { if (g.finalRsvp === 'optionA' || g.finalRsvp === 'both') a++; if (g.finalRsvp === 'optionB' || g.finalRsvp === 'both') b++; });
                const o = b > a ? t.optionB : t.optionA;
                return { start: o.startDate, end: o.endDate, note: a === b ? 'Two schedules are tied, showing Option A' : `Option ${b > a ? 'B' : 'A'} is ahead in the vote` };
            }
            if (t.finalStartDate) return { start: t.finalStartDate, end: t.finalEndDate && t.finalEndDate >= t.finalStartDate ? t.finalEndDate : t.finalStartDate, note: '' };
        }
        if (isDemo()) { const s = addDays(iso(new Date()), 3); return { start: s, end: addDays(s, 1), note: 'Sample dates' }; }
        const found = (st.plan?.days || []).map(d => d.date).filter(Boolean);
        if (found.length) return { start: found[0], end: found[found.length - 1], note: 'Dates from the itinerary. The group vote is still open.' };
        return null;
    }

    /* ---------- Page ---------- */
    function renderAll() {
        $('trip-ask').classList.add('hidden');
        $('trip-page').classList.remove('hidden');
        $('trip-body').classList.remove('hidden');
        pack.start();
        refresh();
        loadPlan();
        if (st.wantEdit === st.code) { st.wantEdit = null; if (app.canOrganize(st.trip)) openEdit(); }
        clearInterval(st.sheetTimer);
        st.sheetTimer = setInterval(() => { if (hub.page() === 'trip' && document.visibilityState === 'visible') { loadPlan(); renderPlan(); } }, 60000);
    }
    function refresh() {
        if (!st.trip) return;
        if (!isDemo() && app.canOrganize(st.trip)) window.dispatchEvent(new CustomEvent('organizer:trip', { detail: { code: st.code, title: st.trip.title } }));
        renderHead(); renderContact(); pay.draw(); pack.draw(); renderWeather(); renderRoute();
        const src = planSource();
        if (src.key !== st.planKey) loadPlan();
        icons();
    }
    function renderHead() {
        const t = st.trip, d = dates();
        let when = 'Dates are still being voted on', count = '';
        if (d) {
            when = d.start === d.end ? pretty(d.start, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : `${pretty(d.start)} to ${pretty(d.end, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}`;
            const today = iso(new Date()), left = Math.round((day(d.start) - day(today)) / DAY);
            count = left > 1 ? `${left} days to go` : left === 1 ? 'Tomorrow!' : today <= d.end ? (d.start === d.end ? 'Today!' : `Day ${1 - left} of ${Math.round((day(d.end) - day(d.start)) / DAY) + 1}`) : 'Finished';
        }
        const voted = t.status === 'ended';
        $('trip-head').innerHTML = `<div class="rounded-3xl p-5 sm:p-7 bg-gradient-to-br from-baby-700 to-baby-900 text-white shadow-xl shadow-baby-900/20">
            <div class="flex flex-wrap items-center gap-2 text-xs font-bold">
                <span class="px-2.5 py-1 rounded-full bg-white/15 font-mono">${esc(st.code)}</span>
                ${isDemo() ? '<span class="px-2.5 py-1 rounded-full bg-white/15">Sample trip</span>' : ''}
                ${t.tripType ? `<span class="px-2.5 py-1 rounded-full bg-white/15">${esc(t.tripType)}</span>` : ''}
                ${count ? `<span class="px-2.5 py-1 rounded-full bg-amber-400 text-amber-950">${count}</span>` : ''}
            </div>
            <h1 class="font-display font-extrabold text-2xl sm:text-4xl mt-3 leading-tight" style="text-wrap:balance">${esc(t.title)}</h1>
            <p class="mt-2 text-base sm:text-lg font-semibold text-baby-100">${esc(when)}${details().dest ? ` · ${esc(details().dest.name)}` : ''}</p>
            ${d?.note ? `<p class="mt-1 text-sm text-baby-200">${esc(d.note)}</p>` : ''}
            <div class="flex flex-wrap gap-2 mt-5">
                <button type="button" data-trip="vote" class="min-h-[44px] px-4 rounded-2xl bg-white text-baby-900 text-sm font-bold hover:bg-baby-50 inline-flex items-center gap-2">${icon('calendar-heart')}${voted ? 'Say if you\'re coming' : 'Vote on dates'}</button>
                <button type="button" data-trip="share" class="min-h-[44px] px-4 rounded-2xl bg-white/15 hover:bg-white/25 text-sm font-bold inline-flex items-center gap-2">${icon('link-2')}Copy trip link</button>
                ${!isDemo() && app.canOrganize(st.trip) ? `<button type="button" data-trip="edit" class="min-h-[44px] px-4 rounded-2xl bg-white/15 hover:bg-white/25 text-sm font-bold inline-flex items-center gap-2">${icon('pencil')}Trip settings</button>` : ''}
                <button type="button" data-trip="other" class="min-h-[44px] px-4 rounded-2xl hover:bg-white/15 text-sm font-bold">Open another trip</button>
            </div>
        </div>`;
        $('trip-organizer-entry').classList.toggle('hidden', isDemo() || app.canOrganize(st.trip));
    }

    /* ---------- Itinerary ---------- */
    function planSource() {
        const p = st.trip?.tripPlan;
        if (!p?.url) return isDemo() ? { kind: 'sample', key: 'sample' } : { kind: 'none', key: 'none' };
        const link = p.sourceUrl || p.previewUrl || p.url, sheet = link.match(/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/);
        if (sheet) { const gid = (link.match(/[#?&]gid=(\d+)/) || [])[1]; return { kind: 'sheet', key: link, id: sheet[1], gid }; }
        return { kind: p.url.startsWith('data:image/') ? 'image' : 'file', key: p.url.slice(0, 200), plan: p };
    }
    function parseCsv(text) {
        const rows = [[]];
        let cell = '', quoted = false;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
            else if (c === '"') quoted = true;
            else if (c === ',') { rows[rows.length - 1].push(cell); cell = ''; }
            else if (c === '\n') { rows[rows.length - 1].push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
            else cell += c;
        }
        rows[rows.length - 1].push(cell);
        return rows.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
    }
    // Column headings we understand, in English and Vietnamese (accents ignored)
    const COLUMNS = {
        date: /^(date|day|ngay)\b/, time: /^(time|gio|thoi gian|hour)\b/, what: /^(activit|hoat dong|noi dung|lich trinh|plan|itinerary|what)/,
        price: /^(price|cost|gia|chi phi|budget|tien)\b/, note: /^(note|ghi chu|detail|mo ta|description)/, place: /^(link|location|place|dia diem|map|where|address|dia chi)/, pay: /^(pay|paid|tra|thanh toan)/
    };
    function parseDate(text) {
        const m = text.match(/(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/);
        if (!m) return null;
        let d = +m[1], mo = +m[2];
        if (mo > 12 && d <= 12) [d, mo] = [mo, d];
        if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
        const make = y => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        if (m[3]) return make(m[3].length === 2 ? 2000 + +m[3] : +m[3]);
        const near = st.trip.finalStartDate ? day(st.trip.finalStartDate) : new Date(), y = near.getFullYear();
        return [y - 1, y, y + 1].map(make).sort((a, b) => Math.abs(day(a) - near) - Math.abs(day(b) - near))[0];
    }
    function readPlan(rows) {
        let at = -1, col = {};
        for (let i = 0; i < Math.min(rows.length, 12); i++) {
            const c = {};
            rows[i].forEach((cell, j) => { for (const k in COLUMNS) if (!(k in c) && COLUMNS[k].test(norm(cell))) { c[k] = j; break; } });
            if ('what' in c && Object.keys(c).length >= 2) { at = i; col = c; break; }
        }
        if (at < 0) return { table: rows.slice(0, 200) };
        const get = (r, k) => k in col ? r[col[k]] || '' : '', days = [];
        let total = null;
        rows.slice(at + 1).forEach(r => {
            const label = get(r, 'date');
            if (/^(total|tong)/.test(norm(r.find(Boolean)))) { total = get(r, 'price') || r.slice(1).find(Boolean) || ''; return; }
            if (label || !days.length) days.push({ label, date: parseDate(label), items: [] });
            const item = { time: get(r, 'time'), what: get(r, 'what'), price: get(r, 'price'), note: get(r, 'note'), place: get(r, 'place'), pay: get(r, 'pay') };
            if (item.what || item.note || item.place) days[days.length - 1].items.push(item);
        });
        const full = days.filter(d => d.items.length);
        return full.length ? { days: full, total } : { table: rows.slice(0, 200) };
    }
    async function loadPlan() {
        const src = planSource(), run = st.run;
        st.planKey = src.key;
        if (src.kind === 'sample') { st.plan = readPlan(SAMPLE); renderPlan(); return; }
        if (src.kind !== 'sheet') { st.plan = null; renderPlan(); return; }
        try {
            const got = await remember(`ftt_sheet_${src.id}_${src.gid || 0}`, async () => {
                const text = await getText(`https://docs.google.com/spreadsheets/d/${src.id}/export?format=csv${src.gid ? `&gid=${src.gid}` : ''}`);
                if (/^\s*<(!doctype|html)/i.test(text)) throw new Error('private');
                return text;
            });
            if (run !== st.run || src.key !== st.planKey) return;
            const changed = JSON.stringify(st.plan?.raw) !== JSON.stringify(got.value);
            const hadDates = JSON.stringify(dates());
            st.plan = { ...readPlan(parseCsv(got.value)), raw: got.value, at: got.at, old: got.old };
            if (changed || got.old) renderPlan(); else stamp();
            if (JSON.stringify(dates()) !== hadDates) { renderHead(); renderWeather(); }
        } catch (e) {
            if (run !== st.run) return;
            console.warn('Itinerary:', e);
            st.plan = { error: true };
            renderPlan();
        }
        icons();
    }
    function stamp() {
        const el = $('trip-plan-stamp');
        if (el && st.plan?.at) el.textContent = st.plan.old ? `No connection. Saved copy from ${clock(st.plan.at)}` : `Live from Google Sheets, updated ${clock(st.plan.at)}`;
    }
    const minutes = t => { const m = String(t).match(/(\d{1,2})\s*[:hg.]\s*(\d{2})?/i); return m ? +m[1] * 60 + +(m[2] || 0) : null; };
    // Which step is happening now (only on the trip's own days)
    function current(days) {
        const now = Date.now();
        let hit = null;
        days.forEach((d, i) => {
            if (!d.date) return;
            let add = 0, last = -1;
            d.items.forEach((it, j) => {
                let m = minutes(it.time);
                if (m === null) return;
                if (m + add < last) add += 1440;       // past midnight
                m += add; last = m;
                const at = day(d.date).getTime() + m * 6e4;
                if (at <= now && now - at < DAY / 2) hit = `${i}.${j}`;
            });
        });
        return hit;
    }
    function linkify(text) {
        return String(text).split(/(https?:\/\/\S+)/).map((part, i) => {
            if (i % 2 === 0) return esc(part);
            let host = 'link';
            try { host = new URL(part).hostname.replace(/^www\./, ''); } catch (e) { /* keep "link" */ }
            return `<a href="${esc(part)}" target="_blank" rel="noopener noreferrer" class="font-bold text-baby-700 underline">${esc(host)}</a>`;
        }).join('');
    }
    function renderPlan() {
        const box = $('trip-plan'), src = planSource(), p = st.plan;
        const head = `<div class="flex flex-wrap items-baseline justify-between gap-2">${title('route', 'Itinerary')}<span id="trip-plan-stamp" class="text-xs font-semibold text-slate-500"></span></div>`;
        if (src.kind === 'none') box.innerHTML = head + quiet('The organizer hasn\'t added the plan yet. It will show up here by itself.');
        else if (src.kind === 'image') box.innerHTML = head + `<img src="${esc(src.plan.url)}" alt="Trip plan" class="w-full rounded-2xl mt-4">`;
        else if (src.kind === 'file') box.innerHTML = head + quiet('This plan is a file, so it opens on its own. A Google Sheets link shows right here instead.') + `<button type="button" data-trip="file" class="mt-3 min-h-[44px] px-4 rounded-2xl bg-baby-600 hover:bg-baby-700 text-white text-sm font-bold">Open the plan</button>`;
        else if (!p) box.innerHTML = head + quiet('Loading the plan…');
        else if (p.error) box.innerHTML = head + quiet('The plan couldn\'t be loaded. If you\'re the organizer, open the sheet, choose Share, and set it to “Anyone with the link”.') + `<button type="button" data-trip="retry" class="mt-3 min-h-[44px] px-4 rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-900 text-sm font-bold">Try again</button>`;
        else if (p.table) box.innerHTML = head + `<div class="overflow-x-auto mt-4 -mx-1 px-1"><table class="w-full text-sm">${p.table.map((r, i) => `<tr class="border-b border-baby-100 ${i ? '' : 'font-bold text-baby-900 bg-baby-50'}">${r.map(c => `<td class="py-2 px-2 align-top">${linkify(c)}</td>`).join('')}</tr>`).join('')}</table></div>`;
        else {
            const now = isDemo() ? null : current(p.days);
            box.innerHTML = head + p.days.map((d, i) => `<section class="mt-5">
                <h3 class="inline-block px-3 py-1.5 rounded-full bg-baby-100 text-baby-900 text-sm font-extrabold">Day ${i + 1}${d.date ? ` · ${pretty(d.date)}` : /^day \d+$/i.test(d.label) || !d.label ? '' : ` · ${esc(d.label)}`}</h3>
                <ol class="mt-3">${d.items.map((it, j) => {
                    const on = now === `${i}.${j}`, chip = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold';
                    return `<li class="grid grid-cols-[52px_20px_minmax(0,1fr)] gap-x-2">
                        <span class="text-sm font-extrabold ${on ? 'text-amber-700' : 'text-baby-800'} pt-0.5 text-right tabular-nums">${esc(it.time)}</span>
                        <span class="relative flex justify-center"><span class="absolute inset-y-0 w-0.5 bg-baby-200"></span><span class="relative mt-1.5 w-3 h-3 rounded-full border-2 ${on ? 'bg-amber-400 border-amber-500 ring-4 ring-amber-200' : 'bg-white border-baby-500'}"></span></span>
                        <div class="pb-4 ${on ? '-mt-1.5 mb-2 p-3 rounded-2xl bg-amber-50 border border-amber-200' : ''}">
                            ${on ? '<span class="text-xs font-extrabold text-amber-800">Now</span>' : ''}
                            <p class="text-[15px] font-bold text-slate-900 leading-snug">${linkify(it.what || it.place)}</p>
                            ${it.note ? `<p class="text-sm text-slate-600 mt-0.5">${linkify(it.note)}</p>` : ''}
                            ${it.place || it.price || it.pay ? `<div class="flex flex-wrap gap-1.5 mt-1.5">
                                ${it.place ? `<a href="${/^https?:\/\//.test(it.place) ? esc(it.place) : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(it.place)}`}" target="_blank" rel="noopener noreferrer" class="${chip} bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-800 max-w-full">${icon('map-pin', 'w-3.5 h-3.5 shrink-0')}<span class="truncate">${esc(/^https?:/.test(it.place) ? 'Open link' : it.place)}</span></a>` : ''}
                                ${it.price ? `<span class="${chip} bg-emerald-50 border border-emerald-200 text-emerald-800">${esc(it.price)}</span>` : ''}
                                ${it.pay ? `<span class="${chip} bg-slate-100 text-slate-700">${esc(it.pay)}</span>` : ''}
                            </div>` : ''}
                        </div>
                    </li>`;
                }).join('')}</ol></section>`).join('') + (p.total ? `<p class="mt-2 pt-4 border-t border-baby-100 flex justify-between text-base font-extrabold text-slate-900"><span>Total</span><span>${esc(p.total)}</span></p>` : '');
        }
        stamp(); icons();
    }

    /* ---------- Weather ---------- */
    const SKY = c => c === 0 ? ['sun', 'Clear'] : c <= 2 ? ['cloud-sun', 'Some cloud'] : c === 3 ? ['cloud', 'Cloudy'] : c <= 48 ? ['cloud-fog', 'Fog'] : c <= 57 ? ['cloud-drizzle', 'Drizzle'] : c <= 67 || (c >= 80 && c <= 82) ? ['cloud-rain', 'Rain'] : c <= 77 || c === 85 || c === 86 ? ['snowflake', 'Snow'] : ['cloud-lightning', 'Storms'];
    async function renderWeather() {
        const box = $('trip-weather'), d = dates(), dest = details().dest;
        const head = title('cloud-sun', 'Weather');
        if (!dest) { box.dataset.key = ''; box.innerHTML = head + quiet('Shows up once the organizer adds the destination.'); return; }
        if (!d) { box.dataset.key = ''; box.innerHTML = head + quiet(`Shows up for ${esc(dest.name)} once the dates are set.`); return; }
        const end = d.end > addDays(d.start, 9) ? addDays(d.start, 9) : d.end, today = iso(new Date());
        const key = [dest.lat, dest.lng, d.start, end, today].join();
        if (box.dataset.key === key) return;
        box.dataset.key = key;
        box.innerHTML = head + quiet('Checking the forecast…');
        const where = `latitude=${dest.lat}&longitude=${dest.lng}&timezone=auto`;
        try {
            const soon = end <= addDays(today, 14) && d.start >= addDays(today, -60);
            const got = await remember(`ftt_sky_${key}`, async () => {
                if (soon) {
                    const w = (await getJson(`https://api.open-meteo.com/v1/forecast?${where}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&start_date=${d.start}&end_date=${end}`)).daily;
                    return w.time.map((t, i) => ({ t, code: w.weather_code[i], hi: w.temperature_2m_max[i], lo: w.temperature_2m_min[i], rain: w.precipitation_probability_max[i] }));
                }
                // Too far ahead for a forecast: average the same dates over the last three years
                const past = n => { const x = day(end); x.setFullYear(x.getFullYear() - n); return iso(x) <= addDays(today, -7); };
                let first = 1;
                while (!past(first)) first++;
                const back = [first, first + 1, first + 2];
                const years = await Promise.all(back.map(n => {
                    const old = s => { const x = day(s); x.setFullYear(x.getFullYear() - n); return iso(x); };
                    return getJson(`https://archive-api.open-meteo.com/v1/archive?${where}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&start_date=${old(d.start)}&end_date=${old(end)}`).then(j => j.daily);
                }));
                const avg = (k, i) => { const v = years.map(y => y[k][i]).filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
                return years[0].time.map((_, i) => ({ t: addDays(d.start, i), hi: avg('temperature_2m_max', i), lo: avg('temperature_2m_min', i), wet: years.filter(y => y.precipitation_sum[i] >= 1).length }));
            });
            if (box.dataset.key !== key) return;
            const deg = v => v === null || v === undefined ? '–' : `${Math.round(v)}°`;
            box.innerHTML = `<div class="flex flex-wrap items-baseline justify-between gap-2">${head}<span class="text-xs font-semibold text-slate-500">${esc(dest.name)}</span></div>
                <div class="mt-3 divide-y divide-baby-100">${got.value.map(x => {
                    const [ic, word] = 'code' in x ? (x.code === null ? ['cloud', ''] : SKY(x.code)) : x.wet >= 2 ? ['cloud-rain', 'Often rainy'] : ['cloud-sun', x.wet ? 'Sometimes rainy' : 'Usually dry'];
                    return `<div class="flex items-center gap-3 py-2.5"><span class="w-24 shrink-0 text-sm font-bold text-slate-900">${pretty(x.t)}</span>${icon(ic, 'w-7 h-7 shrink-0 text-baby-600')}<span class="flex-1 min-w-0 text-sm text-slate-600">${word}${x.rain >= 20 ? `, ${x.rain}% chance of rain` : ''}</span><span class="text-sm font-extrabold text-slate-900 tabular-nums">${deg(x.hi)} <span class="font-semibold text-slate-500">${deg(x.lo)}</span></span></div>`;
                }).join('')}</div>
                <p class="text-xs text-slate-500 mt-2">${soon ? (got.old ? `Saved forecast from ${clock(got.at)}.` : 'Forecast.') : 'What these dates were like over the last three years. The real forecast appears about two weeks before.'} Weather data by <a class="underline" href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>.</p>`;
        } catch (e) {
            if (box.dataset.key !== key) return;
            console.warn('Weather:', e);
            box.dataset.key = '';
            box.innerHTML = head + quiet('The forecast couldn\'t be loaded right now.');
        }
        icons();
    }

    /* ---------- Getting there ---------- */
    const crow = (a, b) => { const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
    const span = mins => { const m = Math.max(5, Math.round(mins / 5) * 5), h = Math.floor(m / 60); return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; };
    let picking = false;
    async function renderRoute() {
        const box = $('trip-route'), dest = details().dest, from = store.get('ftt_start') || details().from || null;
        const head = title('car-front', 'Getting there');
        if (!dest) { box.dataset.key = ''; box.innerHTML = head + quiet('Shows up once the organizer adds the destination.'); return; }
        const key = JSON.stringify([dest, from, picking]);
        if (box.dataset.key === key) return;
        box.dataset.key = key;
        const mine = !!store.get('ftt_start');
        const foot = `<div class="flex flex-wrap gap-2 mt-3">
            <button type="button" data-trip="start" class="min-h-[44px] px-3.5 rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-900 text-sm font-bold">${from ? 'Change starting place' : 'Set starting place'}</button>
            ${from ? `<a href="https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${dest.lat},${dest.lng}&travelmode=driving" target="_blank" rel="noopener noreferrer" class="min-h-[44px] px-3.5 rounded-2xl bg-baby-600 hover:bg-baby-700 text-white text-sm font-bold inline-flex items-center gap-2">${icon('navigation')}Google Maps</a>` : ''}</div>`;
        const pick = picking ? `<div class="mt-3 p-3 rounded-2xl bg-baby-50 border border-baby-200"><div id="trip-start-pick"></div>
            <div class="flex flex-wrap gap-2 mt-2"><button type="button" data-trip="locate" class="min-h-[44px] px-3 rounded-2xl bg-white border border-baby-200 text-sm font-bold text-baby-900 inline-flex items-center gap-2">${icon('locate')}Use my location</button>
            ${mine ? '<button type="button" data-trip="unstart" class="min-h-[44px] px-3 rounded-2xl text-sm font-bold text-baby-800">Use the group\'s start</button>' : ''}</div></div>` : '';
        const paint = body => {
            box.innerHTML = head + body + (picking ? pick : foot);
            if (picking) placePicker($('trip-start-pick'), 'trip-start-input', 'Where are you leaving from?', p => { if (p) { store.set('ftt_start', p); picking = false; renderRoute(); } });
            icons();
        };
        if (!from) { paint(quiet(`Add where you're leaving from to see how long it takes to reach ${esc(dest.name)}.`)); return; }
        const line = `<p class="mt-2 text-sm font-semibold text-slate-600">${esc(from.name)} to ${esc(dest.name)}</p>`, far = crow(from, dest);
        paint(line + quiet('Working out the drive…'));
        let drive = null;
        if (far < 2500) {
            try {
                drive = (await remember(`ftt_road_${[from.lat, from.lng, dest.lat, dest.lng].join()}`, async () => {
                    const r = await getJson(`https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${dest.lng},${dest.lat}?overview=false`);
                    return r.routes?.[0] ? { min: r.routes[0].duration / 60, km: r.routes[0].distance / 1000 } : { none: true };
                })).value;
            } catch (e) { console.warn('Route:', e); drive = { failed: true }; }
        }
        if (box.dataset.key !== key) return;
        let body = line;
        if (drive?.min) body += `<p class="font-display font-extrabold text-2xl text-slate-900 mt-1">${span(drive.min)} to ${span(drive.min * 1.4)}</p><p class="text-sm text-slate-600">${Math.round(drive.km).toLocaleString('en-US')} km by road. The longer time allows for traffic and stops.</p>`;
        else if (drive?.failed) body += quiet('The driving time couldn\'t be loaded. Google Maps below has it.');
        else body += quiet('There\'s no road route between these two places.');
        if (far > 400) body += `<p class="text-sm text-slate-600 mt-2">Flying: about ${span(far / 780 * 60 + 25)} in the air, plus airport time.</p>`;
        paint(body + '<p class="text-xs text-slate-500 mt-2">Routes by OSRM, map data © OpenStreetMap contributors.</p>');
    }

    /* ---------- Things to prepare ---------- */
    const BASICS = ['ID card or passport', 'Phone and charger', 'Power bank', 'Cash and bank card', 'Clothes for each day', 'Toothbrush and toiletries', 'Personal medicine', 'Rain jacket or umbrella', 'Water bottle'];
    const BY_TYPE = {
        'Leisure & Beach': ['Swimwear', 'Sunscreen', 'Sandals', 'Hat and sunglasses'], 'Adventure & Active': ['Shoes with good grip', 'Warm layer', 'Headlamp or torch', 'Insect repellent'],
        'Cultural & Heritage': ['Comfortable walking shoes', 'Modest outfit for temples'], 'Food & Culinary': ['Stomach medicine', 'Wet wipes'], 'Wellness & Eco': ['Swimwear or bathing clothes', 'Comfortable clothes', 'Insect repellent']
    };
    // Saved per trip as {ticks: {name: {on, t}}, extra: {id: {text, gone, t}}}. The newest change (t) wins when devices are combined.
    const pack = {
        data: { ticks: {}, extra: {} }, stop: null, uid: null, timer: 0,
        key() { return `ftt_pack_${st.code}${this.uid ? `_${this.uid}` : ''}`; },
        merge(a, b) {
            const out = { ticks: {}, extra: {} };
            for (const k of ['ticks', 'extra']) for (const id of new Set([...Object.keys(a?.[k] || {}), ...Object.keys(b?.[k] || {})])) { const x = a?.[k]?.[id], y = b?.[k]?.[id]; out[k][id] = !y || (x && x.t >= y.t) ? x : y; }
            return out;
        },
        start() {
            this.stop?.(); this.stop = null;
            const user = window.account?.user() || null, code = st.code;
            this.uid = null;
            const device = store.get(this.key());
            this.uid = user?.uid || null;
            this.data = this.merge(store.get(this.key()), device);
            if (user) {
                // Ticks made before signing in move into the account
                this.stop = account.watch(`trips/${code}`, saved => {
                    if (st.code !== code || this.uid !== user.uid) return;
                    const both = this.merge(this.data, saved), same = JSON.stringify(this.merge(saved, null)) === JSON.stringify(this.merge(both, null));
                    this.data = both; store.set(this.key(), both); this.draw();
                    if (!same) this.push(); else store.del(`ftt_pack_${code}`);
                });
            }
        },
        push() {
            clearTimeout(this.timer);
            const code = st.code, uid = this.uid, data = this.data;
            if (uid) this.timer = setTimeout(() => account.save(`trips/${code}`, data).then(() => store.del(`ftt_pack_${code}`)).catch(e => console.warn('Packing list:', e)), 500);
        },
        change(k, id, value) { this.data[k][id] = { ...this.data[k][id], ...value, t: Date.now() }; store.set(this.key(), this.data); this.push(); this.draw(); },
        items() {
            const own = details().packing, list = own?.length ? own : [...BASICS, ...(BY_TYPE[st.trip.tripType] || [])];
            return [...list.map(text => ({ id: norm(text), text })), ...Object.entries(this.data.extra).filter(([, x]) => !x.gone).map(([id, x]) => ({ id, text: x.text, mine: true }))];
        },
        draw() {
            if (!st.trip) return;
            const items = this.items(), done = items.filter(i => this.data.ticks[i.id]?.on).length, focus = document.activeElement?.closest?.('#trip-pack-list input')?.dataset.id;
            $('trip-pack-count').textContent = `${done} of ${items.length} ready`;
            $('trip-pack-bar').style.width = `${items.length ? done / items.length * 100 : 0}%`;
            $('trip-pack-list').innerHTML = items.map(i => {
                const on = !!this.data.ticks[i.id]?.on;
                return `<li class="flex items-center"><label class="flex-1 min-w-0 flex items-center gap-3 min-h-[44px] px-2 rounded-xl hover:bg-baby-50 cursor-pointer">
                    <input type="checkbox" data-id="${esc(i.id)}" ${on ? 'checked' : ''} class="w-5 h-5 shrink-0 accent-baby-600"><span class="text-[15px] font-semibold ${on ? 'line-through text-slate-500' : 'text-slate-900'}">${esc(i.text)}</span></label>
                    ${i.mine ? `<button type="button" data-trip="drop" data-id="${esc(i.id)}" aria-label="Remove ${esc(i.text)}" class="w-11 h-11 text-slate-500 hover:text-rose-600 flex items-center justify-center">${icon('x')}</button>` : ''}</li>`;
            }).join('');
            if (focus) [...document.querySelectorAll('#trip-pack-list input')].find(x => x.dataset.id === focus)?.focus({ preventScroll: true });
            const user = window.account?.user();
            $('trip-pack-save').innerHTML = user ? 'Saved to your account, so it\'s the same on all your devices.'
                : window.account?.ready() ? 'Saved on this device. <button type="button" data-trip="signin" class="font-bold text-baby-700 underline py-2">Sign in with Google</button> to keep it on all your devices.' : 'Saved on this device.';
            icons();
        }
    };

    /* ---------- Payments ----------
       Kept on the trip as {paid: {id: true}, extra: {id: name}, off: {id: true}}. The database only lets the organizer write it. */
    const pay = {
        draft: null, timer: 0, undo: null,
        data() { const p = this.draft || st.trip?.payments || {}; return { paid: { ...p.paid }, extra: { ...p.extra }, off: { ...p.off } }; },
        people() {
            const p = this.data();
            return [...Object.entries(st.trip.guests || {}).filter(([id, g]) => p.paid[id] || g?.finalRsvp !== 'unavailable').map(([id, g]) => ({ id, name: g?.name || 'Guest' })), ...Object.entries(p.extra).map(([id, name]) => ({ id, name }))]
                .filter(x => !p.off[x.id]).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        },
        change(edit) {
            if (!app.canOrganize(st.trip)) return;
            const p = this.data(); edit(p); this.draft = p;
            this.draw();
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.save(), 400);      // several quick ticks become one save
        },
        async save() {
            clearTimeout(this.timer); this.timer = 0;
            const sent = this.draft, code = st.code;
            if (!sent || !code) return;
            try { await app.saveTripInfo(code, { payments: sent }); }
            catch (e) { console.warn('Payments:', e); app.toast('Payments weren\'t saved. Check your connection and that you\'re signed in as the organizer.', 'error'); }
            if (st.code !== code || this.draft !== sent) return;   // ticked again meanwhile: the next save has it
            if (st.trip) st.trip = { ...st.trip, payments: JSON.stringify(st.trip.payments) === JSON.stringify(sent) ? sent : st.trip.payments };
            this.draft = null; this.draw();
        },
        leave() { if (this.timer) this.save(); this.draft = null; this.undo = null; },
        draw() {
            if (!st.trip) return;
            const boss = app.canOrganize(st.trip), p = this.data(), me = app.userId(), mine = !boss && st.trip.guests?.[me] && !p.off[me];
            $('trip-pay').classList.toggle('hidden', !boss && !mine);
            $('trip-pay-all').classList.toggle('hidden', !boss);
            $('trip-pay-mine').classList.toggle('hidden', !mine);
            $('trip-pay-title').textContent = boss ? 'Payments' : 'Your payment';
            if (!boss) {
                $('trip-pay-count').textContent = '';
                $('trip-pay-list').innerHTML = '';
                if (mine) { $('trip-pay-mine').textContent = p.paid[me] ? '✓ Paid. The organizer has marked your payment.' : 'Not marked as paid yet.'; $('trip-pay-mine').className = `mt-3 text-base font-bold ${p.paid[me] ? 'text-emerald-800' : 'text-amber-800'}`; }
                return;
            }
            const all = this.people(), done = all.filter(x => p.paid[x.id]).length, focus = document.activeElement?.closest?.('#trip-pay-list input')?.dataset.id;
            $('trip-pay-count').textContent = `${done} of ${all.length} paid`;
            $('trip-pay-bar').style.width = `${all.length ? done / all.length * 100 : 0}%`;
            const btn = (act, text) => `<button type="button" data-trip="${act}" class="min-h-[44px] px-4 rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-900 text-sm font-bold">${text}</button>`;
            $('trip-pay-actions').innerHTML = (done < all.length ? btn('pay-all', 'Mark all as paid') : all.length ? btn('pay-none', 'Untick all') : '') + (this.undo ? btn('pay-undo', 'Undo') : '');
            $('trip-pay-list').innerHTML = all.map(x => {
                const on = !!p.paid[x.id];
                return `<li class="flex items-center"><label class="flex-1 min-w-0 flex items-center gap-3 min-h-[44px] px-2 rounded-xl hover:bg-baby-50 cursor-pointer">
                    <input type="checkbox" data-id="${esc(x.id)}" ${on ? 'checked' : ''} class="w-5 h-5 shrink-0 accent-emerald-600"><span class="flex-1 min-w-0 truncate text-[15px] font-semibold text-slate-900">${esc(x.name)}</span>
                    <span class="shrink-0 px-2.5 py-1 rounded-full text-xs font-bold ${on ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'}">${on ? 'Paid' : 'Not paid'}</span></label>
                    <button type="button" data-trip="pay-drop" data-id="${esc(x.id)}" aria-label="Remove ${esc(x.name)} from this list" class="w-11 h-11 text-slate-500 hover:text-rose-600 flex items-center justify-center">${icon('x')}</button></li>`;
            }).join('') || '<li class="px-2 py-2 text-sm text-slate-600">No one yet. People appear here once they vote, or you can add them below.</li>';
            if (focus) [...document.querySelectorAll('#trip-pay-list input')].find(x => x.dataset.id === focus)?.focus({ preventScroll: true });
            icons();
        }
    };

    /* ---------- Organizer contact ---------- */
    function renderContact() {
        const d = details(), name = d.contact || st.trip.createdBy || 'Organizer', phone = d.phone || '';
        $('trip-contact').innerHTML = title('phone', 'Trip organizer') + `<div class="flex items-center gap-3 mt-3">
            <span class="w-12 h-12 shrink-0 rounded-full bg-baby-600 text-white font-display font-extrabold text-xl flex items-center justify-center" aria-hidden="true">${esc(name.trim()[0]?.toUpperCase() || '?')}</span>
            <div class="min-w-0"><p class="text-base font-extrabold text-slate-900 truncate">${esc(name)}</p><p class="text-sm text-slate-600">${phone ? esc(phone) : 'No phone number added'}</p></div></div>
            ${phone ? `<div class="flex gap-2 mt-3"><a href="tel:${esc(phone.replace(/[^\d+]/g, ''))}" class="flex-1 min-h-[44px] rounded-2xl bg-baby-600 hover:bg-baby-700 text-white text-sm font-bold inline-flex items-center justify-center gap-2">${icon('phone')}Call</a>
            <button type="button" data-trip="copyphone" class="flex-1 min-h-[44px] rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-900 text-sm font-bold">Copy number</button></div>`
            : app.canOrganize(st.trip) && !isDemo() ? '<button type="button" data-trip="edit" class="mt-3 min-h-[44px] px-4 rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-900 text-sm font-bold">Add your phone number</button>' : ''}`;
    }

    /* ---------- Place search box ---------- */
    function placePicker(box, id, label, onPick, start) {
        let chosen = start || null, timer = 0, run = 0;
        box.innerHTML = `<label for="${id}" class="block text-xs font-bold text-baby-800 mb-1">${label}</label>
            <input type="text" id="${id}" autocomplete="off" placeholder="Search a town, city or province" class="w-full px-4 py-3 rounded-2xl bg-white border-2 border-baby-200 focus:border-baby-500 outline-none text-base font-semibold text-slate-900 placeholder:font-normal placeholder:text-slate-500">
            <div class="mt-1 rounded-2xl overflow-hidden" role="listbox"></div>`;
        const input = box.querySelector('input'), list = box.querySelector('[role=listbox]');
        input.value = chosen?.name || '';
        const choose = p => { chosen = p; input.value = p.name; list.innerHTML = ''; onPick?.(p); };
        input.addEventListener('input', () => {
            chosen = null; onPick?.(null);
            clearTimeout(timer);
            const q = input.value.trim(), mine = ++run;
            const at = q.match(/^(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)$/);
            if (at) { choose({ name: q, lat: +at[1], lng: +at[2] }); return; }
            if (q.length < 2) { list.innerHTML = ''; return; }
            timer = setTimeout(async () => {
                list.innerHTML = '<p class="p-3 text-sm text-slate-600 bg-white">Searching…</p>';
                try {
                    const found = await globezz.find(q);
                    if (mine !== run) return;
                    list.innerHTML = found.length ? '' : '<p class="p-3 text-sm text-slate-600 bg-white">Nothing found. Try the nearest town.</p>';
                    found.forEach(p => {
                        const b = document.createElement('button');
                        b.type = 'button'; b.setAttribute('role', 'option');
                        b.className = 'block w-full text-left px-4 py-2.5 bg-white hover:bg-baby-50 border-b border-baby-100';
                        b.innerHTML = `<span class="block text-sm font-bold text-slate-900">${esc(p.name)}</span><span class="block text-xs text-slate-500">${esc(p.sub)}</span>`;
                        b.onclick = () => choose({ name: p.name, lat: p.lat, lng: p.lng });
                        list.append(b);
                    });
                } catch (e) { if (mine === run) list.innerHTML = '<p class="p-3 text-sm text-slate-600 bg-white">Places couldn\'t be loaded. Try again.</p>'; }
            }, 200);
        });
        return { value: () => chosen, unsure: () => !chosen && !!input.value.trim(), clear() { chosen = null; input.value = ''; list.innerHTML = ''; } };
    }

    /* ---------- Organizer: edit details ---------- */
    const PHONE = /^\+?[\d\s().-]{6,20}$/;
    let destPick = null, fromPick = null;
    function openEdit() {
        const d = details();
        destPick = placePicker($('trip-edit-dest'), 'trip-edit-dest-input', 'Destination', null, d.dest);
        fromPick = placePicker($('trip-edit-from'), 'trip-edit-from-input', 'Group leaves from', null, d.from);
        $('trip-edit-title').value = st.trip.title || '';
        $('trip-edit-name').value = d.contact || st.trip.createdBy || '';
        $('trip-edit-phone').value = d.phone || '';
        const src = planSource();
        $('trip-edit-plan').value = src.kind === 'sheet' ? (st.trip.tripPlan.sourceUrl || `https://docs.google.com/spreadsheets/d/${src.id}/edit`) : st.trip.tripPlan?.sourceUrl || '';
        $('trip-edit-plan').dataset.was = $('trip-edit-plan').value;
        $('trip-edit-pack').value = (d.packing?.length ? d.packing : [...BASICS, ...(BY_TYPE[st.trip.tripType] || [])]).join('\n');
        $('trip-edit-error').textContent = '';
        $('trip-edit').showModal();
    }
    async function saveEdit(e) {
        e.preventDefault();
        const bad = m => { $('trip-edit-error').textContent = m; };
        const phone = $('trip-edit-phone').value.trim(), link = $('trip-edit-plan').value.trim();
        if (destPick.unsure()) return bad('Choose the destination from the list.');
        if (fromPick.unsure()) return bad('Choose the starting place from the list.');
        if (phone && !PHONE.test(phone)) return bad('That phone number doesn\'t look right. Use digits only, like +84 912 345 678.');
        if (link && !/^https:\/\//.test(link)) return bad('The itinerary link should start with https://');
        const updates = { title: $('trip-edit-title').value.trim() || st.trip.title, details: { ...(st.trip.details || {}), dest: destPick.value(), from: fromPick.value(), contact: $('trip-edit-name').value.trim(), phone, packing: $('trip-edit-pack').value.split('\n').map(x => x.trim()).filter(Boolean).slice(0, 60) } };
        if (link !== $('trip-edit-plan').dataset.was) updates.tripPlan = link ? app.planFromLink(link, st.code) : null;
        const button = $('trip-edit-save');
        button.disabled = true; button.textContent = 'Saving…';
        try { await app.saveTripInfo(st.code, updates); $('trip-edit').close(); }
        catch (err) { console.warn(err); bad(err.code === 'permission-denied' ? 'Only the signed-in organizer can change this trip.' : 'Couldn\'t save. Check your connection and try again.'); }
        button.disabled = false; button.textContent = 'Save';
    }

    /* ---------- Clicks ---------- */
    async function copy(text, done) {
        try { await navigator.clipboard.writeText(text); app.toast(done, 'success'); } catch (e) { app.toast(text, 'info'); }
    }
    $('trip-view').addEventListener('click', async e => {
        const b = e.target.closest('[data-trip]');
        if (!b) return;
        const act = b.dataset.trip;
        if (act === 'vote') { const code = st.code; hub.go('trips'); setTimeout(() => { $('guest-code-input').value = code; $('guest-name-input').focus(); }, 60); }
        else if (act === 'share') copy(`${location.origin}${location.pathname}?trip=${encodeURIComponent(st.code)}`, 'Trip link copied!');
        else if (act === 'other') { close(); store.del('ftt_last_trip'); askCode(''); $('trip-code-input').value = ''; $('trip-code-input').focus(); }
        else if (act === 'edit') openEdit();
        else if (act === 'organizer') { if (await app.ensureOrganizer()) { refresh(); openEdit(); } }
        else if (act === 'retry') { st.plan = null; renderPlan(); loadPlan(); }
        else if (act === 'file') app.openTripPlanViewer(st.trip.tripPlan);
        else if (act === 'copyphone') copy(details().phone, 'Number copied!');
        else if (act === 'start') { picking = true; renderRoute().then(() => $('trip-start-input')?.focus()); }
        else if (act === 'unstart') { store.del('ftt_start'); picking = false; renderRoute(); }
        else if (act === 'locate') {
            if (!navigator.geolocation) { app.toast('Your browser can\'t share a location. Search for your town instead.', 'error'); return; }
            b.disabled = true;
            navigator.geolocation.getCurrentPosition(p => { store.set('ftt_start', { name: 'Your location', lat: +p.coords.latitude.toFixed(3), lng: +p.coords.longitude.toFixed(3) }); picking = false; renderRoute(); },
                () => { b.disabled = false; app.toast('Couldn\'t get your location. Search for your town instead.', 'error'); }, { timeout: 12000 });
        }
        else if (act === 'signin') account.signIn();
        else if (act === 'drop') pack.change('extra', b.dataset.id, { gone: true });
        else if (act === 'pay-all' || act === 'pay-none') { pay.undo = pay.data().paid; const list = pay.people(); pay.change(p => list.forEach(x => { if (act === 'pay-all') p.paid[x.id] = true; else delete p.paid[x.id]; })); }
        else if (act === 'pay-undo') { const was = pay.undo; pay.undo = null; pay.change(p => { p.paid = was; }); }
        else if (act === 'pay-drop') { pay.undo = null; pay.change(p => { const id = b.dataset.id; delete p.paid[id]; if (p.extra[id]) delete p.extra[id]; else p.off[id] = true; }); }
        else if (act === 'close-edit') $('trip-edit').close();
    });
    $('trip-pack-list').addEventListener('change', e => { if (e.target.dataset.id) pack.change('ticks', e.target.dataset.id, { on: e.target.checked }); });
    $('trip-pack-add').addEventListener('submit', e => {
        e.preventDefault();
        const text = $('trip-pack-new').value.trim().slice(0, 80);
        if (!text) return;
        $('trip-pack-new').value = '';
        pack.change('extra', 'x' + Date.now().toString(36), { text, gone: false });
    });
    $('trip-pay-list').addEventListener('change', e => { const id = e.target.dataset.id, on = e.target.checked; if (id) { pay.undo = null; pay.change(p => { if (on) p.paid[id] = true; else delete p.paid[id]; }); } });
    $('trip-pay-add').addEventListener('submit', e => {
        e.preventDefault();
        const name = $('trip-pay-new').value.trim();
        if (!name) return;
        $('trip-pay-new').value = '';
        pay.change(p => { p.extra['x' + Date.now().toString(36)] = name; });
    });
    window.addEventListener('pagehide', () => { if (pay.timer) pay.save(); });
    $('trip-edit-form').addEventListener('submit', saveEdit);
    [['home-trip-form', 'home-trip-code'], ['trip-code-form', 'trip-code-input']].forEach(([form, input]) => {
        $(input).addEventListener('input', e => { e.target.value = cleanCode(e.target.value); });
        $(form).addEventListener('submit', e => { e.preventDefault(); open($(input).value); });
    });

    /* ---------- Create-trip form: destination and phone ---------- */
    const newDest = placePicker($('org-dest'), 'org-dest-input', 'Destination <span class="text-slate-500 font-semibold">(optional, for weather and travel time)</span>');
    window.trip = {
        open,
        settings(code) { if (hub.page() === 'trip' && st.code === code && st.trip) openEdit(); else { st.wantEdit = code; open(code); } },
        // Used by the create form; returns null (with a message) if something needs fixing
        newDetails() {
            const phone = $('org-phone-input').value.trim();
            if (newDest.unsure()) { app.toast('Choose the destination from the list, or clear it.', 'error'); return null; }
            if (phone && !PHONE.test(phone)) { app.toast('That phone number doesn\'t look right.', 'error'); return null; }
            return { dest: newDest.value(), phone };
        }
    };

    window.addEventListener('account:changed', () => { if (st.trip) { pack.start(); pack.draw(); } });
    window.addEventListener('organizer:changed', () => { if (st.trip && hub.page() === 'trip') refresh(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && hub.page() === 'trip' && st.trip) loadPlan(); });
    window.addEventListener('hub:page', e => { if (e.detail === 'trip') enter(); else if (st.stop) { const code = st.code; close(); st.code = code; } });
    function enter() {
        if (!st.code) st.code = cleanCode(new URLSearchParams(location.search).get('trip')) || store.get('ftt_last_trip') || '';
        show();
    }
    if (hub.page() === 'trip') enter();
})();
