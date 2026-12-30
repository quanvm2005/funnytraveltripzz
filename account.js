/* Saves a Globezz map to the visitor's Google account and keeps it the same on all their devices.
   Runs in its own Firebase app, so signing in here never changes who someone is in a trip vote.
   Stored at: artifacts/{appId}/users/{their id}/globezz/places */
const SDK = 'https://www.gstatic.com/firebasejs/11.6.1';
const APP_ID = 'funnytravelvotezz-app';
const BASE_KEY = 'funnytravel_globezz_base_v1';   // last copy that matched the account
const store = window.globezzStore;
const empty = () => ({ v: 1, c: {}, p: {}, t: {}, w: {} });
const copy = o => JSON.parse(JSON.stringify(o));
const print = m => JSON.stringify(['c', 'p', 't', 'w'].map(k => Object.keys(m[k] || {}).sort()));

let fb = null, auth = null, db = null, user = null, busy = false, again = false, stopWatching = null, timer = 0;
let status = 'loading';      // loading | unavailable | out | saving | saved | offline | refused
let notice = '', stuck = false;      // stuck: a sign-out was tried but the last changes couldn't be saved

function readBase(uid) {
    try { const b = JSON.parse(localStorage.getItem(BASE_KEY)); if (b && b.uid === uid) return b.map; } catch (e) { /* start fresh */ }
    return empty();
}
function writeBase(uid, map) { try { localStorage.setItem(BASE_KEY, JSON.stringify({ uid, map })); } catch (e) { /* storage blocked */ } }

// Start from the account copy, then apply what was added or removed on this device since the last sync.
export function merge(base, local, cloud) {
    const out = empty(), older = !cloud.w;
    [base, local, cloud] = [base, local, cloud].map(m => store.tidy(copy(m)));
    if (older) for (const cc in base.w) if (cloud.c[cc]) cloud.w[cc] = 1;      // saved by an older version of the site, which didn't know w
    for (const k of ['c', 'p', 't', 'w']) {
        Object.assign(out[k], cloud[k]);
        for (const id in local[k]) if (!(id in base[k])) out[k][id] = local[k][id];
        for (const id in base[k]) if (!(id in local[k])) delete out[k][id];
    }
    // A visited city always keeps its province and country
    for (const id in out.t) { const code = out.t[id][3]; if (code.length > 2) out.p[code] = 1; out.c[code.slice(0, 2)] = 1; }
    for (const id in out.p) out.c[id.slice(0, 2)] = 1;
    return store.tidy(out);
}

const placesRef = uid => fb.doc(db, 'artifacts', APP_ID, 'users', uid, 'globezz', 'places');
function parse(snap) {
    if (!snap.exists()) return empty();
    try { const m = JSON.parse(snap.data().data); return m.c && m.p && m.t ? m : empty(); } catch (e) { return empty(); }
}

async function sync() {
    if (!user) return true;
    if (busy) { again = true; return false; }
    busy = true; set('saving');
    const uid = user.uid;
    let ok = false;
    try {
        do {
            again = false;
            const local = copy(store.get()), base = readBase(uid);
            const merged = await fb.runTransaction(db, async tx => {
                const cloud = parse(await tx.get(placesRef(uid)));
                const m = merge(base, local, cloud);
                if (print(m) !== print(cloud)) tx.set(placesRef(uid), { v: 1, data: JSON.stringify(m), updatedAt: fb.serverTimestamp() });
                return m;
            });
            if (!user || user.uid !== uid) return false;
            const now = merge(local, store.get(), merged);   // keep anything tapped while saving
            writeBase(uid, merged);
            if (print(now) !== print(store.get())) store.set(now);
            if (print(now) !== print(merged)) again = true;
        } while (again);
        ok = true; if (stuck) { stuck = false; notice = ''; }
        set('saved');
    } catch (e) {
        console.warn('Globezz sync:', e);
        set(e.code === 'permission-denied' ? 'refused' : 'offline');
    } finally { busy = false; }
    return ok;
}

function watch() {
    stopWatching?.();
    const uid = user.uid;
    stopWatching = fb.onSnapshot(placesRef(uid), snap => {
        if (user?.uid === uid && !snap.metadata?.hasPendingWrites && print(parse(snap)) !== print(readBase(uid))) sync();
    }, e => { if (e.code === 'permission-denied') set('refused'); });
}

