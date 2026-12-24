/* Saves a Globezz map to the visitor's Google account and keeps it the same on all their devices.
   Runs in its own Firebase app, so signing in here never changes who someone is in a trip vote.
   Stored at: artifacts/{appId}/users/{their id}/globezz/places */
const SDK = 'https://www.gstatic.com/firebasejs/11.6.1';
const APP_ID = 'funnytravelvotezz-app';
const BASE_KEY = 'funnytravel_globezz_base_v1';   // last copy that matched the account
const store = window.globezzStore;
const empty = () => ({ v: 1, c: {}, p: {}, t: {} });
const copy = o => JSON.parse(JSON.stringify(o));
const print = m => JSON.stringify(['c', 'p', 't'].map(k => Object.keys(m[k]).sort()));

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
    const out = empty();
    for (const k of ['c', 'p', 't']) {
        Object.assign(out[k], cloud[k]);
        for (const id in local[k]) if (!(id in base[k])) out[k][id] = local[k][id];
        for (const id in base[k]) if (!(id in local[k])) delete out[k][id];
    }
    // A visited city always keeps its province and country
    for (const id in out.t) { const code = out.t[id][3]; if (code.length > 2) out.p[code] = 1; out.c[code.slice(0, 2)] = 1; }
    for (const id in out.p) out.c[id.slice(0, 2)] = 1;
    return out;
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
        await fb.signInWithPopup(auth, new fb.GoogleAuthProvider());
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
}

function set(s) { status = s; draw(); }
function draw() {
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
    });
    window.addEventListener('globezz:changed', () => { if (user) { clearTimeout(timer); timer = setTimeout(sync, 700); } });
    window.addEventListener('online', () => sync());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && timer) { clearTimeout(timer); timer = 0; sync(); } });
}
if (store) start();
