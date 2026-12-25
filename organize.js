/* The organizer area: "My trips", creating a trip, and what new organizers see.
   Who may organize is decided in index.html (ORGANIZING) and enforced by the database rules. */
(() => {
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const icon = (name, cls = 'w-4 h-4') => `<i data-lucide="${name}" class="${cls}"></i>`;
    const icons = () => window.lucide?.createIcons();
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const PRIMARY = 'min-h-[48px] px-5 rounded-2xl bg-baby-600 hover:bg-baby-700 text-white font-display font-bold text-sm inline-flex items-center justify-center gap-2';
    const SOFT = 'min-h-[44px] px-3.5 rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-baby-900 text-sm font-bold inline-flex items-center justify-center gap-2';
    const day = s => new Date(s + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

    /* ---------- Who is here? ----------
       local: no cloud, trips stay on this device · ready: signed in and allowed to organize
       confirm: allowed, but needs one more Google tap · invite: signed in, not an organizer yet · out: signed out */
    function mode() {
        if (app.deviceOnly()) return 'local';
        if (app.organizerUser()) return 'ready';
        const user = account.user();
        return !user ? 'out' : app.mayOrganize(user) ? 'confirm' : 'invite';
    }

    /* ---------- My trips ----------
       A private list in the organizer's own account: {CODE: {title, at, gone}}. The newest change wins. */
    const mine = { uid: null, data: {}, stop: null, live: {}, stops: [] };
    const read = k => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch (e) { return {}; } };
    const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };
    const merge = (a, b) => { const out = { ...a }; for (const c in b || {}) if (!out[c] || b[c].at > out[c].at) out[c] = b[c]; return out; };
    const key = () => `ftt_mytrips_${mine.uid}`;
    function load() {
        const uid = app.organizerUser()?.uid || (account.user() && app.mayOrganize(account.user()) ? account.user().uid : null);
        if (uid === mine.uid && (mine.stop || !account.user())) return;
        mine.stop?.(); mine.stop = null;
        mine.uid = uid; mine.data = uid ? read(key()) : {};
        if (!uid || account.user()?.uid !== uid) return;
        mine.stop = account.watch('organizer/trips', saved => {
            if (mine.uid !== uid) return;
            const both = merge(mine.data, saved);
            const behind = Object.keys(both).some(c => !saved?.[c] || saved[c].at < both[c].at);
            mine.data = both; write(key(), both);
            if (behind) push();
            if (hub.page() === 'organize') watchTrips();
        });
    }
    const push = () => { if (account.user()?.uid === mine.uid) account.save('organizer/trips', mine.data).catch(e => console.warn('My trips:', e)); };
    function note(code, change) {
        if (!code || code === 'DEMO' || app.deviceOnly()) return;
        load();
        if (!mine.uid) return;
        const old = mine.data[code];
        if (old && !!old.gone === !!change.gone && (change.gone || old.title === change.title)) return;
        mine.data = { ...mine.data, [code]: { title: change.title || old?.title || code, gone: !!change.gone, at: Date.now() } };
        write(key(), mine.data); push();
    }
    function list() {
        if (app.deviceOnly()) return Object.values(app.localTrips()).filter(t => t.code !== 'DEMO').map(t => ({ code: t.code, title: t.title }));
        return Object.entries(mine.data).filter(([, t]) => !t.gone).sort((a, b) => b[1].at - a[1].at).map(([code, t]) => ({ code, title: t.title }));
    }

    /* ---------- Page ---------- */
    let creating = false;
    async function enter() {
        await window.appReady;
        if (hub.page() !== 'organize') return;
        load(); watchTrips();
    }
    function stopWatching() { mine.stops.forEach(s => s()); mine.stops = []; mine.live = {}; }
    function watchTrips() {
        stopWatching();
        const m = mode();
        if (m === 'ready' || m === 'local') list().slice(0, 30).forEach(({ code }) => {
            mine.stops.push(app.watchTrip(code, trip => {
                if (trip === null) { note(code, { gone: true }); delete mine.live[code]; }
                else if (trip) { mine.live[code] = trip; note(code, { title: trip.title }); }
                draw();
            }));
        });
        draw();
    }
    function draw() {
        if (hub.page() !== 'organize') return;
        const m = mode(), open = m === 'ready' || m === 'local';
        if (!open) creating = false;
        $('organizer-create-card').classList.toggle('hidden', !creating);
        $('organize-home').classList.toggle('hidden', creating);
        if (!creating) $('organize-home').innerHTML = open ? dashboard(m) : welcome(m);
        icons();
    }

    const STEPS = [
        ['Name it, get a code', 'Your trip gets its own code. That\'s all your friends need to get in.', '<span class="px-4 py-2.5 rounded-xl bg-white border-2 border-dashed border-baby-400 font-mono font-extrabold text-lg text-baby-900 -rotate-3">DANANG-K7P</span>'],
        ['Friends vote on dates', 'Everyone marks the days they\'re free, and you see which dates work for the most people.', `<span class="grid grid-cols-5 gap-1.5">${[1, 1, 0, 2, 0, 0, 1, 1, 1, 2].map(x => `<span class="w-6 h-6 rounded-md ${x === 1 ? 'bg-baby-500' : x === 2 ? 'bg-rose-400' : 'bg-white border border-baby-200'}"></span>`).join('')}</span>`],
        ['Lock it and share the plan', 'Pick the dates, add your Google Sheet, and track who has paid. The trip page does the rest.', `<span class="flex gap-2">${['route', 'cloud-sun', 'luggage', 'wallet'].map(i => `<span class="w-11 h-11 rounded-xl bg-white flex items-center justify-center text-baby-700">${icon(i, 'w-5 h-5')}</span>`).join('')}</span>`]
    ];
    function welcome(m) {
        const user = account.user(), first = esc((user?.displayName || '').split(' ')[0]);
        const box = m === 'out' ? (account.ready()
            ? `<button type="button" data-org="signin" class="${PRIMARY} sm:text-base">${icon('log-in')}Sign in with Google to start</button><p class="text-sm text-baby-100 mt-3">Organizing is by invitation for now. Invited accounts get in right after signing in.</p>`
            : '<p class="text-sm text-baby-100">Sign-in isn\'t available here right now.</p>')
            : m === 'confirm' ? `<button type="button" data-org="confirm" class="${PRIMARY} sm:text-base">${icon('key-round')}Open organizer mode</button><p class="text-sm text-baby-100 mt-3">One more tap with Google to confirm it's you.</p>`
            : `<p class="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-amber-400 text-amber-950 text-sm font-bold">${icon('ticket')}By invitation for now</p><p class="text-sm text-baby-100 mt-3">${first ? `Thanks for signing in, ${first}. ` : ''}Your account can't create trips yet. You can still join trips, vote on dates and fill in your globe.</p>`;
        return `<div class="rounded-3xl p-6 sm:p-10 bg-gradient-to-br from-baby-700 to-baby-900 text-white shadow-xl shadow-baby-900/20">
                <h1 class="font-display font-extrabold text-3xl sm:text-5xl leading-tight" style="text-wrap:balance">Organize your own trip</h1>
                <p class="mt-3 mb-6 text-base sm:text-lg text-baby-100 max-w-xl">You bring the idea. We handle the "when is everyone free?" part.</p>${box}</div>
            <ol class="grid grid-cols-1 md:grid-cols-3 gap-5 mt-5">${STEPS.map(([title, text, art]) => `<li class="soft-card rounded-3xl p-5 shadow-lg shadow-baby-900/5">
                <div class="h-28 rounded-2xl bg-gradient-to-br from-baby-100 to-baby-200 flex items-center justify-center" aria-hidden="true">${art}</div>
                <h2 class="font-display font-extrabold text-lg text-slate-900 mt-4">${title}</h2><p class="text-sm text-slate-600 mt-1">${text}</p></li>`).join('')}</ol>
            ${m === 'invite' ? `<div class="flex flex-wrap gap-2 mt-5"><button type="button" onclick="hub.go('trip')" class="${SOFT}">Join a trip</button><button type="button" onclick="hub.go('globezz')" class="${SOFT}">Open my globe</button></div>` : ''}`;
    }

    // What still needs doing before the trip is ready to share; each missing piece links to where it's set
    function setup(t) {
        const d = t.details || {};
        return [['Lock dates', t.status === 'ended' && t.finalMode !== 'compare', 'poll'], ['Destination', !!d.dest, 'settings'], ['Starting place', !!d.from, 'settings'], ['Itinerary', !!t.tripPlan?.url, 'settings'], ['Phone number', !!d.phone, 'settings']];
    }
    function tripCard({ code, title }) {
        const t = mine.live[code];
        if (!t) return `<li class="soft-card rounded-3xl p-5 shadow-lg shadow-baby-900/5"><p class="font-display font-extrabold text-xl text-slate-900">${esc(title)}</p><p class="text-sm text-slate-600 mt-1">Loading…</p></li>`;
        const people = Object.values(t.guests || {}), voted = people.filter(g => g.doneVoting || g.finalRsvp).length, paid = Object.keys(t.payments?.paid || {}).length;
        const when = t.status !== 'ended' ? ['Voting open', 'bg-sky-100 text-sky-800'] : t.finalMode === 'compare' ? ['Choosing between 2 dates', 'bg-indigo-100 text-indigo-800'] : [t.finalEndDate && t.finalEndDate !== t.finalStartDate ? `${day(t.finalStartDate)} to ${day(t.finalEndDate)}` : day(t.finalStartDate), 'bg-emerald-100 text-emerald-800'];
        const checks = setup(t), done = checks.filter(c => c[1]).length;
        const fact = (n, label) => `<div class="rounded-2xl bg-baby-50 border border-baby-200 py-2 text-center"><p class="font-display font-extrabold text-xl text-baby-900 leading-tight">${n}</p><p class="text-xs font-semibold text-slate-600">${label}</p></div>`;
        return `<li class="soft-card rounded-3xl p-5 shadow-lg shadow-baby-900/5 flex flex-col">
            <div class="flex flex-wrap items-center gap-2"><button type="button" data-org="copycode" data-code="${esc(code)}" aria-label="Copy code ${esc(code)}" class="min-h-[32px] px-3 rounded-full bg-baby-900 text-white text-xs font-mono font-extrabold inline-flex items-center gap-1.5">${esc(code)}${icon('copy', 'w-3.5 h-3.5')}</button><span class="px-3 py-1.5 rounded-full text-xs font-bold ${when[1]}">${when[0]}</span></div>
            <h2 class="font-display font-extrabold text-xl text-slate-900 mt-3 leading-snug">${esc(t.title)}</h2>
            <div class="grid grid-cols-3 gap-2 mt-3">${fact(people.length, 'joined')}${fact(voted, 'voted')}${fact(paid, 'paid')}</div>
            <div class="flex items-center justify-between mt-4 text-sm font-bold text-slate-900"><span>${done === checks.length ? 'Ready to go' : 'Trip setup'}</span><span class="text-slate-600">${done} of ${checks.length}</span></div>
            <div class="flex gap-1 mt-1.5" aria-hidden="true">${checks.map(c => `<span class="h-2 flex-1 rounded-full ${c[1] ? 'bg-emerald-500' : 'bg-baby-200'}"></span>`).join('')}</div>
            ${done < checks.length ? `<div class="flex flex-wrap gap-1.5 mt-2.5">${checks.filter(c => !c[1]).map(([label, , act]) => `<button type="button" data-org="${act}" data-code="${esc(code)}" class="min-h-[36px] px-3 rounded-full border-2 border-dashed border-baby-300 hover:border-baby-500 text-xs font-bold text-baby-800 inline-flex items-center gap-1">${icon('plus', 'w-3.5 h-3.5')}${label}</button>`).join('')}</div>` : ''}
            <div class="grid grid-cols-2 gap-2 mt-auto pt-4">
                <button type="button" data-org="settings" data-code="${esc(code)}" class="${PRIMARY} !px-3">${icon('settings')}Trip settings</button>
                <button type="button" data-org="poll" data-code="${esc(code)}" class="${SOFT}">${icon('bar-chart-3')}Votes</button>
                <button type="button" data-org="view" data-code="${esc(code)}" class="${SOFT}">${icon('map')}Trip page</button>
                <button type="button" data-org="invite" data-code="${esc(code)}" class="${SOFT}">${icon('send')}Copy invite</button>
            </div></li>`;
    }
    function dashboard(m) {
        const trips = list(), name = (app.organizerUser()?.displayName || account.user()?.displayName || '').split(' ')[0];
        return `<div class="flex flex-wrap items-end justify-between gap-4 mb-5">
                <div><p class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400 text-amber-950 text-xs font-extrabold">${icon('crown', 'w-3.5 h-3.5')}Organizer mode</p>
                <h1 class="font-display font-extrabold text-3xl sm:text-4xl text-slate-900 mt-2">${name ? `${esc(name)}'s trips` : 'My trips'}</h1>${m === 'local' ? '<p class="text-sm text-slate-600 mt-1">Trips made here stay on this device.</p>' : ''}</div>
                <button type="button" data-org="new" class="${PRIMARY} sm:text-base">${icon('plus', 'w-5 h-5')}Organize a new trip</button></div>
            <ul class="grid grid-cols-1 md:grid-cols-2 gap-5">${trips.map(tripCard).join('')}
                <li><button type="button" data-org="new" class="w-full h-full min-h-[180px] rounded-3xl border-[3px] border-dashed border-baby-300 hover:border-baby-500 hover:bg-white/60 text-baby-900 flex flex-col items-center justify-center gap-2 p-6"><span class="w-12 h-12 rounded-full bg-baby-600 text-white flex items-center justify-center">${icon('plus', 'w-6 h-6')}</span><span class="font-display font-extrabold text-lg">${trips.length ? 'Where to next?' : 'Create your first trip'}</span><span class="text-sm text-slate-600">Takes about a minute</span></button></li></ul>
            <form id="organize-add" class="mt-5 soft-card rounded-3xl p-5 shadow-lg shadow-baby-900/5"><label for="organize-add-code" class="block text-sm font-bold text-slate-900">Missing an older trip?</label>
                <p class="text-sm text-slate-600">Enter its code once and it stays in your list.</p>
                <div class="flex gap-2 mt-2.5 max-w-md"><input type="text" id="organize-add-code" required maxlength="24" autocomplete="off" placeholder="Trip code" class="flex-1 min-w-0 px-4 py-2.5 rounded-2xl bg-white border-2 border-baby-200 focus:border-baby-500 outline-none text-base font-mono font-bold uppercase placeholder:font-sans placeholder:font-normal placeholder:normal-case placeholder:text-slate-500"><button type="submit" class="${SOFT}">Add trip</button></div></form>`;
    }

    /* ---------- Actions ---------- */
    async function copy(text, done) { try { await navigator.clipboard.writeText(text); app.toast(done, 'success'); } catch (e) { app.toast(text, 'info'); } }
    const base = () => `${location.origin}${location.pathname}`;
    const invite = (code, title) => `You're invited: ${title}\n\n1. Vote on dates: ${base()}?code=${encodeURIComponent(code)}\n2. See the plan: ${base()}?trip=${encodeURIComponent(code)}\n\nTrip code: ${code}`;
    // Every organizer action starts with the Google check, straight from the click so the pop-up isn't blocked
    const asOrganizer = async run => { if (await app.ensureOrganizer()) run(); };
    function create() {
        asOrganizer(() => { creating = true; $('org-name-input').value ||= app.organizerUser()?.displayName || ''; if (hub.page() === 'organize') { draw(); scrollTo(0, 0); $('org-title-input').focus(); } else hub.go('organize'); });
    }
    const titleOf = code => mine.live[code]?.title || list().find(t => t.code === code)?.title || code;
    $('organize-view').addEventListener('click', e => {
        const b = e.target.closest('[data-org]');
        if (!b) return;
        const act = b.dataset.org, code = b.dataset.code;
        if (act === 'signin') account.signIn();
        else if (act === 'confirm') asOrganizer(() => { load(); watchTrips(); });
        else if (act === 'new') create();
        else if (act === 'back') { creating = false; draw(); }
        else if (act === 'settings') asOrganizer(() => trip.settings(code));
        else if (act === 'poll') app.openPoll(code);
        else if (act === 'view') trip.open(code);
        else if (act === 'invite') copy(invite(code, titleOf(code)), 'Invite copied. Paste it in your group chat!');
        else if (act === 'copycode') copy(code, `Code ${code} copied!`);
        else if (act === 'recode') { typed = false; suggest(); }
    });
    $('organize-view').addEventListener('submit', async e => {
        if (e.target.id !== 'organize-add') return;
        e.preventDefault();
        const code = $('organize-add-code').value.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        const stop = app.watchTrip(code, t => {
            setTimeout(() => stop());
            if (!t || code === 'DEMO') { app.toast(t === undefined ? 'Couldn\'t check that code. Try again.' : `No trip of yours has the code ${code}.`, 'error'); return; }
            if (!app.canOrganize(t)) { app.toast('That trip belongs to another organizer.', 'error'); return; }
            note(code, { title: t.title }); watchTrips();
        });
    });

    /* ---------- Codes that make themselves ----------
       Built from the trip name plus three random characters, so they're easy to read but hard to guess. */
    let typed = false, tail = '';
    const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    function suggest(keepTail) {
        if (typed) return;
        if (!keepTail || !tail) tail = Array.from(crypto.getRandomValues(new Uint32Array(3)), n => LETTERS[n % LETTERS.length]).join('');
        const words = $('org-title-input').value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
        let name = '';
        for (const w of words) { if ((name + w).length > 8) break; name += w; }
        $('org-code-input').value = words.length ? `${name || words[0].slice(0, 8)}-${tail}` : '';
    }
    $('org-title-input').addEventListener('input', () => suggest(true));
    $('org-code-input').addEventListener('input', e => { typed = !!e.target.value; });

    /* ---------- "Your trip is ready" ---------- */
    const made = $('trip-made');
    window.addEventListener('organizer:created', e => {
        const { code, title } = e.detail;
        creating = false; typed = false; tail = '';
        ['org-title-input', 'org-code-input'].forEach(id => { $(id).value = ''; });
        note(code, { title });
        made.dataset.code = code; made.dataset.title = title;
        $('trip-made-code').textContent = code; $('trip-made-title').textContent = title;
        $('trip-made-text').textContent = invite(code, title);
        made.showModal(); icons();
    });
    made.addEventListener('click', e => {
        const act = e.target.closest('[data-made]')?.dataset.made, { code, title } = made.dataset;
        if (act === 'copy') copy(invite(code, title), 'Invite copied. Paste it in your group chat!');
        else if (act === 'setup') { made.close(); trip.settings(code); }
        else if (act === 'vote') made.close();
    });

    window.addEventListener('organizer:trip', e => note(e.detail.code, e.detail));
    window.addEventListener('hub:page', e => { if (e.detail === 'organize') enter(); else { stopWatching(); creating = false; } });
    ['account:changed', 'organizer:changed'].forEach(n => window.addEventListener(n, () => { if (window.app) { load(); if (hub.page() === 'organize') watchTrips(); } }));

    window.organize = {
        create,
        // What the account button offers (account.js draws it)
        menu() {
            const m = mode();
            if (m === 'invite') return { label: 'Organizer', items: [{ icon: 'tent-tree', text: 'Organize your own trip', sub: 'By invitation for now', run: () => hub.go('organize') }] };
            const trips = list();
            return { label: 'Organizer', on: true, items: [
                { icon: 'layout-grid', text: 'My trips', tag: trips.length ? String(trips.length) : '', run: () => asOrganizer(() => hub.go('organize')) },
                ...trips.slice(0, 3).map(t => ({ icon: 'settings', text: t.title, sub: `Settings · ${t.code}`, run: () => asOrganizer(() => trip.settings(t.code)) })),
                { icon: 'plus', text: 'Organize a new trip', run: create }
            ] };
        }
    };
    if (hub.page() === 'organize') enter();
})();