// Google blocks sign-in inside other apps' built-in browsers
const insideApp = /Instagram|FBAN|FBAV|FB_IAB|Zalo|TikTok|musical_ly|BytedanceWebview|Line\//i.test(navigator.userAgent);

async function signIn() {
    if (insideApp) { notice = 'Google sign-in doesn\'t work inside this app. Open the menu and choose "Open in browser", then sign in there.'; draw(); return; }
    notice = '';
    try {
        const result = await fb.signInWithPopup(auth, new fb.GoogleAuthProvider());
        if (window.app?.mayOrganize(result.user)) await app.adoptOrganizer(fb.GoogleAuthProvider.credentialFromResult(result)).catch(e => console.warn('Organizer mode:', e));
    } catch (e) {
        if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled'].includes(e.code)) return;
        console.warn('Google sign-in:', e);
        notice = {
            'auth/operation-not-allowed': 'Google sign-in isn\'t switched on for this site yet.',
            'auth/configuration-not-found': 'Google sign-in isn\'t switched on for this site yet.',
            'auth/unauthorized-domain': 'This web address isn\'t approved for sign-in yet.',
            'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.',
            'auth/network-request-failed': 'No connection. Try again when you\'re online.'
        }[e.code] || 'Sign-in didn\'t work. Please try again.';
        draw();
    }
}
async function signOut() {
    const saved = await sync();
    if (!saved && !stuck) { stuck = true; notice = 'Your latest places aren\'t in your account yet. Try again when you\'re online, or sign out anyway and keep them on this device.'; draw(); return; }
    stopWatching?.(); stopWatching = null; user = null;
    await fb.signOut(auth);
    try { localStorage.removeItem(BASE_KEY); } catch (e) { /* storage blocked */ }
    // Once the map is safe in the account, clear this device so the next person starts with their own
    if (saved) store.set(empty());
    notice = ''; stuck = false;
    set('out');
    announce();
}

// Private per-person storage for other features (trip.js keeps packing lists here)
window.account = {
    user: () => user,
    ready: () => status !== 'loading' && status !== 'unavailable',
    adopt: credential => { if (!user && credential && fb) fb.signInWithCredential(auth, credential).catch(e => console.warn('Account:', e)); },
    signIn: async () => { await signIn(); if (notice && !user) window.app.toast(notice, 'error'); },
    save: (path, data) => fb.setDoc(fb.doc(db, `artifacts/${APP_ID}/users/${user.uid}/${path}`), { v: 1, data: JSON.stringify(data), updatedAt: fb.serverTimestamp() }),
    watch: (path, onData) => fb.onSnapshot(fb.doc(db, `artifacts/${APP_ID}/users/${user.uid}/${path}`), snap => {
        let data = null;
        try { data = snap.exists() ? JSON.parse(snap.data().data) : null; } catch (e) { /* unreadable copy: treat as empty */ }
        onData(data);
    }, e => console.warn('Account storage:', e))
};
const announce = () => window.dispatchEvent(new Event('account:changed'));

/* ---------- Account button (top right) ---------- */
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const organizer = () => window.app?.organizerUser?.() || null;
let menu = null;

function avatar(who, size) {
    const letter = (who.displayName || who.email || '?').trim()[0].toUpperCase();
    const a = make('span', `${size} shrink-0 rounded-full bg-baby-600 text-white font-display font-extrabold flex items-center justify-center overflow-hidden`, letter);
    if (who.photoURL) {
        const img = new Image();
        img.alt = ''; img.referrerPolicy = 'no-referrer'; img.className = 'w-full h-full object-cover';
        img.onload = () => a.replaceChildren(img);      // the letter stays if the photo can't load
        img.src = who.photoURL;
    }
    return a;
}
function drawButton() {
    // Without sign-in (no connection to Firebase) the button still leads to the organizer area on this device
    const who = user || organizer(), way = who ? 'in' : status === 'unavailable' ? 'device' : status === 'loading' ? '' : 'out';
    const boss = !!organizer() || !!(user && window.app?.mayOrganize?.(user));
    const key = who ? `${who.uid}|${who.displayName}|${who.photoURL}|${boss}` : way;
    document.querySelectorAll('.account-slot').forEach(slot => {
        slot.classList.toggle('hidden', !way);
        if (slot.dataset.key === key) return;
        slot.dataset.key = key;
        slot.replaceChildren();
        if (!way) return;
        const b = make('button', `min-h-[44px] flex items-center gap-2 rounded-full border-2 shadow-sm focus-visible:outline focus-visible:outline-4 focus-visible:outline-baby-400 ${who ? 'p-1 sm:pr-3 bg-white hover:bg-baby-50 border-baby-300' : 'sign-in px-4 bg-baby-600 hover:bg-baby-700 border-baby-600 text-white text-sm font-bold whitespace-nowrap'}`);
        b.type = 'button';
        slot.append(b);
        if (!who) { b.textContent = way === 'device' ? 'Organize' : 'Sign in'; b.onclick = () => way === 'device' ? hub.go('organize') : signIn().then(() => { if (notice && !user) app.toast(notice, 'error'); }); return; }
        b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false');
        b.setAttribute('aria-label', `Signed in as ${who.displayName || who.email}. Open menu`);
        const words = make('span', 'hidden sm:block max-w-[130px] text-left leading-tight');
        words.append(make('span', 'block truncate text-sm font-bold text-baby-900', (who.displayName || who.email).split('@')[0]));
        if (boss) words.append(make('span', 'block text-xs font-bold text-amber-700', 'Organizer'));
        b.append(avatar(who, `w-8 h-8 text-sm ${boss ? 'ring-2 ring-amber-400' : ''}`), words);
        b.onclick = e => { e.stopPropagation(); menu ? closeMenu() : openMenu(b); };
    });
    document.body.classList.toggle('has-account', !!who);
    if (!who) closeMenu(); else if (menu) fillMenu();
}
function menuItem({ icon, text, sub, tag, run }) {
    const b = make('button', 'w-full min-h-[44px] flex items-center gap-3 px-2 py-1.5 rounded-xl text-left hover:bg-baby-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-baby-500'), i = make('i', 'w-5 h-5 shrink-0 text-baby-600'), t = make('span', 'flex-1 min-w-0');
    b.type = 'button'; i.dataset.lucide = icon;
    t.append(make('span', 'block truncate text-sm font-bold text-slate-900', text));
    if (sub) t.append(make('span', 'block truncate text-xs text-slate-600', sub));
    b.append(i, t);
    if (tag) b.append(make('span', 'shrink-0 px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-xs font-bold', tag));
    b.onclick = () => { closeMenu(); run(); };
    return b;
}
function fillMenu() {
    const who = user || organizer(), top = make('div', 'flex items-center gap-3'), text = make('div', 'min-w-0');
    text.append(make('p', 'text-sm font-extrabold text-slate-900 truncate', who.displayName || 'Signed in'), make('p', 'text-xs text-slate-600 truncate', who.email || ''));
    top.append(avatar(who, 'w-11 h-11 text-lg'), text);
    const block = 'mt-3 pt-3 border-t border-baby-100';
    const org = window.organize?.menu(), work = make('div', block);
    if (org) work.append(make('p', 'px-2 mb-1 text-xs font-extrabold text-slate-600', org.label), ...org.items.map(menuItem));
    const more = make('div', block), places = Object.keys(store.get().c).length;
    more.append(menuItem({ icon: 'globe', text: 'My globe', sub: { saving: 'Saving…', saved: 'Saved to your account', offline: 'Will sync when you\'re online', refused: 'Can\'t save to your account yet' }[status] || '', tag: places ? `${places} ${places === 1 ? 'country' : 'countries'}` : '', run: () => hub.go('globezz') }));
    if (notice) more.append(make('p', 'px-2 mt-1 text-xs font-semibold text-rose-700', notice));
    const out = make('button', 'mt-2 w-full min-h-[44px] rounded-2xl bg-baby-50 hover:bg-baby-100 border border-baby-200 text-sm font-bold text-baby-900', stuck ? 'Sign out anyway' : 'Sign out');
    out.type = 'button';
    out.onclick = async () => {
        if (user) { await signOut(); if (user) return; }    // stays open if the last places couldn't be saved
        if (organizer()) await window.app.signOutOrganizer();
        closeMenu();
    };
    more.append(out);
    menu.replaceChildren(top, work, more);
    window.lucide?.createIcons();
}
function openMenu(button) {
    const r = button.getBoundingClientRect();
    menu = make('div', 'fixed z-50 w-80 max-w-[calc(100vw-24px)] max-h-[80vh] overflow-y-auto p-4 rounded-3xl bg-white border border-baby-200 shadow-2xl');
    menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', 'Your account');
    menu.style.top = `${r.bottom + 8}px`; menu.style.right = `${Math.max(12, document.documentElement.clientWidth - r.right)}px`;
    menu.opener = button; button.setAttribute('aria-expanded', 'true');
    menu.onclick = e => e.stopPropagation();
    document.body.append(menu);     // in the page first, so its icons can be drawn
    fillMenu();
}
function closeMenu() {
    menu?.opener.setAttribute('aria-expanded', 'false');
    menu?.remove(); menu = null;
}
document.addEventListener('click', closeMenu);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu) { const b = menu.opener; closeMenu(); b.focus(); } });
window.addEventListener('hub:page', closeMenu);
window.addEventListener('resize', closeMenu);
window.addEventListener('organizer:changed', drawButton);

function set(s) { status = s; draw(); }
function draw() {
    drawButton();
    const box = document.getElementById('gz-account');
    if (!box) return;
    const line = (text, tone = 'text-slate-600') => { const p = document.createElement('p'); p.className = `text-xs font-semibold ${tone}`; p.textContent = text; return p; };
    const button = (text, act, strong) => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = act;
        b.className = strong ? 'mt-2 w-full min-h-[44px] rounded-2xl bg-baby-900 hover:bg-baby-800 text-white text-sm font-bold' : 'shrink-0 min-h-[44px] px-3 rounded-xl text-xs font-bold text-baby-800 hover:bg-baby-100';
        return b;
    };
    box.replaceChildren();
    if (user) {
        const row = document.createElement('div'), who = document.createElement('div');
        row.className = 'flex items-center justify-between gap-2'; who.className = 'min-w-0';
        const name = line(user.email || user.displayName || 'Signed in', 'text-slate-900 truncate');
        who.append(name, {
            saving: line('Saving…'), saved: line('Saved to your account', 'text-emerald-700'),
            offline: line('Saved on this device. It will sync when you\'re online.', 'text-amber-800'),
            refused: line('Your account can\'t save yet. Places are still saved on this device.', 'text-rose-700')
        }[status] || line(''));
        row.append(who, button(stuck ? 'Sign out anyway' : 'Sign out', signOut));
        box.append(row);
    } else if (status === 'out') {
        box.append(line('Saved on this device only. Sign in to keep your globe safe and see it on any device.'), button('Continue with Google', signIn, true));
    } else {
        box.append(line(status === 'loading' ? 'Saved on this device.' : 'Saved on this device only. Sign-in isn\'t available here right now.'));
    }
    if (notice) { const n = line(notice, 'text-rose-700 mt-2'); n.setAttribute('role', 'alert'); box.append(n); }
}

async function start() {
    draw();
    try {
        const [a, b, c] = await Promise.all(['app', 'auth', 'firestore'].map(m => import(`${SDK}/firebase-${m}.js`)));
        fb = { ...a, ...b, ...c };
        const app = fb.initializeApp(window.FIREBASE_CONFIG, 'globezz-account');
        auth = fb.getAuth(app); db = fb.getFirestore(app);
    } catch (e) {
        console.warn('Accounts unavailable:', e);
        set('unavailable');
        return;
    }
    fb.onAuthStateChanged(auth, u => {
        user = u;
        if (u) { sync(); watch(); } else { stopWatching?.(); stopWatching = null; set('out'); }
        announce();
    });
    window.addEventListener('globezz:changed', () => { if (user) { clearTimeout(timer); timer = setTimeout(sync, 700); } });
    window.addEventListener('online', () => sync());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && timer) { clearTimeout(timer); timer = 0; sync(); } });
}
if (store) start();
