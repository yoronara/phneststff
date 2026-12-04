import { extension_settings, getContext } from '../../../extensions.js';
import {
    saveSettingsDebounced,
    getRequestHeaders,
    setExtensionPrompt,
    extension_prompt_types,
    extension_prompt_roles,
    eventSource,
    event_types,
} from '../../../../script.js';
import { DEFAULT_PEOPLE } from './defaults.js';

const KEY = 'phone_ui';
const TAG = '[PhoneUI] ';
const FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
const UPLOAD_FOLDER = 'PhoneUI';
const VERSION = 2;

/* ======================================================================
   Settings & data model
   person = {
     name, aliases[], pfp,
     ig: { enabled, user, display, bio, posts, followers, following, highlights[], button, note },
     x:  { enabled, user, display, followers },
     photos: [{ id, src, desc, use }]   // use: 'profile' (already posted before the story) | 'post' | 'story' | 'any'
   }
   ====================================================================== */

const DEFAULT_SETTINGS = {
    version: VERSION,
    injectInstructions: true,
    instructionsDepth: 4,
    injectReminder: true,
    reminderDepth: 1,
    descPerMinute: 2,
    descMax: 10,
    icons: {},
    people: [],
};

function S() { return extension_settings[KEY]; }

function newId() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function migratePerson(p) { return ensureDating(migrateOld(p)); }

function ensureDating(p) {
    if (!p.dating) {
        const old = (p.photos || []).filter(ph => ph.use === 'dating');
        p.dating = emptyDating(old.length > 0);
    }
    p.dating.photos = p.dating.photos || [];
    return p;
}

function migrateOld(p) {
    if (p.ig || p.photos) return p;
    const ins = p.insta;
    const out = {
        name: p.name, aliases: p.aliases || [], pfp: p.pfp || '',
        ig: ins ? {
            enabled: true, user: ins.user || '', display: ins.display || p.name, bio: ins.bio || '',
            posts: ins.posts || '0', followers: ins.followers || '0', following: ins.following || '0',
            highlights: ins.highlights || [], button: ins.button || 'follow', note: ins.note || '',
        } : emptyIg(p.name, false),
        x: emptyX(p.name, false),
        photos: (ins?.photos || []).map(ph => ({ id: newId(), src: ph.src, desc: ph.desc || '', use: 'profile' })),
    };
    if (p.x) out.x = { ...out.x, ...p.x, enabled: true };
    return out;
}

function emptyIg(name, enabled = true) {
    return { enabled, user: slug(name), display: name, bio: '', posts: '0', followers: '0', following: '0', highlights: [], button: 'follow', note: '' };
}
function emptyDating(enabled = true) {
    return { enabled, age: '', dist: '', job: '', bio: '', photos: [] };
}
function emptyX(name, enabled = true) {
    return { enabled, user: '', display: name, followers: '100' };
}

/* ---------- helpers ---------- */

function esc(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/\$/g, '＄');
}
function slug(name) {
    return String(name ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
}
function hash(str) {
    let h = 2166136261;
    for (const c of String(str)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
}
function seeded(seed) {
    let s = hash(seed) || 1;
    return () => { s = Math.imul(s ^ (s >>> 15), 2246822507) >>> 0; s = Math.imul(s ^ (s >>> 13), 3266489909) >>> 0; return ((s ^= s >>> 16) >>> 0) / 4294967296; };
}
function parseCount(v) {
    let t = String(v ?? '').trim();
    if (/^\d{1,3}(?:[.,]\d{3})+(?!\d)/.test(t)) t = t.replace(/[.,](?=\d{3}(?!\d))/g, '');
    else t = t.replace(',', '.');
    const m = t.match(/^([\d.]+)\s*([kKmM]?)/);
    if (!m) return 0;
    return Math.round(parseFloat(m[1]) * (m[2].toLowerCase() === 'k' ? 1000 : m[2].toLowerCase() === 'm' ? 1e6 : 1));
}
function fmt(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.0', '') + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace('.0', '') + 'K';
    return n.toLocaleString('en-US');
}

// people switched off in the panel are ignored everywhere (instructions, pictures, names in tags)
function activePeople() {
    return S().people.filter(p => p.name && !p.off);
}

function findPerson(name) {
    name = String(name ?? '');
    if (!name.trim().startsWith('@')) name = name.replace(/\s*@.*$/, '');
    const s = slug(name);
    if (!s) return null;
    const ppl = activePeople();
    if (s === 'user' && /\{\{user\}\}/i.test(name)) { const n1 = slug(getContext().name1 || ''); const me = ppl.find(p => slug(p.name) === n1); if (me) return me; }
    return ppl.find(p => slug(p.name) === s || (p.aliases || []).some(a => !String(a).includes('{{') && slug(a) === s))
        || ppl.find(p => p.ig?.enabled && slug(p.ig.user) === s)
        || ppl.find(p => p.x?.enabled && slug(p.x.user) === s)
        || null;
}

function pfpHtml(person, name, size) {
    const base = `display:inline-block;width:${size}px;height:${size}px;border-radius:50%;flex-shrink:0;vertical-align:middle;`;
    if (person?.pfp) return `<img src="${esc(person.pfp)}" alt="" style="${base}object-fit:cover;background:#2f3336;">`;
    return `<span style="${base}line-height:${size}px;text-align:center;background:#2f3336;color:#e7e9ea;font-weight:700;font-size:${Math.round(size / 2.6)}px;">${esc((name || '?')[0].toUpperCase())}</span>`;
}

const SVG = (d, size = 18, fill = false) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="vertical-align:middle;flex-shrink:0;" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const ICON = {
    reply: 'M4 12a8 7 0 1 1 3.5 5.8L4 20l1.2-3.6A6.8 6.8 0 0 1 4 12z',
    repost: 'M7 7h10l-3-3M17 17H7l3 3M17 7v6M7 17v-6',
    like: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
    views: 'M5 20V12M10 20V6M15 20v-9M20 20V4',
    save: 'M6 4h12v16l-6-4-6 4z',
    share: 'M12 4v11M7 9l5-5 5 5M5 14v5h14v-5',
    send: 'M21 3 3 10l7 3 3 7 8-17zM10 13l11-10',
    comment: 'M4 12a8 7 0 1 1 3.5 5.8L4 20l1.2-3.6A6.8 6.8 0 0 1 4 12z',
    play: 'M8 5v14l11-7z', pause: 'M7 5h3v14H7zM14 5h3v14h-3z',
    prev: 'M6 5v14M19 5 9 12l10 7z', next: 'M18 5v14M5 5l10 7-10 7z',
    lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
    flash: 'M9 3h6l-1 6h3l-7 12 1-8H8z', camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    signal: 'M4 18v-2M9 18v-5M14 18v-8M19 18V7', battery: 'M3 8h16v8H3zM21 11v2M5 10h9v4H5z',
    note: 'M9 18V6l10-2v12M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM19 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z',
    chat: 'M4 12a8 7 0 1 1 3.5 5.8L4 20l1.2-3.6A6.8 6.8 0 0 1 4 12z',
    mail: 'M3 6h18v12H3zM3 6l9 7 9-7', phone: 'M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z',
    calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', game: 'M6 9h12a3 3 0 0 1 3 3v3a2 2 0 0 1-3.5 1.3L15 14H9l-2.5 2.3A2 2 0 0 1 3 15v-3a3 3 0 0 1 3-3zM8 11v3M6.5 12.5h3',
    camapp: 'M4 4h16v16H4zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM17 7h.01', x: 'M5 4l14 16M19 4 5 20', flame: 'M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4 2-7 2 1 3 3 3 3 0-3 1-5 1-7z',
};

/* ======================================================================
   Stats: "12 likes, 3 reposts" -> {likes:12, reposts:3}; missing -> plausible numbers
   ====================================================================== */

const STAT_WORDS = {
    likes: /^(likes?|curtidas?|hearts?)$/i,
    reposts: /^(reposts?|retweets?|rts?|republica\w*)$/i,
    replies: /^(replies|reply|comments?|coment\w*|respostas?)$/i,
    saves: /^(saves?|saved|bookmarks?|salvos?|salvamentos?)$/i,
    views: /^(views?|visualiza\w*|impressions?)$/i,
};
function parseStats(text) {
    const out = {};
    for (const m of String(text ?? '').matchAll(/([\d][\d.,]*\s*[kKmM]?)\s*([a-zA-ZÀ-ú]+)/g)) {
        for (const [k, re] of Object.entries(STAT_WORDS)) if (re.test(m[2])) out[k] = parseCount(m[1]);
    }
    return out;
}
function fillStats(given, followers, seed, kind) {
    const r = seeded(seed);
    const f = Math.max(20, parseCount(followers));
    const likes = given.likes ?? Math.round(f * (kind === 'x' ? 0.004 : 0.06) * (0.3 + r() * 1.4));
    return {
        likes,
        reposts: given.reposts ?? Math.round(likes * (0.03 + r() * 0.12)),
        replies: given.replies ?? Math.round(likes * (0.02 + r() * 0.1)),
        saves: given.saves ?? Math.round(likes * (0.01 + r() * 0.08)),
        views: given.views ?? Math.round(Math.max(likes * 12, f * (0.1 + r() * 0.5))),
    };
}

/* ======================================================================
   Chat scanning: which photos were posted in this chat (current swipes only)
   ====================================================================== */

const POST_RE = /\[\[post:([^|\]#]+)(?:#([\w-]+))?\|([^\]]*)\]\]/gi;
const STORY_RE = /\[\[story:([^|\]#]+)(?:#([\w-]+))?(?:\|([^\]]*))?\]\]/gi;
const XPOST_RE = /\[\[x:([^|\]#]+)#([\w-]+)\|[^|\]]*\|([^|\]]*)/gi;

function photoUse(ph) { return ph.use || (ph.posted ? 'profile' : 'any'); }

function chatPosts() {
    const chat = getContext().chat || [];
    const posts = []; const stories = []; const xs = [];
    chat.forEach((m, i) => {
        if (!m?.mes) return;
        for (const x of m.mes.matchAll(POST_RE)) if (x[2]) posts.push({ mes: i, name: x[1], id: x[2], rest: x[3] });
        for (const x of m.mes.matchAll(STORY_RE)) if (x[2]) stories.push({ mes: i, name: x[1], id: x[2], rest: x[3] || '' });
        for (const x of m.mes.matchAll(XPOST_RE)) xs.push({ mes: i, name: x[1], id: x[2], rest: x[3] || '' });
    });
    return { posts, stories, xs };
}

/* true when a caption/story text is just the photo description copied over */
function isPhotoDesc(text, photo) {
    const a = normCaption(text); const b = normCaption(photo?.desc);
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.length >= 20 && (b.includes(a) || a.includes(b))) return true;
    const wa = new Set(a.split(/[^a-z0-9à-ú]+/).filter(w => w.length > 2));
    const wb = new Set(b.split(/[^a-z0-9à-ú]+/).filter(w => w.length > 2));
    if (wa.size < 4) return false;
    let common = 0; wa.forEach(w => { if (wb.has(w)) common++; });
    return common / wa.size >= 0.7;
}

// "photo: description" field the bot adds when no gallery photo fits
function splitPhoto(str) {
    const parts = String(str ?? '').split('|');
    let desc = '';
    const rest = parts.filter(p => {
        const m = p.match(/^\s*(?:photo|foto|pic|picture|image|imagem|📷)\s*:\s*(.+?)\s*$/i);
        if (m && !desc) { desc = m[1]; return false; }
        return true;
    });
    return { rest: rest.join('|'), parts: rest, desc };
}
function photoWords(t) { return new Set(String(t || '').toLowerCase().split(/[^a-z0-9à-ú]+/).filter(w => w.length > 2 && !['the', 'and', 'with', 'her', 'his', 'com', 'uma', 'por'].includes(w))); }
// a gallery photo close enough to what the bot described
function matchPhoto(person, desc, kind) {
    const want = photoWords(desc);
    if (!person || want.size < 2) return null;
    let best = null; let bestScore = 0;
    for (const ph of availablePhotos(person, kind)) {
        const have = photoWords(ph.desc);
        let common = 0; want.forEach(w => { if (have.has(w)) common++; });
        const score = common / want.size;
        if (score > bestScore) { bestScore = score; best = ph; }
    }
    return bestScore >= 0.45 ? best : null;
}
function photoLine(desc) {
    return desc ? `<div style="color:#8e8e93;font-size:12px;line-height:16px;display:flex;gap:5px;align-items:flex-start;margin-top:5px;">${SVG(ICON.camapp, 13)}<span>${esc(desc)}</span></div>` : '';
}

function normCaption(c) { return String(c ?? '').split('|')[0].trim().toLowerCase().replace(/\s+/g, ' '); }
function existingPostId(nameRaw, rest) {
    const person = findPerson(nameRaw);
    const cap = normCaption(rest);
    if (!person || !cap) return null;
    const hit = chatPosts().posts.find(p => findPerson(p.name) === person && normCaption(p.rest) === cap);
    return hit?.id || null;
}

function availablePhotos(person, kind) {
    const { posts, stories, xs } = chatPosts();
    const used = new Set([...posts, ...stories, ...xs].map(p => p.id));
    const allowed = kind === 'story' ? ['story', 'any'] : ['post', 'any'];
    return person.photos.filter(p => p.src && !used.has(p.id) && allowed.includes(photoUse(p)));
}

/* pending picks: chosen before each generation and told to the model */
const pending = { post: {}, story: {} };

function pickPending() {
    pending.post = {}; pending.story = {};
    for (const p of activePeople()) {
        const k = slug(p.name);
        const fp = availablePhotos(p, 'post');
        if (fp.length) pending.post[k] = fp[Math.floor(Math.random() * fp.length)].id;
        const fs = availablePhotos(p, 'story').filter(f => f.id !== pending.post[k]);
        if (fs.length) pending.story[k] = fs[Math.floor(Math.random() * fs.length)].id;
    }
}

/* give every new [[post:...]] / [[story:...]] in a message a fixed photo id */
function assignIds(text) {
    const taken = new Set();
    const takenNow = { post: taken, story: taken };
    const pick = (kind, nameRaw) => {
        const person = findPerson(nameRaw);
        if (!person) return null;
        let id = pending[kind][slug(person.name)];
        const free = availablePhotos(person, kind).filter(p => !takenNow[kind].has(p.id));
        if (!id || takenNow[kind].has(id) || !free.some(f => f.id === id)) id = free.length ? free[Math.floor(Math.random() * free.length)].id : null;
        if (id) takenNow[kind].add(id);
        return id;
    };
    let changed = false;
    text = text.replace(POST_RE, (all, name, id, rest) => {
        if (id) return all;
        const desc = splitPhoto(rest).desc;
        const m = desc ? matchPhoto(findPerson(name), desc, 'post') : null;
        if (desc && !m) return all;
        if (m) takenNow.post.add(m.id);
        const nid = existingPostId(name, rest) || m?.id || pick('post', name);
        if (!nid) return all;
        changed = true;
        return `[[post:${name}#${nid}|${rest}]]`;
    });
    text = text.replace(STORY_RE, (all, name, id, rest) => {
        if (id) return all;
        const desc = splitPhoto(rest).desc;
        const m = desc ? matchPhoto(findPerson(name), desc, 'story') : null;
        if (desc && !m) return all;
        if (m) takenNow.story.add(m.id);
        const nid = m?.id || pick('story', name);
        if (!nid) return all;
        changed = true;
        return `[[story:${name}#${nid}${rest !== undefined ? '|' + rest : ''}]]`;
    });
    return { text, changed };
}

function xHandleUnset(p) {
    const u = String(p.x?.user || '').trim();
    return !u || u === slug(p.name) + '_';
}
// saves the X handle the bot picked ([[x:Name@handle|...]]) and removes it from the tag
function learnXHandle(text) {
    let learned = false;
    const out = text.replace(/(\[\[\s*x\s*:\s*)([^|\]@#]+?)\s*@\s*([A-Za-z0-9_.]{2,30})(#[^|\]]*)?(?=\s*[|\]])/gi, (all, pre, name, handle, id) => {
        const p = findPerson(name.trim());
        if (p && p.x && xHandleUnset(p)) { p.x.user = handle.replace(/^@/, ''); learned = true; }
        return pre + name.trim() + (id || '');
    });
    if (learned) {
        saveSettingsDebounced(); syncCss(); syncPrompt();
        if ($('#phone_ui_people').length) renderPeople();
    }
    return out;
}

// contacts saved in each person's phone: person.contacts = [{ who, as }]
function savedName(owner, who) {
    if (!owner || !who) return '';
    const p = findPerson(who); const key = slug(p?.name || who);
    const c = (owner.contacts || []).find(x => slug(findPerson(x.who)?.name || x.who) === key);
    return c?.as?.trim() || '';
}
function defaultOwner() {
    const n = getContext().name1;
    return n ? findPerson(n) : null;
}
function rememberContact(owner, who, as) {
    if (!owner || !who || !as || savedName(owner, who)) return false;
    const p = findPerson(who);
    if (p === owner) return false;
    owner.contacts = owner.contacts || [];
    owner.contacts.push({ who: p?.name || who, as });
    return true;
}
const TIME_RE = /^(?:today|yesterday|tonight|this morning|this afternoon|this evening|now|just now|hoje|ontem|agora|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|segunda|terça|terca|quarta|quinta|sexta|sábado|sabado|domingo)\b|^(?:jan|feb|fev|mar|apr|abr|may|mai|jun|jul|aug|ago|sep|set|sept|oct|out|nov|dec|dez)[a-z]*\.?\s*\d|^\d{1,2}(?:st|nd|rd|th)?\s+(?:de\s+)?(?:jan|feb|fev|mar|apr|abr|may|mai|jun|jul|aug|ago|sep|set|oct|out|nov|dec|dez)|\d{1,2}[:h]\d{2}|\b\d{1,2}\s*(?:am|pm)\b|\bago\b|^\d{1,2}[\/.-]\d{1,2}/i;
function looksLikeTime(v) { return TIME_RE.test(String(v || '').trim()); }

// whose phone it is when the tag doesn't say: in the bot's messages, the bot's character
// (if they are in the chat); otherwise {{user}}'s character
function smsDefaultOwner(msg, names) {
    const ctx = getContext();
    if (msg && !msg.is_user) {
        const nm = String(msg.name || ctx.name2 || '').trim();
        const bot = findPerson(nm) || findPerson(nm.split(/\s+/)[0]);
        if (bot && (!names?.length || names.some(n => findPerson(n) === bot))) return bot;
    }
    return defaultOwner();
}

// reads an SMS header in any field order: contact | saved as | time | owner
function parseSmsHeader(inner, fallbackOwner) {
    let paren = '';
    const parts = String(inner || '').replace(/^\s*to\s+/i, '').split('|').map(x => x.trim()).filter(Boolean).map((p, i) => {
        const m = p.match(/^(.+?)\s*\(([^()]+)\)$/);
        if (m && !looksLikeTime(p) && (i === 0 || findPerson(m[1]))) { if (!paren) paren = m[2].trim(); return m[1].trim(); }
        return p;
    });
    if (parts.length > 4) return null;
    const ti = parts.findIndex(looksLikeTime);
    const time = ti >= 0 ? parts[ti] : '';
    const rest = parts.filter((_, i) => i !== ti);
    if (!rest.length) return { contact: '', saved: paren, time, ownerName: '', owner: fallbackOwner || null };
    let ci = rest.findIndex(v => findPerson(v));
    if (ci < 0) ci = 0;
    const contact = rest[ci];
    const others = rest.filter((_, i) => i !== ci);
    let saved = ''; let ownerName = '';
    if (others.length >= 2) { saved = others[0]; ownerName = others[1]; }
    else if (others.length === 1) {
        const cp = findPerson(contact); const op = findPerson(others[0]);
        if (op && op !== cp) ownerName = others[0]; else saved = others[0];
    }
    const owner = (ownerName && findPerson(ownerName)) || fallbackOwner || defaultOwner();
    if (paren) saved = paren;
    if (saved && looksLikeTime(saved)) saved = '';
    return { contact, saved, time, ownerName, owner };
}

// person by name, also accepting "Sarah J." / "Simon G Riley" (first word)
function personOf(n) {
    n = String(n || '').trim();
    return n ? (findPerson(n) || findPerson(n.split(/[\s.]+/)[0]) || null) : null;
}

// texts {{user}} already sent in their own messages: when the bot repeats them, they keep their sender
const smsKey = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function userSentTexts() {
    const map = new Map();
    const re = /^\[\[sms(?:[:| ]([^\]\n]*))?\]\]\n((?:(?!\[\[\/sms\]\])[^\n]*\n)*?)\[\[\/sms\]\]$/gmi;
    for (const m of getContext().chat || []) {
        if (!m?.is_user || !m.mes || !/\[\[sms[:| \]]/i.test(m.mes)) continue;
        for (const b of String(m.mes).matchAll(re)) {
            for (const it of parseSmsItems(b[1], b[2], m, true).items) {
                const k = smsKey(it.text);
                if (k.length >= 2) map.set(k, it.name);
            }
        }
    }
    return map;
}

// reads every line of an SMS block and works out who sent it
function parseSmsItems(headerInner, body, msg, noLookup) {
    const lines = String(body || '').split('\n').map(l => l.trim()).filter(l => l && !/^delivered$/i.test(l));
    const h = parseSmsHeader(headerInner, null) || { contact: String(headerInner || '').split('|')[0].trim(), saved: '', time: '', ownerName: '' };
    const ctx = getContext();
    const canon = n => personOf(n)?.name || String(n || '').trim();
    const same = (x, y) => { if (!x || !y) return false; const px = personOf(x); const py = personOf(y); return px && py ? px === py : slug(x) === slug(y); };
    const sides = [canon(ctx.name1), canon(ctx.name2)];
    // ">>" is the author of this chat message: you in your messages, the bot's character in the bot's
    const author = msg?.is_user === false ? canon(msg.name || ctx.name2) : sides[0];
    const counterpart = n => [h.contact, h.ownerName, ...sides].find(x => x && !same(x, n)) || '';
    const items = [];
    for (const line of lines) {
        const bm = line.match(/\[\[⛔?\s*(un)?block\s*:\s*([^|\]]+?)\s*(?:\|\s*([^\]]+?)\s*)?\]\]/i);
        if (bm) { items.push({ sys: true, ...blockParts(bm, msg) }); continue; }
        let m = line.match(/^(>>|⇢)\s?(.*)$/);
        if (m) { items.push({ name: author, text: m[2] }); continue; }
        m = line.match(/^(::|<<)\s?(.*)$/);
        if (m) { items.push({ name: canon(counterpart(author)), text: m[2], to: author }); continue; }
        const at = /^[@＠]/.test(line);
        m = line.match(/^[@＠]?\s*([^:\n]{1,40}?)\s*:\s?(.+)$/);
        if (m && (at || personOf(m[1]) || same(m[1], h.contact) || same(m[1], sides[0]) || same(m[1], sides[1]))) {
            items.push({ name: canon(m[1]), text: m[2] }); continue;
        }
        if (at) {
            // "@Sarah hey" / "@sarah - hey": a known name right after the @
            const rest = line.replace(/^[@＠]\s*/, '');
            const names = [];
            for (const p of activePeople()) for (const n of [p.name, ...(p.aliases || []), p.ig?.user, p.x?.user]) if (n && !n.includes('{{')) names.push([n, p.name]);
            for (const n of sides) if (n) names.push([n, n]);
            names.sort((x, y) => y[0].length - x[0].length);
            const hit = names.find(([n]) => rest.toLowerCase().startsWith(n.toLowerCase()) && !/[a-z0-9]/i.test(rest.charAt(n.length) || ' '));
            if (hit) { items.push({ name: hit[1], text: rest.slice(hit[0].length).replace(/^\s*[\-–—>|]*\s*/, '') || '…' }); continue; }
            const w = rest.match(/^(\S+)\s*[\-–—]?\s*(.*)$/);
            if (w) { items.push({ name: canon(w[1]), text: w[2] || '…' }); continue; }
        }
        items.push({ name: canon(counterpart(author)), text: line });
    }
    // the bot repeating messages {{user}} wrote: those lines are {{user}}'s character's, whatever marker was used
    if (!noLookup && msg?.is_user === false) {
        const sent = userSentTexts();
        if (sent.size) for (const it of items) { if (it.sys) continue; const k = smsKey(it.text); const who = k.length >= 8 ? sent.get(k) : null; if (who) it.name = who; }
    }
    return { h, items, same, sides, author };
}

// who was `name` texting just before this block? (earlier blocks of the same message, then the last few messages)
function recentPartner(name, body, msg) {
    if (!name) return '';
    const re = /^\[\[sms(?:[:| ]([^\]\n]*))?\]\]\n((?:(?!\[\[\/sms\]\])[^\n]*\n)*?)\[\[\/sms\]\]$/gmi;
    const chat = getContext().chat || [];
    const at = msg ? chat.indexOf(msg) : -1;
    const sources = [];
    if (msg?.mes) {
        const pos = body ? String(msg.mes).indexOf(body) : -1;
        sources.push({ m: msg, text: pos > 0 ? String(msg.mes).slice(0, pos) : '' });
    }
    for (let i = (at >= 0 ? at : chat.length) - 1; i >= 0 && sources.length < 8; i--) if (chat[i]?.mes) sources.push({ m: chat[i], text: String(chat[i].mes) });
    for (const src of sources) {
        const blocks = [...src.text.matchAll(re)].reverse();
        for (const b of blocks) {
            const r = resolveSms(b[1], b[2], src.m, undefined, true);
            const ns = [r.ownerName, r.contact].filter(Boolean);
            if (!ns.some(n => r.same(n, name))) continue;
            const other = ns.find(n => !r.same(n, name));
            if (other) return personOf(other)?.name || other;
        }
    }
    return '';
}

// works out the whole chat. Simple rule, no guessing about phones:
// your character is always on the right; if they are not in the chat, the bot's character;
// otherwise whoever texted last. The header shows the other person.
function resolveSms(headerInner, body, msg, forceRight, noLookback) {
    const { h, items: all, same, sides, author } = parseSmsItems(headerInner, body, msg);
    const items = all.filter(x => !x.sys);
    const names = [];
    for (const x of items) if (x.name && !names.some(n => same(n, x.name))) names.push(x.name);
    // one-sided chat: the other person is the one in the header, else whoever wrote this chat message
    if (names.length < 2) {
        const other = [h.contact, h.ownerName, ...all.filter(x => x.sys).map(x => x.target), (noLookback ? '' : recentPartner(names[0], body, msg)), author, ...sides]
            .find(n => n && !names.some(x => same(x, n)));
        if (other) names.push(personOf(other)?.name || other);
    }
    // the screen is the phone of whoever's scene it is: the bot's character in the bot's messages, yours in yours
    const right = forceRight || [author, ...sides].find(sd => sd && names.some(n => same(n, sd)))
        || (items.length ? items[items.length - 1].name : names[0]) || sides[0];
    const contact = names.find(n => !same(n, right)) || h.contact || '';
    const owner = personOf(right);
    const cp = personOf(contact);
    const msgs = all.map(x => x.sys ? x : ({ out: same(x.name, right), text: x.text, name: x.name }));
    let saved = same(h.contact, contact) ? h.saved : '';
    if (saved && (same(saved, right) || same(saved, contact) || looksLikeTime(saved) || saved === savedName(cp, right))) saved = '';
    let title = savedName(owner, contact) || saved || cp?.name || contact;
    if (looksLikeTime(title)) title = cp?.name || '';
    return { contact: cp?.name || contact, cp, saved, title, time: h.time, owner, ownerName: owner?.name || right, msgs, same };
}

// rewrites every finished SMS block in one clear form, so the bot copies it from the chat:
// [[sms time]] (or [[sms:Receiver|time]] when only one person texts) with one "@Sender: text" per line
function normalizeSms(text, msg) {
    const block = /^\[\[sms(?:[:| ]([^\]\n]*))?\]\]\n((?:(?!\[\[\/sms\]\])[^\n]*\n)*?)(?=\[\[\/sms\]\]$)/gmi;
    return text.replace(block, (all, inner, body) => {
        if (String(inner || '').split('|').length > 4) return all;
        const r = resolveSms(inner, body, msg);
        if (!r.msgs.length) return all;
        const senders = r.msgs.filter(x => !x.sys).map(x => x.name);
        const two = new Set(senders.map(slug)).size > 1;
        const receiver = [r.ownerName, r.contact].find(n => n && !senders.some(x => r.same(x, n))) || r.contact;
        const head = two ? `[[sms ${r.time || 'Today'}]]` : `[[sms:${receiver}|${r.time || 'Today'}]]`;
        return `${head}\n` + r.msgs.map(x => x.sys ? `[[${x.on ? '' : 'un'}block:${x.who}|${x.target}]]` : `@${x.name}: ${x.text}`).join('\n') + '\n';
    });
}

/* ---------- calls ---------- */
// [[call:Simon|missed|2]] [[call:Simon|incoming]] [[call:Simon|outgoing]] [[call:Simon|ended|4:12]]
// the phone is the one of whoever wrote that chat message (you, or the bot's character)
function renderCall(whoRaw, typeRaw, extra, msg) {
    const ownerName = blockAuthor(msg);
    const owner = personOf(ownerName);
    const p = personOf(whoRaw);
    const who = p?.name || String(whoRaw || '').trim();
    const title = savedName(owner, who) || who;
    const t = String(typeRaw || 'missed').toLowerCase();
    const type = /miss|perd/.test(t) ? 'missed' : /in|receb/.test(t) ? 'incoming' : /out|call|lig|fe/.test(t) ? 'outgoing' : /end|fim|encerr/.test(t) ? 'ended' : 'missed';
    const phoneIcon = (c, sz) => `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="${c}"><path d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1L6.6 10.8z"/></svg>`;
    const btn = (bg, rot, label) => `<div style="display:flex;flex-direction:column;align-items:center;gap:6px;"><div style="width:56px;height:56px;border-radius:50%;background:${bg};display:flex;align-items:center;justify-content:center;${rot ? 'transform:rotate(135deg);' : ''}">${phoneIcon('#fff', 26)}</div><span style="font-size:12px;color:#f2f2f7;">${label}</span></div>`;
    if (type === 'missed' || type === 'ended') {
        const n = parseInt(extra, 10);
        const line = type === 'missed' ? (n > 1 ? `${n} missed calls` : 'Missed call') : `Call ended${extra ? ' · ' + esc(extra) : ''}`;
        const col = type === 'missed' ? '#ff453a' : '#f2f2f7';
        return `<div style="max-width:420px;margin:8px auto;background:rgba(28,28,30,.92);color:#f2f2f7;border-radius:16px;padding:10px 12px;display:flex;align-items:center;gap:10px;${FONT}">`
            + `${pfpHtml(p, who, 38)}<div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:600;color:${col};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(title)}</div>`
            + `<div style="font-size:13px;color:#8e8e93;display:flex;align-items:center;gap:4px;">${phoneIcon(type === 'missed' ? '#ff453a' : '#8e8e93', 12)}${line}</div></div>`
            + `<div style="width:30px;height:30px;border-radius:50%;background:#2c2c2e;display:flex;align-items:center;justify-content:center;">${phoneIcon('#30d158', 15)}</div></div>`;
    }
    const sub = type === 'incoming' ? 'incoming call…' : 'calling…';
    const buttons = type === 'incoming'
        ? `<div style="display:flex;justify-content:space-around;margin-top:22px;">${btn('#ff453a', true, 'Decline')}${btn('#30d158', false, 'Accept')}</div>`
        : `<div style="display:flex;justify-content:center;margin-top:22px;">${btn('#ff453a', true, 'End')}</div>`;
    return `<div style="max-width:300px;margin:8px auto;background:linear-gradient(180deg,#3a3a3c,#111);color:#f2f2f7;border-radius:22px;padding:26px 18px 20px;text-align:center;${FONT}">`
        + `<div style="display:flex;justify-content:center;">${pfpHtml(p, who, 76)}</div>`
        + `<div style="font-size:24px;margin-top:10px;">${esc(title)}</div><div style="font-size:14px;color:#c7c7cc;margin-top:2px;">${sub}</div>${buttons}</div>`;
}

/* ---------- blocking ---------- */
const BLOCK_RE = /\[\[\s*(un)?block\s*:\s*([^|\]]+?)\s*(?:\|\s*([^\]]+?)\s*)?\]\]/gi;
function blockAuthor(msg) {
    const ctx = getContext();
    const n = msg?.is_user === false ? (msg.name || ctx.name2) : ctx.name1;
    return personOf(n)?.name || n || '';
}
// [[block:Simon]] = the author of that message blocks Simon; [[block:Jin|Simon]] = Jin blocks Simon
function blockParts(m, msg) {
    const two = m[3] !== undefined && m[3] !== '';
    const who = two ? m[2] : blockAuthor(msg);
    const target = two ? m[3] : m[2];
    return { on: !m[1], who: personOf(who)?.name || who.trim(), target: personOf(target)?.name || target.trim() };
}
// is `target` blocked by `who` at this point of the chat (message index, character position)?
function isBlocked(who, target, mesId, pos) {
    const chat = getContext().chat || [];
    const same = (x, y) => { const px = personOf(x); const py = personOf(y); return px && py ? px === py : slug(x) === slug(y); };
    let state = false;
    const last = Number.isInteger(mesId) && mesId >= 0 ? mesId : chat.length - 1;
    for (let i = 0; i <= last; i++) {
        const m = chat[i]; if (!m?.mes || !/\[\[\s*(?:un)?block/i.test(m.mes)) continue;
        for (const b of String(m.mes).matchAll(BLOCK_RE)) {
            if (i === last && Number.isInteger(pos) && b.index > pos) break;
            const p = blockParts(b, m);
            if (same(p.who, who) && same(p.target, target)) state = p.on;
        }
    }
    return state;
}
function currentBlocks() {
    const out = new Map();
    for (const m of getContext().chat || []) {
        if (!m?.mes) continue;
        for (const b of String(m.mes).matchAll(BLOCK_RE)) {
            const p = blockParts(b, m);
            const k = slug(p.who) + '>' + slug(p.target);
            if (p.on) out.set(k, p); else out.delete(k);
        }
    }
    return [...out.values()];
}
function renderBlock(un, a, b, msg) {
    const p = blockParts([null, un ? 'un' : undefined, a, b], msg);
    const owner = personOf(p.who); const tp = personOf(p.target);
    const title = savedName(owner, p.target) || tp?.name || p.target;
    return PHONE_OPEN
        + `${HEADER_OPEN}<div style="display:flex;justify-content:center;margin:0 0 6px 0;">${pfpHtml(tp, p.target, 44)}</div><b>${esc(title)}</b></div>`
        + `<div style="padding:14px 12px;text-align:center;color:#8e8e93;font-size:12px;line-height:17px;">${p.on ? 'You have blocked this contact.<br><span style="color:#0a84ff;">Unblock</span>' : 'You unblocked this contact.'}</div></div>`;
}

// draws a whole SMS chat; texts already shown in an earlier block of the same chat message are not repeated
function renderSms(headerInner, body, msg, index) {
    // where is this SMS block in the chat? (for blocking)
    const chat = getContext().chat || [];
    const mesId = msg ? chat.indexOf(msg) : -1;
    let pos;
    if (msg?.mes && Number.isInteger(index)) {
        const all = [...String(msg.mes).matchAll(/^\[\[sms(?:[:| ][^\]\n]*)?\]\]$/gmi)];
        pos = all[index]?.index;
    }
    let r = resolveSms(headerInner, body, msg);
    // texts sent to someone who blocked the sender never reach them: show the sender's phone instead
    if (isBlocked(r.ownerName, r.contact, mesId, pos) && r.msgs.some(x => !x.sys && !x.out))
        r = resolveSms(headerInner, body, msg, r.contact);
    const groups = []; const seen = new Set();
    if (msg?.mes && Number.isInteger(index) && index > 0) {
        const re = /^\[\[sms(?:[:| ]([^\]\n]*))?\]\]\n((?:(?!\[\[\/sms\]\])[^\n]*\n)*?)\[\[\/sms\]\]$/gmi;
        const blocks = [...String(msg.mes).replace(/^⇢ /gm, '>> ').matchAll(re)];
        blocks.slice(0, index).forEach(b => {
            const o = resolveSms(b[1], b[2], msg);
            const pair = [o.ownerName, o.contact];
            if (pair.some(n => r.same(n, r.ownerName)) && pair.some(n => r.same(n, r.contact)))
                for (const x of o.msgs) if (!x.sys) seen.add(smsKey(x.text));
        });
    }
    // the bot often repeats the earlier texts of the same chat: show only what is new in this block
    const fresh = r.msgs.filter(x => x.sys || !seen.has(smsKey(x.text)));
    groups.push({ time: '', msgs: fresh.some(x => !x.sys) ? fresh : r.msgs, now: true });
    let iBlocked = isBlocked(r.ownerName, r.contact, mesId, pos);
    let blockedMe = isBlocked(r.contact, r.ownerName, mesId, pos);
    const NOT_DELIVERED = '<span style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;background:#ff3b30;color:#fff;font-size:11px;font-weight:700;margin-left:6px;flex-shrink:0;">!</span>';
    const bubble = (x, g) => x.sys
        ? ((() => {
            const mine = r.same(x.who, r.ownerName) && r.same(x.target, r.contact);
            if (g.now) { if (mine) iBlocked = x.on; else if (r.same(x.who, r.contact) && r.same(x.target, r.ownerName)) blockedMe = x.on; }
            return mine ? `<div style="text-align:center;color:#8e8e93;font-size:12px;margin:8px 0;">${x.on ? 'You blocked this contact.' : 'You unblocked this contact.'}</div>` : '';
        })())
        : (x.out && g.now && blockedMe)
        ? `<div style="display:flex;justify-content:flex-end;align-items:center;margin:0 0 6px 0;"><div style="${BUBBLE_OUT}margin:0;">${esc(x.text)}</div>${NOT_DELIVERED}</div>`
        : x.out
        ? `<div style="${BUBBLE_OUT}">${esc(x.text)}</div>`
        // received: little picture of the sender on the last text of each run, like iMessage
        : `<div style="display:flex;align-items:flex-end;gap:6px;margin:0 0 6px 0;">${x.lastOfRun
            ? pfpHtml(personOf(x.name), x.name, 26)
            : '<span style="display:inline-block;width:26px;flex-shrink:0;"></span>'}<div style="${BUBBLE_IN}max-width:75%;">${esc(x.text)}</div></div>`;
    for (const g of groups) g.msgs.forEach((x, i) => {
        if (x.sys || x.out) return;
        const nx = g.msgs.slice(i + 1).find(y => !y.sys);
        x.lastOfRun = !nx || nx.out || !r.same(nx.name, x.name);
    });
    const sep = t => t ? `<div style="text-align:center;color:#8e8e93;font-size:11px;margin:6px 0;">${esc(t)}</div>` : '';
    const bubbles = groups.map(g => sep(g.time) + g.msgs.map(x => bubble(x, g)).join('')).join('');
    const real = r.msgs.filter(x => !x.sys);
    const lastOut = real.length && real[real.length - 1].out;
    const footer = blockedMe && lastOut
        ? '<div style="color:#ff3b30;font-size:11px;text-align:right;">Not Delivered</div>'
        : iBlocked
            ? '<div style="text-align:center;color:#8e8e93;font-size:12px;margin-top:8px;"><span style="color:#0a84ff;">Unblock this contact</span></div>'
            : '<div style="color:#8e8e93;font-size:11px;text-align:right;">Delivered</div>';
    return PHONE_OPEN
        + `${HEADER_OPEN}<div style="display:flex;justify-content:center;margin:0 0 6px 0;">${pfpHtml(r.cp, r.contact, 44)}</div><b>${esc(r.title)}</b><br><span style="color:#8e8e93;font-size:12px;">${esc(r.time || '')}</span></div>`
        + `<div style="padding:12px;">${bubbles}${footer}</div></div>`;
}

// learns how each phone owner saved a contact, from [[sms:Simon|❤|time|Owner]] and lock screen "! Simon|❤: text"
function learnSavedAs(text, msg) {
    let learned = false; let m;
    const sms = /^\[\[sms(?:[:| ]([^\]\n]*))?\]\]\n((?:(?!\[\[\/sms\]\])[^\n]*\n)*?)\[\[\/sms\]\]$/gmi;
    while ((m = sms.exec(text))) {
        const r = resolveSms(m[1], m[2], msg);
        if (r.saved && !looksLikeTime(r.saved) && rememberContact(r.owner, r.contact, r.saved)) learned = true;
    }
    const lock = /^\[\[lock:([^|\]]+)\|[^\n]*\n((?:(?!\[\[\/lock\]\])[^\n]*\n)*?)\[\[\/lock\]\]$/gmi;
    while ((m = lock.exec(text))) {
        const owner = findPerson(m[1].trim());
        for (const line of m[2].split('\n')) {
            const n = line.trim().match(/^!\s*([^|:(]+?)\s*(?:\|([^:]+)|\(([^():]+)\))\s*:/);
            if (n && rememberContact(owner, n[1].trim(), (n[2] || n[3]).trim())) learned = true;
        }
    }
    if (learned) {
        saveSettingsDebounced(); syncPrompt();
        if ($('#phone_ui_people').length) renderPeople();
    }
}

// fills empty dating profile fields from what the bot wrote in [[date:...]] tags
function learnDating(text) {
    const re = /\[\[\s*(?:date|dating|tinder)\s*:\s*([^|\]]+)(?:\|([^|\]]*))?(?:\|([^|\]]*))?(?:\|([^\]]*))?\]\]/gi;
    let learned = false; let m;
    while ((m = re.exec(text))) {
        const p = findPerson(m[1].trim());
        if (!p) continue;
        ensureDating(p);
        const d = p.dating;
        for (const [k, v] of [['age', m[2]], ['dist', m[3]], ['bio', m[4]]]) {
            const val = (v || '').trim();
            if (val && !String(d[k] || '').trim()) { d[k] = val; learned = true; }
        }
    }
    if (learned) {
        saveSettingsDebounced(); syncPrompt();
        if ($('#phone_ui_people').length) renderPeople();
    }
}

// repairs SMS headers already in the chat (swapped fields from older messages)
async function fixChatSms() {
    const ctx = getContext(); let any = false;
    (ctx.chat || []).forEach((msg, i) => {
        if (!msg?.mes || !/\[\[sms[:| \]]/i.test(msg.mes)) return;
        let t;
        try { t = normalizeSms(msg.mes, msg); } catch { return; }
        if (t === msg.mes) return;
        msg.mes = t;
        if (Array.isArray(msg.swipes) && msg.swipes[msg.swipe_id ?? 0] !== undefined) msg.swipes[msg.swipe_id ?? 0] = t;
        try { ctx.updateMessageBlock(i, msg); } catch { /* not rendered */ }
        any = true;
    });
    if (any) await ctx.saveChat();
}

/* ======================================================================
   Guard: the bot must not act, speak or think for {{user}}'s character.
   No AI, nothing about her is removed: only sentences where she is the one doing something.
   ====================================================================== */
const SAY = 'said|says|asked|asks|replied|replies|whispered|whispers|muttered|mutters|murmured|murmurs|snapped|snaps|added|adds|answered|answers|shouted|shouts|laughed|laughs|sighed|sighs|breathed|breathes|hissed|hisses|teased|teases|admitted|admits|told|tells|called|calls|yelled|yells|offered|offers|groaned|groans|moaned|moans|purred|purrs|mumbled|mumbles|insisted|insists|repeated|repeats|continued|continues|joked|jokes|lied|lies|pleaded|pleads|begged|begs|demanded|demands|croaked|whimpered|gasped|gasps|stammered|stuttered|scoffed|scoffs|huffed|huffs|grumbled|grumbles|countered|counters';
const BODY = 'hand|hands|fingers|finger|eyes|eye|gaze|voice|lips|lip|mouth|breath|jaw|face|cheeks|cheek|shoulders|shoulder|head|heart|chest|body|legs|leg|knees|knee|arms|arm|hips|hip|thighs|thigh|feet|foot|brows|brow|eyebrows|eyebrow|nails|palm|palms|wrist|wrists|throat|stomach|pulse|thoughts|thought|mind|smile|laugh|grip|fist|fists|tongue|teeth|nose|skin|back|neck|hair';
const esc_re = t => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function userNames() {
    const n1 = String(getContext().name1 || '').trim();
    if (!n1) return [];
    const p = findPerson(n1);
    const names = [n1, p?.name, ...(p?.aliases || [])].filter(n => n && !String(n).includes('{{'));
    // first names too ("Jin" for "Jin Tanaka")
    for (const n of [...names]) { const f = n.split(/\s+/)[0]; if (f.length > 1) names.push(f); }
    return [...new Set(names)].sort((a, b) => b.length - a.length);
}
const ACTS = 'smiled|smirked|grinned|laughed|giggled|chuckled|snorted|nodded|shrugged|sighed|stood|sat|walked|stepped|turned|leaned|reached|grabbed|took|pulled|pushed|crossed|tilted|rolled|bit|licked|kissed|touched|ran|moved|rose|got|came|went|left|followed|opened|closed|picked|put|set|placed|held|hugged|wrapped|tugged|glanced|stared|blinked|frowned|flushed|blushed|swallowed|hesitated|paused|repeated|mouthed|texted|typed|wrote|sent|decided|thought|wondered|wanted|felt|knew|realized|realised|remembered|considered|tucked|slid|shifted|lifted|raised|lowered|dropped|handed|offered|pressed|squeezed|waved|pointed|looked away|looked up|looked down|looked at|winced|flinched|shivered|trembled|cried|sobbed|screamed|yawned|stretched|pocketed|unlocked|locked|scrolled|tapped|kept|watched|let|made|started|stopped|tried|began|leaned in|whirled|spun|knelt|climbed|jumped|danced|drank|ate|sipped|lit|smoked|exhaled|inhaled|huffed|scoffed|nudged|elbowed|slapped|punched|hit|shoved|caught|pulled away|stepped back';
// which sentences are {{user}}'s character acting, speaking or thinking
function guardText(text, msg, mode = 'cut') {
    const names = userNames();
    if (!names.length) return { text, cut: [] };
    const N = `(?:${names.map(esc_re).join('|')})`;
    const ctx = getContext();
    const bot = String(msg?.name || ctx.name2 || '');
    const botP = personOf(bot);
    const me = findPerson(ctx.name1 || '');
    // other named people (not her, not the bot's character): once one of them is mentioned, "she" may be someone else
    const others = [];
    for (const p of S().people) {
        if (p.off || p === me || p === botP) continue;
        for (const n of [p.name, ...(p.aliases || [])]) if (n && !String(n).includes('{{') && n.length > 1) others.push(n);
    }
    const O = others.length ? new RegExp(`\\b(?:${others.map(esc_re).join('|')})\\b`, 'gi') : null;
    const U = new RegExp(`\\b${N}\\b`, 'gi');
    const lastRef = s => { // who is mentioned last in this piece of text
        let pos = -1; let who = null; let m;
        U.lastIndex = 0; while ((m = U.exec(s))) if (m.index >= pos) { pos = m.index; who = 'user'; }
        if (O) { O.lastIndex = 0; while ((m = O.exec(s))) if (m.index >= pos) { pos = m.index; who = 'other'; } }
        return who;
    };
    const pre = '^\\s*(?:[*_]+)?(?:(?:then|and|but|so|still|finally|slowly|quietly|instead|now),?\\s+)?';
    const reActs = new RegExp(`${pre}${N}\\s+(?!and\\b|or\\b|&|was\\b|is\\b|had\\b|has\\b|seemed\\b|looked\\s+(?!at|away|up|down))(?:[a-z]+ly\\s+)?[a-z]`, 'i');
    const reBody = new RegExp(`${pre}${N}['’]s\\s+(?:[a-z]+\\s+)?(?:${BODY})\\b\\s+(?!was\\b|were\\b|is\\b|are\\b)[a-z]`, 'i');
    const reSays = new RegExp(`(?:["“”][^"“”]*["“”][,.!?]?\\s*${N}\\s+(?:${SAY})\\b)|(?:\\b${N}\\s+(?:${SAY})\\b[^"“”]*["“])|(?:["“”]\\s*(?:${SAY})\\s+${N}\\b)`, 'i');
    const reSheActs = new RegExp(`${pre}she\\s+(?:[a-z]+ly\\s+)?(?:${ACTS}|${SAY})\\b`, 'i');
    const reSheBody = new RegExp(`${pre}her\\s+(?:[a-z]+\\s+)?(?:${BODY})\\s+(?!was\\b|were\\b|is\\b|are\\b|looked\\b|seemed\\b)[a-z]+ed\\b`, 'i');
    const reSheSays = new RegExp(`["“”][,.!?]?\\s*she\\s+(?:${SAY})\\b|\\bshe\\s+(?:${SAY})\\b[^"“”]*["“]|^\\s*she\\s+(?:${SAY})\\b`, 'i');
    const sent = (() => { try { return userSentTexts(); } catch { return new Map(); } })();
    const cut = [];
    const out = [];
    let inBlock = false;
    // with no other woman named yet, "she" in a scene with your character is her
    let ref = 'user';
    let stopped = false;
    for (const line of String(text).split('\n')) {
        if (stopped) break;
        const t = line.trim();
        if (/^\[\[\s*(?:sms|grupo|group|gc|lock)\b/i.test(t)) { inBlock = true; out.push(line); continue; }
        if (/^\[\[\//.test(t)) { inBlock = false; out.push(line); continue; }
        if (/^\[\[[^\]]*\]\]\s*$/.test(t)) { out.push(line); continue; }
        if (inBlock) {
            const m = t.match(/^[@＠]\s*([^:]{1,40}):\s*(.+)$/);
            if (m && names.some(n => slug(n) === slug(m[1])) && !sent.has(smsKey(m[2]))) { cut.push(t); continue; }
            out.push(line); continue;
        }
        if (!t || /^[@!♪♫]|^(::|>>|<<)/.test(t)) { out.push(line); continue; }
        const parts = t.match(/[^.!?…]+(?:[.!?…]+["”’*_)]*|$)\s*/g) || [t];
        let prevHers = false; const keep = [];
        // a dialogue paragraph tagged as hers ("…," she asked / Jin said, "…"): every quote in it is hers
        const tagHers = reSays.test(t) || (ref === 'user' && reSheSays.test(t));
        for (const sp of parts) {
            const sheIsHer = ref === 'user';
            const quoteHers = tagHers && /["“”]/.test(sp);
            const hers = quoteHers || reActs.test(sp) || reBody.test(sp) || reSays.test(sp)
                || ((sheIsHer || prevHers) && (reSheActs.test(sp) || reSheSays.test(sp) || reSheBody.test(sp)));
            const r = lastRef(sp); if (r) ref = r;
            if (hers) {
                cut.push(sp.trim()); prevHers = true;
                if (mode === 'stop') { stopped = true; break; }
                continue;
            }
            prevHers = false; keep.push(sp);
        }
        const joined = keep.join('').trim();
        if (joined) out.push(line.replace(t, joined));
    }
    // close a phone block left open by the stop
    if (stopped && inBlock) out.push('[[/sms]]');
    return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), cut };
}

async function onReceived(mesId) {
    const ctx = getContext();
    const msg = ctx.chat?.[mesId];
    const mode = S().guard ?? 'stop';
    if (msg?.mes && msg.is_user === false && mode !== 'off') {
        try {
            const r = guardText(msg.mes, msg, mode === 'stop' ? 'stop' : 'cut');
            if (r.cut.length) {
                console.log('[PhoneUI] guard', r.cut);
                if (mode === 'cut' || mode === 'stop') {
                    msg.extra = msg.extra || {}; msg.extra.pui_guard_original = msg.mes;
                    msg.mes = r.text;
                    if (Array.isArray(msg.swipes) && msg.swipes[msg.swipe_id ?? 0] !== undefined) msg.swipes[msg.swipe_id ?? 0] = r.text;
                    try { ctx.updateMessageBlock(mesId, msg); } catch { /* */ }
                    await ctx.saveChat();
                }
                const who = String(ctx.name1 || 'sua personagem');
                toastr.info(mode === 'stop'
                    ? `Cortei a resposta onde o bot começou a escrever por ${who}. Toque aqui pra desfazer.`
                    : mode === 'cut'
                    ? `Tirei ${r.cut.length} trecho(s) em que o bot escrevia por ${who}. Toque aqui pra desfazer.`
                    : `O bot escreveu por ${who} em ${r.cut.length} trecho(s): ${r.cut.slice(0, 2).map(x => `"${x.slice(0, 60)}"`).join(' · ')}`,
                    'Proteção', { timeOut: 9000, onclick: mode !== 'warn' ? () => undoGuard(mesId) : null });
            }
        } catch (e) { console.error('[PhoneUI] guard', e); }
    }
    return onMessage(mesId);
}
async function undoGuard(mesId) {
    const ctx = getContext();
    const msg = ctx.chat?.[mesId];
    const orig = msg?.extra?.pui_guard_original;
    if (!orig) return;
    msg.mes = orig;
    if (Array.isArray(msg.swipes) && msg.swipes[msg.swipe_id ?? 0] !== undefined) msg.swipes[msg.swipe_id ?? 0] = orig;
    delete msg.extra.pui_guard_original;
    try { ctx.updateMessageBlock(mesId, msg); } catch { /* */ }
    await ctx.saveChat();
    toastr.success('Desfeito');
}

async function onMessage(mesId) {
    const ctx = getContext();
    const msg = ctx.chat?.[mesId];
    if (!msg?.mes) return;
    let base = msg.mes;
    try { base = normalizeSms(base, msg); } catch (e) { console.error('[PhoneUI] normalizeSms', e); }
    try { learnDating(base); } catch (e) { console.error('[PhoneUI] learnDating', e); }
    try { learnSavedAs(base, msg); } catch (e) { console.error('[PhoneUI] learnSavedAs', e); }
    try { base = learnXHandle(base); } catch (e) { console.error('[PhoneUI] learnXHandle', e); }
    const ids = assignIds(base);
    const text = ids.text; const changed = ids.changed || base !== msg.mes;
    if (!changed) return;
    msg.mes = text;
    if (Array.isArray(msg.swipes) && msg.swipes[msg.swipe_id ?? 0] !== undefined) msg.swipes[msg.swipe_id ?? 0] = text;
    try { ctx.updateMessageBlock(mesId, msg); } catch { /* not rendered yet */ }
    await ctx.saveChat();
}

/* ======================================================================
   Rendering of the dynamic cards (filled into placeholders by the observer)
   ====================================================================== */

function photoById(id) {
    for (const p of S().people) { const ph = p.photos.find(x => x.id === id); if (ph) return { person: p, photo: ph }; }
    return null;
}

function renderX(nameRaw, time, text, statsText, seed, photoId) {
    const sp = splitPhoto([text, statsText].filter(x => x !== undefined).join('|'));
    [text, statsText] = [sp.parts[0], sp.parts.slice(1).join('|')];
    const person = findPerson(nameRaw);
    const xph = photoId ? photoById(photoId)?.photo : null;
    if (xph && isPhotoDesc(text, xph)) text = '';
    if (!String(text ?? '').trim()) text = '';
    const x = person?.x?.enabled ? person.x : null;
    const display = x?.display || person?.name || nameRaw;
    const user = x?.user || slug(nameRaw);
    const st = fillStats(parseStats(statsText), x?.followers || '150', seed, 'x');
    const stat = (icon, n) => `<span style="display:inline-flex;align-items:center;gap:5px;white-space:nowrap;">${SVG(ICON[icon], 17)}${n ? fmt(n) : ''}</span>`;
    return `<div style="max-width:560px;background:#000;color:#e7e9ea;border:1px solid #2f3336;border-radius:16px;padding:12px 16px;margin:8px auto;${FONT}">`
        + `<div style="display:flex;gap:10px;align-items:center;font-size:15px;line-height:20px;">${pfpHtml(person, display, 36)}<div style="min-width:0;"><b>${esc(display)}</b><br><span style="color:#71767b;">@${esc(user)} · ${esc(time || 'now')}</span></div></div>`
        + (text ? `<div style="font-size:15px;line-height:21px;margin:10px 0;white-space:pre-wrap;">${esc(text)}</div>` : '<div style="height:10px;"></div>')
        + (xph?.src ? `<img src="${esc(xph.src)}" alt="" style="display:block;width:100%;max-height:520px;object-fit:cover;border-radius:16px;border:1px solid #2f3336;margin:0 0 10px;background:#16181c;">` : (sp.desc ? `<div style="margin:-4px 0 10px;">${photoLine(sp.desc)}</div>` : ''))
        + `<div style="display:flex;justify-content:space-between;font-size:13px;color:#71767b;border-top:1px solid #2f3336;padding-top:8px;flex-wrap:wrap;gap:6px;">`
        + stat('reply', st.replies) + stat('repost', st.reposts) + stat('like', st.likes) + stat('views', st.views) + `<span style="display:inline-flex;gap:12px;">${stat('save', st.saves)}${SVG(ICON.share, 17)}</span>`
        + '</div></div>';
}

function renderPost(nameRaw, id, caption, statsText) {
    const sp = splitPhoto([caption, statsText].filter(x => x !== undefined).join('|'));
    [caption, statsText] = [sp.parts[0], sp.parts.slice(1).join('|')];
    const person = findPerson(nameRaw);
    const ph = id ? photoById(id)?.photo : null;
    if (ph && isPhotoDesc(caption, ph)) caption = '';
    if (!ph && sp.desc && isPhotoDesc(caption, { desc: sp.desc })) caption = '';
    const user = person?.ig?.user || slug(nameRaw);
    const st = fillStats(parseStats(statsText), person?.ig?.followers || '300', id || caption, 'ig');
    const img = ph?.src
        ? `<img src="${esc(ph.src)}" alt="" style="display:block;width:100%;aspect-ratio:4/5;object-fit:cover;background:#1a1a1a;">`
        : '';
    return `<div style="max-width:420px;background:#000;color:#f5f5f5;border:1px solid #262626;border-radius:12px;margin:8px auto;${FONT}overflow:hidden;">`
        + `<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;font-size:14px;font-weight:600;">${pfpHtml(person, nameRaw, 32)}${esc(user)}</div>`
        + img
        + `<div style="display:flex;gap:14px;align-items:center;padding:10px 12px 4px;">${SVG(ICON.like, 24)}${SVG(ICON.comment, 24)}${SVG(ICON.send, 24)}<span style="margin-left:auto;">${SVG(ICON.save, 24)}</span></div>`
        + `<div style="padding:0 12px 12px;font-size:14px;line-height:19px;"><b>${fmt(st.likes)} likes</b>${caption ? `<br><b>${esc(user)}</b> ${esc(caption)}` : ''}${ph?.src ? '' : photoLine(sp.desc)}`
        + (st.replies ? `<br><span style="color:#a8a8a8;">View all ${fmt(st.replies)} comments</span>` : '')
        + '</div></div>';
}

function renderStory(nameRaw, id, text) {
    const sp = splitPhoto(text);
    text = sp.parts.join(' ');
    const person = findPerson(nameRaw);
    const ph = id ? photoById(id)?.photo : null;
    if (ph && isPhotoDesc(text, ph)) text = '';
    if (!ph && sp.desc && isPhotoDesc(text, { desc: sp.desc })) text = '';
    const user = person?.ig?.user || slug(nameRaw);
    const bg = ph?.src ? `url(&quot;${esc(ph.src)}&quot;) center/cover no-repeat,#111` : '#111';
    return `<div style="position:relative;width:240px;max-width:100%;aspect-ratio:9/16;border-radius:14px;margin:8px auto;overflow:hidden;background:${bg};color:#fff;${FONT}">`
        + '<div style="position:absolute;left:8px;right:8px;top:8px;height:2px;border-radius:2px;background:rgba(255,255,255,.9);"></div>'
        + `<div style="position:absolute;left:10px;top:16px;display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;text-shadow:0 1px 3px rgba(0,0,0,.7);">${pfpHtml(person, nameRaw, 28)}${esc(user)}</div>`
        + (text ? `<div style="position:absolute;left:12px;right:12px;bottom:24%;text-align:center;font-size:15px;line-height:20px;font-weight:600;"><span style="background:rgba(0,0,0,.55);padding:3px 8px;border-radius:6px;-webkit-box-decoration-break:clone;box-decoration-break:clone;">${esc(text)}</span></div>` : '')
        + (!ph?.src && sp.desc ? `<div style="position:absolute;left:12px;right:12px;bottom:12px;">${photoLine(sp.desc)}</div>` : '')
        + '</div>';
}

const APPS = {
    instagram: ['#f58529,#dd2a7b,#8134af', 'camapp', 'Instagram'],
    x: ['#000,#000', 'x', 'X'], twitter: ['#000,#000', 'x', 'X'],
    messages: ['#34c759,#30b350', 'chat', 'Messages'], imessage: ['#34c759,#30b350', 'chat', 'Messages'], sms: ['#34c759,#30b350', 'chat', 'Messages'],
    whatsapp: ['#25d366,#1ebe57', 'phone', 'WhatsApp'],
    spotify: ['#1db954,#1aa34a', 'note', 'Spotify'],
    mail: ['#1e88ff,#0a6fe0', 'mail', 'Mail'], gmail: ['#ea4335,#c5221f', 'mail', 'Gmail'],
    phone: ['#34c759,#30b350', 'phone', 'Phone'], 'missed call': ['#34c759,#30b350', 'phone', 'Missed call'],
    calendar: ['#ff3b30,#e0352b', 'calendar', 'Calendar'], tinder: ['#fd297b,#ff655b', 'flame', 'Tinder'], discord: ['#5865f2,#4752c4', 'game', 'Discord'],
};
const IOS_FONT = "font-family:-apple-system,'SF Pro Display','SF Pro Text','Helvetica Neue',Roboto,Arial,sans-serif;";
const APP_KEYS = { instagram: 'instagram', x: 'x', twitter: 'x', messages: 'messages', imessage: 'messages', sms: 'messages', whatsapp: 'whatsapp', spotify: 'spotify', mail: 'mail', gmail: 'gmail', phone: 'phone', 'missed call': 'phone', calendar: 'calendar', tinder: 'tinder', discord: 'discord' };

/* icons shipped inside the extension folder (icons/<key>.png), used when none was picked in the panel */
const BUNDLED_ICONS = {};
async function loadBundledIcons() {
    for (const key of ['instagram', 'x', 'spotify', 'messages', 'whatsapp', 'phone', 'mail', 'gmail', 'discord', 'tinder', 'calendar']) {
        const url = new URL(`./icons/${key}.png`, import.meta.url).href;
        try { const r = await fetch(url, { method: 'HEAD' }); if (r.ok) BUNDLED_ICONS[key] = url; } catch { /* no bundled icon */ }
    }
}

function appIcon(key, size) {
    const custom = S().icons?.[key] || BUNDLED_ICONS[key];
    const r = Math.round(size * 0.24);
    if (custom) return `<img src="${esc(custom)}" alt="" style="display:block;width:${size}px;height:${size}px;border-radius:${r}px;object-fit:cover;flex-shrink:0;">`;
    const app = APPS[key] || APPS.messages;
    return `<span style="display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:${r}px;flex-shrink:0;background:linear-gradient(135deg,${app[0]});color:#fff;">${SVG(ICON[app[1]], Math.round(size * 0.55))}</span>`;
}

// reads a playlist exported as CSV (Exportify and similar): "Song — Artist" lines
function csvRows(text) {
    const rows = []; let row = []; let cur = ''; let q = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
        else if (c === '"') q = true;
        else if (c === ',') { row.push(cur); cur = ''; }
        else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
        else cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(r => r.some(x => x.trim()));
}
function songsFromCsv(text) {
    const rows = csvRows(String(text || '').replace(/^﻿/, ''));
    if (rows.length < 2) return [];
    const head = rows[0].map(h => h.trim().toLowerCase());
    const ti = head.findIndex(h => /^(track name|track|song|song name|title|name|nome|música|musica)$/.test(h));
    const ai = head.findIndex(h => /^(artist name\(s\)|artist name|artist names|artists|artist|artista|artistas)$/.test(h));
    if (ti < 0) return [];
    return rows.slice(1).map(r => {
        const t = (r[ti] || '').trim();
        const a = ai >= 0 ? (r[ai] || '').split(/[,;]/)[0].trim() : '';
        return t ? (a ? `${t} — ${a}` : t) : '';
    }).filter(Boolean);
}

// the person's playlist from the panel: one "Song — Artist" per line
function playlist(p) {
    return String(p?.playlist || '').split('\n').map(l => l.trim()).filter(Boolean)
        .map(l => { const [title, artist] = l.split(/\s+[—–-]\s+/); return { title: (title || '').trim(), artist: (artist || '').trim() }; })
        .filter(x => x.title);
}
// with a playlist, a song the bot made up is swapped for one of the playlist songs (always the same one for that text)
function pickSong(owner, title, artist) {
    const list = playlist(owner);
    if (!list.length) return { title, artist };
    const key = t => slug(t || '');
    const hit = list.find(x => key(x.title) === key(title)) || list.find(x => key(title).includes(key(x.title)) && key(x.title).length > 3);
    if (hit) return hit;
    let h = 0; for (const c of `${title}|${artist}`) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return list[h % list.length];
}

function renderLock(nameRaw, time, date, body) {
    const owner = findPerson(nameRaw);
    const wall = owner?.wallpaper ? `url(&quot;${esc(owner.wallpaper)}&quot;) center/cover no-repeat,` : '';
    const glass = 'background:rgba(40,40,46,.42);-webkit-backdrop-filter:blur(24px) saturate(160%);backdrop-filter:blur(24px) saturate(160%);border:1px solid rgba(255,255,255,.08);';
    let music = ''; const notes = [];
    const lines = String(body || '').split('\n').map(l => l.trim()).filter(Boolean);
    for (const line of lines) {
        const mm = line.match(/^(?:♪|♫|music:|song:)\s*(.+)$/i);
        if (mm) {
            const [t0, a0] = mm[1].split(/\s+[—–-]\s+/);
            const title = t0; const artist = a0;
            const sp = S().icons?.spotify || BUNDLED_ICONS.spotify;
            music = `<div style="${glass}border-radius:26px;padding:14px 16px 12px;margin:0 14px 10px;">`
                + '<div style="display:flex;gap:12px;align-items:center;">'
                + `<div data-pui-song="${esc(title)}|${esc(artist || '')}|${esc(owner?.name || '')}" style="width:58px;height:58px;border-radius:10px;flex-shrink:0;background:${wall || ''}linear-gradient(135deg,#2b2b33,#15151a);box-shadow:0 4px 14px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,.85);">${wall ? '' : SVG(ICON.note, 26)}</div>`
                + `<div style="min-width:0;flex:1;"><div style="font-size:16px;font-weight:600;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(title)}</div><div style="font-size:14px;line-height:18px;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(artist || '')}</div></div>`
                + (sp ? `<img src="${esc(sp)}" alt="" style="width:26px;height:26px;border-radius:50%;object-fit:cover;align-self:flex-start;">` : `<span style="align-self:flex-start;opacity:.7;">${SVG(ICON.note, 18)}</span>`)
                + '</div>'
                + '<div style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:11px;opacity:.6;font-variant-numeric:tabular-nums;"><span>1:12</span><div style="flex:1;height:5px;border-radius:3px;background:rgba(255,255,255,.22);overflow:hidden;"><div style="width:36%;height:100%;background:rgba(255,255,255,.9);"></div></div><span>-2:31</span></div>'
                + `<div style="display:flex;justify-content:center;align-items:center;gap:42px;margin-top:8px;">${SVG(ICON.prev, 26, true)}${SVG(ICON.pause, 32, true)}${SVG(ICON.next, 26, true)}</div>`
                + '</div>';
            continue;
        }
        const nm = line.match(/^!\s*([^:]+):\s*(.+)$/);
        if (!nm) continue;
        let [srcRaw, saved] = nm[1].split('|').map(x => x.trim());
        const pm = srcRaw.match(/^(.+?)\s*\(([^()]+)\)$/);
        if (pm && !saved) { srcRaw = pm[1].trim(); saved = pm[2].trim(); }
        const src = srcRaw; const text = nm[2].trim();
        const key = APP_KEYS[src.toLowerCase()];
        const person = key ? null : findPerson(src);
        let icon, title, msg = text;
        if (key) {
            icon = appIcon(key, 40);
            title = APPS[key][2];
        } else {
            icon = `<div style="position:relative;flex-shrink:0;">${pfpHtml(person, src, 40)}<span style="position:absolute;right:-4px;bottom:-4px;">${appIcon('messages', 18)}</span></div>`;
            title = saved || savedName(owner, person?.name || src) || person?.name || src;
        }
        notes.push({ icon, title, msg });
    }
    // iOS stacks: show up to 4, the rest as a stack under the last one
    const shown = notes.slice(-(music ? 3 : 5)).reverse();
    const extra = notes.length - shown.length;
    const noteHtml = shown.map((n, i) => `<div style="${glass}border-radius:22px;padding:12px 14px;margin:0 14px 8px;display:flex;gap:12px;align-items:center;${i === shown.length - 1 && extra > 0 ? 'box-shadow:0 7px 0 -3px rgba(60,60,66,.55),0 13px 0 -6px rgba(60,60,66,.35);margin-bottom:18px;' : ''}">${n.icon}`
        + `<div style="min-width:0;flex:1;"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;"><b style="font-size:15px;line-height:19px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(n.title)}</b><span style="font-size:12px;opacity:.55;flex-shrink:0;">${i === 0 ? 'now' : `${i * 2 + 1}m ago`}</span></div>`
        + `<div style="font-size:14px;line-height:19px;opacity:.92;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;">${esc(n.msg)}</div></div></div>`).join('')
        + (extra > 0 ? `<div style="text-align:center;font-size:12px;opacity:.6;margin:-6px 0 8px;">${extra} more notification${extra > 1 ? 's' : ''}</div>` : '');
    const bars = '<svg width="18" height="12" viewBox="0 0 18 12" fill="#fff"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>';
    const wifi = '<svg width="16" height="12" viewBox="0 0 16 12" fill="#fff"><path d="M8 12 5.6 9.3a3.4 3.4 0 0 1 4.8 0zM3.3 6.9a6.6 6.6 0 0 1 9.4 0l-1.5 1.6a4.4 4.4 0 0 0-6.4 0zM.9 4.4a10 10 0 0 1 14.2 0l-1.5 1.6a7.8 7.8 0 0 0-11.2 0z"/></svg>';
    const batt = '<svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.5" fill="none" stroke="#fff" stroke-opacity=".45"/><rect x="2" y="2" width="16" height="9" rx="2" fill="#fff"/><path d="M25 4.5v4a2 2 0 0 0 0-4z" fill="#fff" fill-opacity=".45"/></svg>';
    const circle = 'width:50px;height:50px;border-radius:50%;background:rgba(30,30,34,.45);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);display:flex;align-items:center;justify-content:center;';
    return `<div style="position:relative;width:340px;max-width:100%;aspect-ratio:9/19.5;border-radius:48px;margin:10px auto;overflow:hidden;border:8px solid #0c0c0e;box-shadow:0 0 0 2px #2a2a2e,0 18px 40px rgba(0,0,0,.45);background:${wall}linear-gradient(165deg,#4a3358 0%,#23202c 45%,#0d0d10 100%);color:#fff;${IOS_FONT}display:flex;flex-direction:column;">`
        + '<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.28) 0%,rgba(0,0,0,0) 32%,rgba(0,0,0,0) 55%,rgba(0,0,0,.45) 100%);"></div>'
        + `<div style="position:relative;display:flex;justify-content:space-between;align-items:center;padding:14px 26px 0;height:24px;font-size:14px;font-weight:600;"><span style="display:flex;gap:6px;align-items:center;">${bars}<span style="font-size:13px;">${esc(owner?.carrier || 'EE')}</span></span><span style="position:absolute;left:50%;top:10px;transform:translateX(-50%);width:110px;height:30px;border-radius:16px;background:#000;"></span><span style="display:flex;gap:6px;align-items:center;">${wifi}${batt}</span></div>`
        + `<div style="position:relative;display:flex;justify-content:center;margin-top:18px;opacity:.9;">${SVG(ICON.lock, 18)}</div>`
        + `<div style="position:relative;text-align:center;font-size:19px;font-weight:600;line-height:24px;margin-top:6px;opacity:.92;">${esc(date || '')}</div>`
        + `<div style="position:relative;text-align:center;font-size:96px;line-height:100px;font-weight:600;letter-spacing:-3px;opacity:.95;font-variant-numeric:tabular-nums;">${esc(time || '')}</div>`
        + '<div style="position:relative;flex:1;min-height:0;display:flex;flex-direction:column;justify-content:flex-end;padding-bottom:10px;overflow:hidden;">' + noteHtml + music + '</div>'
        + `<div style="position:relative;display:flex;justify-content:space-between;align-items:center;padding:4px 40px 12px;"><span style="${circle}">${SVG(ICON.flash, 22)}</span><span style="${circle}">${SVG(ICON.camera, 22)}</span></div>`
        + '<div style="position:relative;width:134px;height:5px;border-radius:3px;background:#fff;margin:0 auto 9px;"></div>'
        + '</div>';
}


/* ---------- dating app ---------- */
function datingPhotos(person) {
    if (!person) return [];
    // photos marked "App de namoro" in the photo bank first, then the ones in the dating box
    const own = [...(person.photos || []).filter(p => p.src && photoUse(p) === 'dating').map(p => p.src), ...(person.dating?.photos || []).filter(Boolean)];
    const list = own.length ? [...new Set(own)] : (person.photos || []).filter(p => p.src && photoUse(p) === 'profile').map(p => p.src);
    if (!list.length && person.pfp) list.push(person.pfp);
    return list.slice(0, 5);
}
const DATE_GRAD = 'linear-gradient(135deg,#ff5f8f,#ff8a5c)';
function roundBtn(size, color, inner) {
    return `<span style="width:${size}px;height:${size}px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:#111;border:1.5px solid ${color};color:${color};box-shadow:0 4px 14px rgba(0,0,0,.35);">${inner}</span>`;
}
function renderDate(nameRaw, age, dist, bio) {
    const person = findPerson(nameRaw);
    const name = person?.name || nameRaw;
    const d = person?.dating || {};
    age = age || d.age || ''; dist = dist || d.dist || ''; bio = bio || d.bio || '';
    const job = d.job || '';
    const pics = datingPhotos(person);
    const main = pics[0];
    const photo = main
        ? `background:url(&quot;${esc(main)}&quot;) center/cover no-repeat,#222;`
        : `background:${DATE_GRAD};`;
    const dots = pics.length > 1
        ? `<div style="position:absolute;left:10px;right:10px;top:8px;display:flex;gap:4px;">${pics.map((_, i) => `<div style="flex:1;height:3px;border-radius:2px;background:${i === 0 ? '#fff' : 'rgba(255,255,255,.35)'};"></div>`).join('')}</div>` : '';
    const heart = 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z';
    const star = 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z';
    const pin = 'M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z';
    const bolt = 'M13 2 4 14h7l-1 8 9-12h-7z';
    const back = 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3';
    return `<div style="width:330px;max-width:100%;background:#0b0b0d;color:#fff;border-radius:28px;margin:10px auto;overflow:hidden;border:1px solid #222;${IOS_FONT}padding:10px 10px 14px;box-sizing:border-box;">`
        + `<div style="display:flex;justify-content:space-between;align-items:center;padding:2px 8px 10px;color:#8a8a8f;">${SVG('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', 22)}<span style="display:inline-flex;align-items:center;gap:6px;font-weight:800;font-size:20px;letter-spacing:-.5px;color:#ff5a78;text-shadow:0 2px 12px rgba(0,0,0,.5);"><span style="color:#ff6f7d;display:inline-flex;">${SVG(heart, 22, true)}</span>match</span>${SVG(ICON.chat, 22)}</div>`
        + `<div style="position:relative;width:100%;aspect-ratio:3/4.2;border-radius:18px;overflow:hidden;${photo}">`
        + dots
        + '<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 45%,rgba(0,0,0,.85) 100%);"></div>'
        + `<div style="position:absolute;left:16px;right:16px;bottom:14px;">`
        + `<div style="font-size:30px;font-weight:800;line-height:34px;">${esc(name)} <span style="font-weight:400;">${esc(age || '')}</span></div>`
        + (dist ? `<div style="display:flex;align-items:center;gap:5px;font-size:14px;opacity:.85;margin-top:4px;">${SVG(pin, 15)}${esc(dist)}</div>` : '')
        + (job ? `<div style="display:flex;align-items:center;gap:5px;font-size:14px;opacity:.85;margin-top:3px;">${SVG('M4 8h16v11H4zM9 8V5h6v3', 15)}${esc(job)}</div>` : '')
        + (bio ? `<div style="font-size:15px;line-height:20px;margin-top:8px;opacity:.95;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;">${esc(bio)}</div>` : '')
        + '</div></div>'
        + `<div style="display:flex;justify-content:center;align-items:center;gap:14px;margin-top:14px;">`
        + roundBtn(44, '#f5b748', SVG(back, 20)) + roundBtn(58, '#ff4d6d', SVG(ICON.x, 26)) + roundBtn(44, '#3fa9f5', SVG(star, 20, true)) + roundBtn(58, '#2fd38a', SVG(heart, 28, true)) + roundBtn(44, '#a463f2', SVG(bolt, 20, true))
        + '</div></div>';
}
function renderMatch(a, b) {
    const pa = findPerson(a); const pb = findPerson(b);
    const pic = (p, n, rot) => {
        const src = datingPhotos(p)[0] || p?.pfp;
        const inner = src ? `background:url(&quot;${esc(src)}&quot;) center/cover no-repeat;` : `background:${DATE_GRAD};display:flex;align-items:center;justify-content:center;font-size:44px;font-weight:800;`;
        return `<div style="width:120px;height:120px;border-radius:50%;border:4px solid #fff;box-shadow:0 10px 30px rgba(0,0,0,.5);transform:rotate(${rot}deg);${inner}">${src ? '' : esc((n || '?')[0].toUpperCase())}</div>`;
    };
    const bg = datingPhotos(pb)[0] || pb?.pfp;
    return `<div style="position:relative;width:330px;max-width:100%;aspect-ratio:9/16;border-radius:28px;margin:10px auto;overflow:hidden;color:#fff;${IOS_FONT}background:${bg ? `url(&quot;${esc(bg)}&quot;) center/cover no-repeat,` : ''}#111;">`
        + '<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(20,10,20,.55),rgba(10,5,10,.88));-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);"></div>'
        + '<div style="position:relative;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 24px;text-align:center;">'
        + `<div style="font-size:42px;font-weight:900;font-style:italic;letter-spacing:-1px;line-height:46px;color:#ff5a78;text-shadow:0 2px 12px rgba(0,0,0,.5);">New match!</div>`
        + `<div style="font-size:15px;opacity:.85;margin-top:8px;">You and ${esc(pb?.name || b)} liked each other.</div>`
        + `<div style="display:flex;margin:30px 0 34px;">${pic(pa, a, -8)}<div style="margin-left:-22px;">${pic(pb, b, 8)}</div></div>`
        + `<div style="width:100%;display:flex;align-items:center;gap:8px;background:rgba(255,255,255,.95);color:#888;border-radius:24px;padding:12px 16px;box-sizing:border-box;font-size:14px;text-align:left;"><span style="flex:1;">Say something nice…</span><span style="color:#ff5f8f;font-weight:700;">Send</span></div>`
        + '<div style="margin-top:16px;font-size:14px;font-weight:700;opacity:.8;letter-spacing:.5px;">KEEP SWIPING</div>'
        + '</div></div>';
}

const BUTTONS = {
    follow: '<div style="flex:1;background:#0095f6;border-radius:8px;padding:6px 0;">Follow</div><div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Message</div>',
    following: '<div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Following ⌄</div><div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Message</div>',
    own: '<div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Edit profile</div><div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Share profile</div>',
};

function profileFeed(person) {
    const { posts } = chatPosts();
    const mine = [...new Set(posts.filter(p => findPerson(p.name) === person).map(p => p.id))].reverse().map(id => photoById(id)?.photo).filter(Boolean);
    const base = person.photos.filter(p => photoUse(p) === 'profile' && p.src);
    const seen = new Set(); const feed = [];
    for (const ph of [...mine, ...base]) { if (seen.has(ph.id) || seen.has(ph.src)) continue; seen.add(ph.id); seen.add(ph.src); feed.push(ph); }
    return { feed, added: Math.min(mine.length, feed.length) };
}

function renderProfile(nameRaw) {
    const person = findPerson(nameRaw);
    if (!person?.ig?.enabled) return null;
    const ig = person.ig;
    const { feed, added } = profileFeed(person);
    const cells = feed.slice(0, 12).map(p => `<img src="${esc(p.src)}" alt="" style="display:block;width:100%;aspect-ratio:1/1;object-fit:cover;background:#1a1a1a;">`).join('');
    const bio = [`<b>${esc(ig.display || person.name)}</b>`, ...String(ig.bio || '').split('\n').filter(Boolean).map(esc)].join('<br>');
    const hl = (ig.highlights || []).filter(Boolean);
    const posts = fmt(parseCount(ig.posts) + added);
    return `<div style="max-width:420px;background:#000;color:#f5f5f5;border:1px solid #262626;border-radius:12px;margin:8px auto;${FONT}overflow:hidden;">`
        + `<div style="padding:12px 14px;font-size:16px;line-height:22px;font-weight:700;border-bottom:1px solid #262626;">${esc(ig.user)}</div>`
        + `<div style="display:flex;align-items:center;gap:12px;padding:14px 12px;">${pfpHtml(person, person.name, 68)}`
        + `<div style="display:flex;flex:1 1 0;min-width:0;justify-content:space-around;gap:4px;text-align:center;line-height:18px;"><div style="flex:1 1 0;min-width:0;overflow:hidden;"><b style="display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${posts}</b><span style="display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">posts</span></div><div style="flex:1 1 0;min-width:0;overflow:hidden;"><b style="display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(ig.followers)}</b><span style="display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">followers</span></div><div style="flex:1 1 0;min-width:0;overflow:hidden;"><b style="display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(ig.following)}</b><span style="display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">following</span></div></div></div>`
        + `<div style="padding:0 14px;font-size:14px;line-height:20px;">${bio}</div>`
        + `<div style="display:flex;gap:6px;padding:12px 14px;font-size:14px;line-height:20px;text-align:center;font-weight:600;">${BUTTONS[ig.button] || BUTTONS.follow}</div>`
        + (hl.length ? '<div style="display:flex;gap:14px;padding:4px 14px 12px;font-size:11px;line-height:14px;text-align:center;">' + hl.map(h => `<div><div style="width:56px;height:56px;border-radius:50%;border:1px solid #363636;background:#1a1a1a;margin-bottom:4px;"></div>${esc(h)}</div>`).join('') + '</div>' : '')
        + `<div style="display:flex;justify-content:space-around;border-top:1px solid #262626;padding:10px 0;">${SVG('M4 4h16v16H4zM4 10h16M4 15h16M10 4v16M15 4v16', 22)}${SVG(ICON.play, 22)}${SVG('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', 22)}</div>`
        + `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:2px;">${cells}</div></div>`;
}

/* placeholders: the regex turns tags into <div class="pui-mount pui-TYPE"><span>arg</span>...</div> */
function fillMounts(root = document) {
    root.querySelectorAll('.mes_text [class*="pui-mount"]').forEach(el => {
        if (el.dataset.puiDone === '1') return;
        const type = (el.className.match(/pui-(x|post|story|ig|lock|date|match|sms|block|call)\b/) || [])[1];
        const a = [...el.querySelectorAll('[class*="pui-arg"]')].map(s => (s.textContent || '').trim());
        const mesId = el.closest('.mes')?.getAttribute('mesid') ?? '';
        let html = null;
        try {
            if (type === 'x') { const [n, id] = a[0].split('#'); html = renderX(n, a[1], a[2], a[3], `${mesId}|${a[0]}|${a[2]}`, id); }
            if (type === 'post') { const [n, id] = a[0].split('#'); html = renderPost(n, id || existingPostId(n, a[1]), a[1], a[2]); }
            if (type === 'story') { const [n, id] = a[0].split('#'); html = renderStory(n, id, a[1]); }
            if (type === 'ig') html = renderProfile(a[0]);
            if (type === 'sms') {
                const all = [...(el.closest('.mes_text') || root).querySelectorAll('[class*="pui-sms"]')];
                html = renderSms(a[0], a[1], getContext().chat?.[Number(mesId)], all.indexOf(el));
            }
            if (type === 'lock') html = renderLock(a[0], a[1], a[2], a[3]);
            if (type === 'block') html = renderBlock(a[0], a[1], a[2], getContext().chat?.[Number(mesId)]);
            if (type === 'call') html = renderCall(a[0], a[1], a[2], getContext().chat?.[Number(mesId)]);
            if (type === 'date') html = renderDate(a[0], a[1] || '', a[2] || '', a[3] || '');
            if (type === 'match') html = a[1] ? renderMatch(a[0], a[1]) : renderMatch('', a[0]);
        } catch (e) { console.error('[PhoneUI] render failed', e); }
        if (html) { el.innerHTML = html; el.dataset.puiDone = '1'; el.style.display = 'block'; }
    });
    loadAlbumArt(root);
}

/* album covers for the lock screen player, looked up once per song and kept */
const artMem = {};
function jsonp(url) {
    return new Promise((resolve, reject) => {
        const cb = 'puiArt' + Date.now() + Math.random().toString(36).slice(2);
        const sc = document.createElement('script');
        const done = () => { delete window[cb]; sc.remove(); clearTimeout(t); };
        const t = setTimeout(() => { done(); reject(new Error('timeout')); }, 8000);
        window[cb] = d => { done(); resolve(d); };
        sc.onerror = () => { done(); reject(new Error('load')); };
        sc.src = url + (url.includes('?') ? '&' : '?') + 'callback=' + cb;
        document.head.appendChild(sc);
    });
}
const looseEq = (x, y) => { const a = slug(x); const b = slug(y); return !!a && !!b && (a === b || (Math.min(a.length, b.length) > 3 && (a.includes(b) || b.includes(a)))); };
// looks the song up (iTunes, then Deezer): is it a real song, and what is its cover
async function findArt(title, artist) {
    const key = slug(title) + '|' + slug(artist);
    const s = S(); s.art = s.art || {};
    const cached = s.art[key];
    if (cached && typeof cached === 'object') return cached;
    if (artMem[key]) return artMem[key];
    artMem[key] = (async () => {
        const q = encodeURIComponent(`${title} ${artist}`.trim());
        const out = { url: '', real: false }; let reached = false;
        const take = (list, tn, an, art) => {
            const hit = list.find(r => looseEq(tn(r), title) && (!artist || looseEq(an(r), artist)));
            if (hit) { out.real = true; out.url = art(hit) || out.url; }
            else if (!out.url && list[0]) out.url = '';
        };
        try {
            const d = await jsonp(`https://itunes.apple.com/search?term=${q}&entity=song&limit=8`);
            reached = true;
            take(d?.results || [], r => r.trackName, r => r.artistName, r => r.artworkUrl100?.replace('100x100bb', '600x600bb'));
        } catch { /* try the next one */ }
        if (!out.real) {
            try {
                const d = await jsonp(`https://api.deezer.com/search?q=${q}&limit=8&output=jsonp`);
                reached = true;
                take(d?.data || [], r => r.title, r => r.artist?.name, r => r.album?.cover_xl || r.album?.cover_big);
            } catch { /* nothing found */ }
        }
        // no internet / search blocked: don't call the song made up, and try again next time
        if (!reached) { out.real = true; delete artMem[key]; return out; }
        s.art[key] = out; saveSettingsDebounced();
        return out;
    })();
    return artMem[key];
}
function loadAlbumArt(root = document) {
    root.querySelectorAll('[data-pui-song]').forEach(async el => {
        if (el.dataset.puiArt) return;
        el.dataset.puiArt = '1';
        let [title, artist, ownerName] = el.dataset.puiSong.split('|');
        let found = await findArt(title, artist || '');
        // a made-up song (not found anywhere) becomes one of the owner's playlist songs
        if (!found.real) {
            const owner = findPerson(ownerName || '');
            const pick = playlist(owner).length ? pickSong(owner, title, artist) : null;
            if (pick && slug(pick.title) !== slug(title)) {
                const info = el.nextElementSibling;
                if (info?.children?.[0]) info.children[0].textContent = pick.title;
                if (info?.children?.[1]) info.children[1].textContent = pick.artist || '';
                found = await findArt(pick.title, pick.artist || '');
            }
        }
        if (found.url) { el.style.background = `url("${found.url}") center/cover no-repeat`; el.innerHTML = ''; }
    });
}
function refreshMounts() {
    document.querySelectorAll('.mes_text [class*="pui-mount"]').forEach(el => { el.dataset.puiDone = ''; });
    // re-render message blocks so placeholders come back from the raw text
    const ctx = getContext();
    document.querySelectorAll('#chat .mes').forEach(m => {
        const id = Number(m.getAttribute('mesid'));
        if (m.querySelector('[class*="pui-mount"]') && ctx.chat?.[id]) { try { ctx.updateMessageBlock(id, ctx.chat[id]); } catch { /* */ } }
    });
    fillMounts();
}

/* ======================================================================
   Static regex scripts (SMS, groups, rescue, placeholders)
   ====================================================================== */

function script(name, findRegex, replaceString) {
    return {
        id: `phoneui-${slug(name)}`, scriptName: TAG + name, findRegex, replaceString,
        trimStrings: [], placement: [1, 2], disabled: false, markdownOnly: true, promptOnly: false,
        runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null,
    };
}

const PFP_SPAN = (size, extra) => `<span class="pfp pfp-$1" style="display:block;width:${size}px;height:${size}px;border-radius:50%;${extra}background:#3a3a3c center/cover no-repeat;"></span>`;
const PHONE_OPEN = `<div style="max-width:420px;background:#000;color:#f2f2f7;border:1px solid #2c2c2e;border-radius:14px;margin:8px auto;${FONT}overflow:hidden;">`;
const HEADER_OPEN = '<div style="background:#1c1c1e;padding:10px 12px;font-size:15px;line-height:20px;text-align:center;border-bottom:1px solid #2c2c2e;">';
const BUBBLE_IN = 'background:#2c2c2e;border-radius:16px;padding:7px 12px;width:fit-content;font-size:14px;line-height:19px;';
const BUBBLE_OUT = 'background:#0a84ff;border-radius:16px;padding:7px 12px;margin:0 0 6px auto;max-width:75%;width:fit-content;font-size:14px;line-height:19px;';
const RESCUE_TIME = '(?: · |: | - )(?:Today|Yesterday|Hoje|Ontem|\\d{1,2}:\\d{2})[^\\n]*';
const ARG = n => `<span class="pui-arg" style="display:none;">$${n}</span>`;
const MOUNT = (type, args) => `<div class="pui-mount pui-${type}" style="display:none;">${args}</div>`;

function staticScripts() {
    return [
        script('SMS enviada (marcador)', String.raw`/(?<=^\[\[sms(?:[:| ][^\]\n]*)?\]\]\n(?:(?!\[\[\/sms\]\])[^\n]*\n)*?)^>> ?(?=[^\n]*\n(?:(?!\[\[\/sms\]\])[^\n]*\n)*?\[\[\/sms\]\]$)/gmi`, '⇢ '),
        script('SMS remetente (marcador)', String.raw`/(?<=^\[\[sms(?:[:| ][^\]\n]*)?\]\]\n(?:(?!\[\[\/sms\]\])[^\n]*\n)*?)^@(?=[^\n]*\n(?:(?!\[\[\/sms\]\])[^\n]*\n)*?\[\[\/sms\]\]$)/gmi`, '＠'),
        script('SMS bloqueio (marcador)', String.raw`/(?<=^\[\[sms(?:[:| ][^\]\n]*)?\]\]\n(?:(?!\[\[\/sms\]\])[^\n]*\n)*?[^\n]*?)\[\[(?=\s*(?:un)?block\s*:[^\n]*\n(?:(?!\[\[\/sms\]\])[^\n]*\n)*?\[\[\/sms\]\]$)/gmi`, '[[⛔'),
        script('SMS', String.raw`/^\[\[sms(?:[:| ]([^\]\n]*))?\]\]\n((?:(?!\[\[\/sms\]\])[^\n]*\n)*?)\[\[\/sms\]\]$/gmi`,
            MOUNT('sms', ARG(1) + '<span class="pui-arg" style="display:none;white-space:pre;">$2</span>')),
        script('SMS início (contato salvo)', String.raw`/^\[\[sms:([^|\]]+)\|([^|\]]+)\|([^|\]]+)(?:\|[^\]]*)?\]\]$/gmi`,
            `${PHONE_OPEN}\n${HEADER_OPEN}${PFP_SPAN(44, 'margin:0 auto 6px auto;')}<b>$2</b><br><span style="color:#8e8e93;font-size:12px;">$3</span></div>\n<div style="padding:12px;">`),
        script('SMS início', String.raw`/^\[\[sms:([^|\]]+)\|([^\]]+)\]\]$/gmi`,
            `${PHONE_OPEN}\n${HEADER_OPEN}${PFP_SPAN(44, 'margin:0 auto 6px auto;')}<b>$1</b><br><span style="color:#8e8e93;font-size:12px;">$2</span></div>\n<div style="padding:12px;">`),
        script('Grupo início', String.raw`/^\[\[(?:grupo|group|gc):([^|\]]+)\|([^\]]+)\]\]$/gmi`,
            `${PHONE_OPEN}\n${HEADER_OPEN}<b>$1</b><br><span style="color:#8e8e93;font-size:12px;">$2</span></div>\n<div style="padding:12px;">`),
        script('Mensagem recebida', '/^(?:<<|::) ?(.+)$/gm', `<div style="${BUBBLE_IN}margin:0 0 6px 0;max-width:75%;">$1</div>`),
        script('Mensagem de alguém no grupo', '/^@([^:\\n]+): ?(.+)$/gm',
            `<div style="display:flex;align-items:flex-end;gap:6px;margin:0 0 8px 0;">${PFP_SPAN(28, 'flex-shrink:0;')}<div style="max-width:75%;"><div style="font-size:11px;line-height:14px;color:#8e8e93;margin:0 0 2px 10px;">$1</div><div style="${BUBBLE_IN}">$2</div></div></div>`),
        script('Mensagem enviada', '/^>> ?(.+)$/gm', `<div style="${BUBBLE_OUT}">$1</div>`),
        script('Fim SMS/Grupo', String.raw`/^\[\[\/(?:sms|grupo|group|gc)\]\]$/gmi`,
            '<div style="color:#8e8e93;font-size:11px;text-align:right;">Delivered</div>\n</div>\n</div>'),
        script('Resgate linhas',
            `/(?<=^(?:[^\\n·:<>\\[]{1,40}${RESCUE_TIME}|[^\\n]*<!--smsr-->)\\n(?:(?!Delivered$)[^\\n]*\\n)*)(?!Delivered$)(?!<)([^\\n]+)$(?=(?:\\n(?!Delivered$)[^\\n]*)*\\nDelivered$)/gm`,
            `<div style="${BUBBLE_IN}margin:0 0 6px 0;max-width:75%;">$1</div>`),
        script('Resgate cabeçalho',
            `/^([^\\n·:<>\\[]{1,40})(${RESCUE_TIME})$(?=(?:\\n(?!Delivered$)[^\\n]*)*\\nDelivered$)/gm`,
            `${PHONE_OPEN}${HEADER_OPEN}${PFP_SPAN(44, 'margin:0 auto 6px auto;')}<b>$1</b><br><span style="color:#8e8e93;font-size:12px;">$2</span></div><div style="padding:12px;"><!--smsr-->`),
        script('Resgate fim', '/(?<=<\\/div>|<!--smsr-->)\\nDelivered$/gm',
            '\n<div style="color:#8e8e93;font-size:11px;text-align:right;">Delivered</div></div></div>'),
        script('Tela de bloqueio', String.raw`/^\[\[lock:([^|\]]+)\|([^|\]]*)\|([^\]]*)\]\]\n((?:(?!\[\[\/lock\]\])[^\n]*\n)*?)\[\[\/lock\]\]$/gmi`,
            MOUNT('lock', ARG(1) + ARG(2) + ARG(3) + '<span class="pui-arg" style="display:none;white-space:pre;">$4</span>')),
        script('App de namoro', String.raw`/\[\[\s*(?:date|dating|tinder)\s*:\s*([^|\]]+)(?:\|([^|\]]*))?(?:\|([^|\]]*))?(?:\|([^\]]*))?\]\]/gi`,
            MOUNT('date', ARG(1) + ARG(2) + ARG(3) + ARG(4))),
        script('Ligação', String.raw`/\[\[\s*call\s*:\s*([^|\]]+?)\s*(?:\|\s*([^|\]]*?)\s*)?(?:\|\s*([^\]]*?)\s*)?\]\]/gi`,
            MOUNT('call', ARG(1) + ARG(2) + ARG(3))),
        script('Bloqueio', String.raw`/\[\[\s*(un)?block\s*:\s*([^|\]]+?)\s*(?:\|\s*([^\]]+?)\s*)?\]\]/gi`,
            MOUNT('block', ARG(1) + ARG(2) + ARG(3))),
        script('Match', String.raw`/\[\[\s*match\s*:\s*([^|\]]+)(?:\|([^\]]*))?\]\]/gi`,
            MOUNT('match', ARG(1) + ARG(2))),
        script('Post no X', String.raw`/\[\[x:([^|\]]+)\|([^|\]]*)\|([^|\]]+)(?:\|([^\]]*))?\]\]/gi`,
            MOUNT('x', ARG(1) + ARG(2) + ARG(3) + ARG(4))),
        script('Post no insta', String.raw`/\[\[post:([^|\]]+)\|([^|\]]*)(?:\|([^\]]*))?\]\]/gi`,
            MOUNT('post', ARG(1) + ARG(2) + ARG(3))),
        script('Story', String.raw`/\[\[story:([^|\]]+)(?:\|([^\]]*))?\]\]/gi`,
            MOUNT('story', ARG(1) + ARG(2))),
        script('Perfil do insta', String.raw`/\[\[ig:([^\]]+)\]\]/gi`,
            MOUNT('ig', ARG(1))),
    ];
}

/* ======================================================================
   Apply: regex, css, prompt
   ====================================================================== */

function syncRegex() {
    const others = (extension_settings.regex || []).filter(r => !String(r.scriptName || '').startsWith(TAG));
    extension_settings.regex = [...others, ...staticScripts()];
}

function syncCss() {
    let style = document.getElementById('phone-ui-pfp-style');
    if (!style) { style = document.createElement('style'); style.id = 'phone-ui-pfp-style'; document.head.appendChild(style); }
    const rules = [];
    for (const p of activePeople()) {
        if (!p.pfp) continue;
        const handles = [p.ig?.enabled && p.ig.user, p.x?.enabled && p.x.user].filter(Boolean);
        for (const n of [p.name, ...(p.aliases || []), ...handles].filter(n => n && !n.includes('{{'))) rules.push([n, p.pfp]);
    }
    rules.sort((a, b) => a[0].length - b[0].length);
    style.textContent = rules.map(([n, src]) => `.mes_text [class*="pfp-${n.replace(/["\\]/g, '')}" i] { background-image: url("${src.replace(/"/g, '%22')}") !important; }`).join('\n');
}

function buildInstructions() {
    const people = activePeople();
    const lines = [];
    for (const p of people) {
        const bits = [];
        if (p.ig?.enabled) bits.push(`Instagram @${p.ig.user} (${p.ig.followers} followers)`);
        const pl = playlist(p);
        if (pl.length) bits.push(`playlist: ${pl.map(x => x.artist ? `${x.title} — ${x.artist}` : x.title).join('; ')}`);
        if (p.x?.enabled) bits.push(xHandleUnset(p)
            ? `X account with no handle chosen yet (display name "${p.x.display || p.name}", ${p.x.followers} followers): in their first X post write [[x:${p.name}@handle|...]] with a handle you invent that fits who they are (not just their name)`
            : `X @${p.x.user}, display name "${p.x.display}" (${p.x.followers} followers)`);
        if (p.dating?.enabled) {
            const d = p.dating;
            const info = [d.age && `age ${d.age}`, d.dist, d.job, d.bio && `bio "${String(d.bio).split('\n').join(' / ')}"`].filter(Boolean).join(', ');
            const missing = [!d.age && 'age', !d.dist && 'distance', !d.bio && 'bio'].filter(Boolean);
            const dpics = (p.photos || []).filter(ph => ph.src && photoUse(ph) === 'dating' && String(ph.desc || '').trim()).slice(0, 5).map(ph => ph.desc.trim());
            bits.push(`has a dating app profile${info ? ` (${info})` : ''}${dpics.length ? `, profile photos: ${dpics.join(' / ')}` : ''}${missing.length ? `; ${missing.join(', ')} not set yet: invent ${missing.length > 1 ? 'them' : 'it'} in the tag the first time, fitting who they are` : ''}`);
        }
        if (!bits.length) continue;
        lines.push(`- ${p.name}: ${bits.join('; ')}. Use "${p.name}" in the tags; the app fills in the right handle and picture.`);
    }
    const contactLines = people.filter(p => (p.contacts || []).some(c => c.who && c.as))
        .map(p => `- In ${p.name}'s phone: ${p.contacts.filter(c => c.who && c.as).map(c => `${c.who} is saved as "${c.as}"`).join(', ')}`);
    const blockLines = currentBlocks().map(b => `- ${b.who} has blocked ${b.target}: ${b.target}'s texts and calls do not reach ${b.who} (they show as Not Delivered on ${b.target}'s phone)`);
    let profiles = '';
    for (const p of people.filter(x => x.ig?.enabled)) {
        const ig = p.ig;
        const { feed, added } = profileFeed(p);
        profiles += `[[ig:${p.name}]] — @${ig.user}, display name ${ig.display || p.name}. ${parseCount(ig.posts) + added} posts, ${ig.followers} followers, ${ig.following} following.`;
        if (ig.bio) profiles += ` Bio: ${String(ig.bio).split('\n').join(' / ')}.`;
        if ((ig.highlights || []).length) profiles += ` Highlights: ${ig.highlights.join(', ')}.`;
        if (ig.note) profiles += ` ${ig.note}`;
        if (feed.length) profiles += ' Grid, newest first:\n' + feed.slice(0, 9).map((x, i) => `${i + 1}. ${x.desc || 'Photo.'}`).join('\n');
        profiles += '\n\n';
    }
    // what has already been posted in this chat, with what each photo shows
    const { posts, stories, xs } = chatPosts();
    const seenIds = new Set(); const done = [];
    const addDone = (list, kind) => list.forEach(x => {
        if (seenIds.has(kind + x.id)) return; seenIds.add(kind + x.id);
        const ph = photoById(x.id)?.photo; const who = findPerson(x.name)?.name || x.name;
        const cap = ph && isPhotoDesc(x.rest, ph) ? '' : normCaption(x.rest);
        done.push(`- ${who}'s ${kind}${cap ? ` "${cap}"` : ''}: the photo shows ${ph?.desc || 'a photo'}`);
    });
    addDone(posts, 'Instagram post'); addDone(stories, 'story'); addDone(xs, 'X post');
    const next = [];
    for (const p of people) {
        const post = pending.post[slug(p.name)] && photoById(pending.post[slug(p.name)])?.photo;
        const story = pending.story[slug(p.name)] && photoById(pending.story[slug(p.name)])?.photo;
        if (post) next.push(`- ${p.name}'s next NEW Instagram post: ${post.desc || 'a new photo'}`);
        if (story) next.push(`- ${p.name}'s next NEW story: ${story.desc || 'a new photo'}`);
    }
    return `<phone_ui>
Whenever a character reads, sends or shows something on a phone or computer, show it with the matching tag below, placed where it happens in the narration. Never write HTML for any of these. Never mention the tags in the narration. Do not write posts or messages for {{user}}'s character unless {{user}} already provided them. Text inside posts and messages follows the writing style of whoever wrote it.

TEXT MESSAGES:
[[sms 23:41]]
@Simon: you up?
@Jin: yeah
[[/sms]]
One line per text, each starting with @ and the real name of whoever sent it, always with the @. Never use >> or ::. The app draws the phone of the character whose scene it is: in your responses that is {{char}}'s phone, so {{char}}'s texts appear as sent and the others as received.
Only when a single person texts, put who receives it after "sms:", like [[sms:Jin|23:41]] with only @Simon lines.

GROUP CHATS:
[[grupo:Group name|4 members]]
@Name: message from that member
>> message sent by the phone owner
[[/grupo]]
One message per line, no blank lines inside the block, one blank line before and after it.

X POST (one line): [[x:Name|time|post text|stats]]
Example: [[x:Gaz|2m|morning run done. legs gone.|14 likes, 2 reposts, 1 reply, 300 views, 1 bookmark]]
Stats are optional; leave them out unless the numbers matter to the story.

INSTAGRAM PHOTO POST (one line): [[post:Name|caption|stats]]
Example: [[post:Julia|soho never sleeps|212 likes, 9 comments]]
INSTAGRAM STORY (one line): [[story:Name|text on the story]]
The app attaches the photo itself. The caption or story text is what the person typed when posting: short, in their own voice, usually not describing the picture. Never copy a photo description into a caption or story text; leave the story text empty if they would not write anything.
To show an existing post again (someone opens it, scrolls past it), repeat its tag with the same caption; the app keeps the same photo.
If no photo listed below for that person fits what they would post right now (or none is listed), describe the picture in a last field starting with photo: — [[post:Julia|soho never sleeps|photo: blurry selfie at the bar, red neon behind her]], [[story:Jin|lol|photo: her feet on the dashboard, rain on the windscreen]], [[x:Jin|2m|the ceiling fan is judging me|photo: ceiling fan, blue phone light]]. Keep it to one short line of what is visible.

PHONE LOCK SCREEN (when someone looks at or lights up a locked phone):
[[lock:Phone owner|07:52|Monday, 25 November]]
♪ Song title — Artist
! Julia: you up?
! Instagram: sarahjenkins liked your photo
[[/lock]]
The ♪ line is a REAL, existing song by a real artist (one you are sure exists, e.g. the artist's well-known songs); never make up a title. If that person has a playlist listed under Accounts, prefer songs from it, but any real song fits.
The ♪ line (music playing) and the ! lines (notifications, "Source: text") are optional. A source can be a person's name or an app (Instagram, X, Messages, WhatsApp, Spotify, Mail, Phone, Missed call, Calendar, Discord). No blank lines inside the block.

DATING APP (one line each), only for people listed below as having a dating app profile.
A profile someone is swiping on: [[date:Sarah]] (the app fills in her saved age, photos and bio).
If that person's profile says something is not set yet, write the full tag once, inventing what is missing: [[date:Sarah|27|3 km away|bio written by her, in her own voice]]. The app saves it, so later [[date:Sarah]] is enough.
A match: [[match:Jin|Simon]] (phone owner first, then the person they matched with).
Use the real character names, never the words Name, Phone owner or Other person.

PHONE CALLS (one line, shown on the phone of the character whose scene it is): [[call:Jin|missed|2]] = 2 missed calls from Jin; [[call:Jin|incoming]] = Jin is calling right now; [[call:Jin|outgoing]] = calling Jin; [[call:Jin|ended|4:12]] = call with Jin ended after 4:12.

BLOCKING (one line): [[block:Jin|Simon]] = Jin blocks Simon's number; [[unblock:Jin|Simon]] = she unblocks him. A blocked person's texts and calls never reach the one who blocked them: on the blocked person's phone their new texts show as Not Delivered, and the other person gets no notification at all.

INSTAGRAM PROFILE: [[ig:Name]] alone on its own line. Only refer to what the profile contains, as described below.

Accounts (each person uses different handles on Instagram and X; never swap them):
${lines.join('\n')}
${contactLines.length ? `\nContacts saved in each phone (only for that phone's owner):\n${contactLines.join('\n')}\n` : ''}${blockLines.length ? `\nBlocked right now:\n${blockLines.join('\n')}\n` : ''}
${profiles}${done.length ? `Already posted in this chat (when anyone looks at these, describe exactly these photos):\n${done.join('\n')}\n\n` : ''}${next.length ? `Photos for NEW posts only (use one only if that person makes a new post or story in this response; never use these to describe posts already made above):\n${next.join('\n')}\n` : ''}</phone_ui>`;
}

const REMINDER = `<phone_reminder>
Phone content in this response must use the tags, never HTML and never plain lines: [[sms time]] / @Sender: message / [[/sms]], [[grupo:...]] / @Name: / [[/grupo]], [[x:Name|time|text|stats]], [[post:Name|caption|stats]], [[story:Name|text]], [[ig:Name]], [[lock:Owner|time|date]] ... [[/lock]], [[date:Name]], [[match:Owner|Name]], [[block:Who|Target]], [[call:Name|missed/incoming/outgoing/ended]]. No blank lines inside message blocks.
</phone_reminder>`;

function syncPrompt() {
    const s = S();
    setExtensionPrompt('phone_ui_instructions', s.injectInstructions ? buildInstructions() : '', extension_prompt_types.IN_CHAT, Number(s.instructionsDepth) || 4, false, extension_prompt_roles.SYSTEM);
    setExtensionPrompt('phone_ui_reminder', s.injectReminder ? REMINDER : '', extension_prompt_types.IN_CHAT, Number(s.reminderDepth) || 1, false, extension_prompt_roles.SYSTEM);
}

async function applyAll(reload = true) {
    syncRegex(); syncCss(); syncPrompt();
    saveSettingsDebounced();
    if (reload) {
        const ctx = getContext();
        if (ctx.chatId) await ctx.reloadCurrentChat();
        toastr.success('Phone UI atualizado');
    }
}

/* ======================================================================
   Image upload
   ====================================================================== */

function pickFiles(multiple) {
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = 'image/*'; input.multiple = !!multiple;
        input.onchange = () => resolve([...(input.files || [])]);
        input.click();
    });
}
function resizeToBase64(file, maxSide) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(img.src);
            resolve(canvas.toDataURL('image/jpeg', 0.88).split(',')[1]);
        };
        img.onerror = reject;
        img.src = URL.createObjectURL(file);
    });
}
/* ---------- reading photos with the model (SillyTavern's Image Captioning) ---------- */
const descPrompt = name => `This photo was posted by ${name || 'the person'}. Describe it in ONE short sentence of at most 20 words, in English. If a person is in it, they are ${name || 'the poster'}: start with "${name || 'They'}," and say what they wear, what they are doing and where (e.g. "${name || 'Sarah'}, in an oversized white t-shirt, taking a mirror selfie by the dining table."). If nobody is in it, just say what is shown. No mood, no lighting, no "young woman", no hair or body descriptions, no tattoos.`;
async function photoDataUrl(src) {
    let res = null;
    try { res = await fetch(src); } catch { /* try through the proxy */ }
    if ((!res || !res.ok) && /^https?:/i.test(src)) res = await fetch('/proxy/' + src);
    if (!res || !res.ok) throw new Error('não consegui abrir a imagem');
    const blob = await res.blob();
    return await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(blob); });
}
let captionWarned = false;
async function describePhoto(ph, name) {
    const { getMultimodalCaption } = await import('../../shared.js');
    const data = await photoDataUrl(ph.src);
    const text = String(await getMultimodalCaption(data, descPrompt(name)) || '').trim().replace(/^["']|["']$/g, '');
    if (text) ph.desc = text;
    return text;
}
async function describeMany(list, name) {
    let n = 0;
    const perMin = Math.max(1, Number(S().descPerMinute) || 2);
    const max = Math.max(1, Number(S().descMax) || 10);
    if (list.length > max) { toastr.info(`Vou descrever só ${max} agora (limite por vez). Clique de novo depois pras outras.`, '', { timeOut: 8000 }); list = list.slice(0, max); }
    for (const [i, ph] of list.entries()) {
        // proxies often allow only a few requests per minute: space them out when describing many
        if (i > 0) { toastr.info(`Foto ${i + 1} de ${list.length}...`, '', { timeOut: 3000 }); await new Promise(r => setTimeout(r, Math.ceil(60000 / perMin) + 500)); }
        try { if (await describePhoto(ph, name)) n++; renderPeople(); changed(); }
        catch (e) {
            console.error('[PhoneUI] describe', e);
            if (!captionWarned) { captionWarned = true; toastr.warning(`Não consegui descrever: ${String(e?.message || e).slice(0, 300)}`, 'Image Captioning', { timeOut: 15000 }); }
            break;
        }
    }
    if (n) toastr.success(`${n} foto(s) descrita(s)`);
    captionWarned = false;
}
// vertical 9:16-ish pictures are stories, the rest posts
function autoUse(src) {
    return new Promise(ok => {
        const im = new Image();
        im.onload = () => ok(im.naturalHeight / Math.max(1, im.naturalWidth) >= 1.6 ? 'story' : 'post');
        im.onerror = () => ok('any');
        im.src = src;
    });
}

/* ---------- Pinterest board import (board RSS through SillyTavern's CORS proxy) ---------- */
function boardRss(url) {
    const m = String(url || '').trim().match(/pinterest\.[a-z.]+\/([^/?#\s]+)\/([^/?#\s]+)/i);
    if (!m || /^(pin|search|ideas)$/i.test(m[1])) return null;
    return `https://www.pinterest.com/${m[1]}/${m[2].replace(/\.rss$/i, '')}.rss`;
}
async function pinterestImages(boardUrl) {
    const rss = boardRss(boardUrl);
    if (!rss) throw new Error('link');
    const res = await fetch('/proxy/' + rss);
    if (res.status === 404 && (await res.clone().text()).includes('CORS proxy is disabled')) throw new Error('proxy');
    if (!res.ok) throw new Error('board');
    const xml = new DOMParser().parseFromString(await res.text(), 'text/xml');
    const urls = [];
    xml.querySelectorAll('item').forEach(it => {
        const html = it.querySelector('description')?.textContent || '';
        const m = html.match(/https:\/\/i\.pinimg\.com\/[^"'\s]+?\.(?:jpe?g|png|webp)/i);
        if (m) urls.push(m[0].replace(/\/\d+x\//, '/736x/'));
    });
    return [...new Set(urls)];
}
async function addPhotoFromUrl(person, url) {
    const res = await fetch('/proxy/' + url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const path = await uploadFile(new File([blob], 'pin.jpg', { type: blob.type || 'image/jpeg' }), 1080);
    if (!path) return null;
    const ph = { id: newId(), src: path, desc: '', use: await autoUse(path) };
    person.photos.push(ph);
    return ph;
}

async function uploadFile(file, maxSide) {
    try {
        const image = await resizeToBase64(file, maxSide);
        const res = await fetch('/api/images/upload', {
            method: 'POST', headers: getRequestHeaders(),
            body: JSON.stringify({ image, format: 'jpg', ch_name: UPLOAD_FOLDER, filename: `${Date.now()}${Math.floor(Math.random() * 1000)}` }),
        });
        if (!res.ok) throw new Error(await res.text());
        const { path } = await res.json();
        const p = path.startsWith('/') ? path : '/' + path;
        return p.split('/').map(encodeURIComponent).join('/');
    } catch (e) {
        console.error('[PhoneUI] upload failed', e);
        toastr.error('Não consegui subir a imagem');
        return null;
    }
}

/* ======================================================================
   Settings UI
   ====================================================================== */

function renderPeople() {
    const list = $('#phone_ui_people').empty();
    S().people.forEach((person, idx) => {
        const card = $(`
<div class="pui-person">
  <div class="pui-row">
    <div class="pui-pfp" title="Trocar foto de perfil"></div>
    <div class="pui-fields">
      <input class="text_pole pui-name" placeholder="Nome (ex: Julia)">
      <input class="text_pole pui-aliases" placeholder="Outros nomes, separados por vírgula">
      <label class="pui-small pui-mine-row"><input type="checkbox" class="pui-on"> Ativa (desmarque pra tirar da história sem apagar)</label>
    </div>
    <div class="menu_button fa-solid fa-chevron-down pui-open" title="Abrir"></div>
    <div class="menu_button fa-solid fa-trash pui-del" title="Remover"></div>
  </div>
  <div class="pui-body" style="display:none;"></div>
</div>`);
        card.find('.pui-pfp').css('background-image', person.pfp ? `url("${person.pfp}")` : 'none').on('click', async () => {
            const [f] = await pickFiles(false); if (!f) return;
            const path = await uploadFile(f, 400);
            if (path) { person.pfp = path; renderPeople(); changed(); }
        });
        card.find('.pui-name').val(person.name).on('input', function () { person.name = this.value; changed(); });
        card.find('.pui-aliases').val((person.aliases || []).join(', ')).on('input', function () { person.aliases = this.value.split(',').map(x => x.trim()).filter(Boolean); changed(); });
        card.find('.pui-on').prop('checked', !person.off).on('change', function () { person.off = !this.checked; card.toggleClass('pui-person-off', !!person.off); changed(); });
        card.toggleClass('pui-person-off', !!person.off);
        card.find('.pui-del').on('click', () => { if (!confirm(`Remover ${person.name || 'essa pessoa'}?`)) return; S().people.splice(idx, 1); renderPeople(); changed(); });
        const body = card.find('.pui-body');
        const open = openCards.has(idx);
        if (open) { body.show().append(renderBody(person)); card.find('.pui-open').removeClass('fa-chevron-down').addClass('fa-chevron-up'); }
        card.find('.pui-open').on('click', () => { open ? openCards.delete(idx) : openCards.add(idx); renderPeople(); });
        list.append(card);
    });
}
const openCards = new Set();

function bindFields(box, obj, onChange) {
    box.find('[data-k]').each(function () {
        const k = this.dataset.k;
        if (this.type === 'checkbox') $(this).prop('checked', !!obj[k]).on('change', function () { obj[k] = this.checked; onChange(); });
        else $(this).val(obj[k] ?? '').on('input change', function () { obj[k] = this.value; onChange(); });
    });
}

function renderBody(person) {
    person.ig = person.ig || emptyIg(person.name, false);
    person.x = person.x || emptyX(person.name, false);
    person.photos = person.photos || [];
    ensureDating(person);
    const app = (cls, icon, title, on) => `
<div class="pui-app${on === false ? ' pui-off' : ''}">
  <div class="pui-app-head">${on === undefined ? '' : `<input type="checkbox" class="pui-${cls}-on" title="Essa pessoa tem esse app?">`}<i class="${icon}"></i><b>${title}</b>${on === undefined ? '' : `<span class="pui-small pui-app-state">${on ? 'tem' : 'não tem'}</span>`}</div>
  <div class="pui-${cls}"></div>
</div>`;
    const box = $(`
<div class="pui-igbox">
  ${app('phone', 'fa-solid fa-mobile-screen', 'Celular')}
  ${app('ig', 'fa-brands fa-instagram', 'Instagram', !!person.ig.enabled)}
  ${app('x', 'fa-brands fa-x-twitter', 'X / Twitter', !!person.x.enabled)}
  ${app('dt', 'fa-solid fa-heart', 'App de namoro', !!person.dating.enabled)}
</div>`);
    person.contacts = person.contacts || [];
    const cbox = $(`<div><div class="pui-small">Contatos salvos no celular de ${esc(person.name || 'quem')} (quem + como salvou). Quem não estiver aqui, o bot escolhe e fica salvo.</div><div class="pui-contacts"></div><div class="menu_button pui-addcontact"><i class="fa-solid fa-plus"></i> Contato</div></div>`);
    person.contacts.forEach((c, i) => {
        const row = $(`<div class="pui-row"><input class="text_pole" style="flex:1;min-width:0;" placeholder="quem (ex: Simon)"><input class="text_pole" style="flex:1;min-width:0;" placeholder="salvo como (ex: ❤)"><div class="menu_button fa-solid fa-trash" title="Remover"></div></div>`);
        row.find('input').eq(0).val(c.who || '').on('input', function () { c.who = this.value; changed(); });
        row.find('input').eq(1).val(c.as || '').on('input', function () { c.as = this.value; changed(); });
        row.find('.fa-trash').on('click', () => { person.contacts.splice(i, 1); renderPeople(); changed(); });
        cbox.find('.pui-contacts').append(row);
    });
    cbox.find('.pui-addcontact').on('click', () => { person.contacts.push({ who: '', as: '' }); renderPeople(); changed(); });
    box.find('.pui-phone').append(cbox);
    box.find('.pui-phone').append(`<div class="pui-small" style="margin-top:6px;"><b>Músicas</b> (Spotify da tela de bloqueio)</div>`);
    box.find('.pui-phone').append(`<textarea class="text_pole pui-playlist" rows="3" placeholder="Músicas que essa pessoa escuta (aparecem no Spotify da tela de bloqueio). Uma por linha: Música — Artista"></textarea>`);
    box.find('.pui-playlist').val(person.playlist || '').on('input', function () { person.playlist = this.value; changed(); });
    box.find('.pui-phone').append(`<div class="pui-row"><div class="menu_button pui-csv"><i class="fa-solid fa-file-import"></i> Importar playlist (CSV)</div><div class="pui-small">do exportify.app</div></div>`);
    box.find('.pui-csv').on('click', () => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = '.csv,text/csv';
        inp.onchange = async () => {
            const f = inp.files?.[0]; if (!f) return;
            const songs = songsFromCsv(await f.text());
            if (!songs.length) { toastr.warning('Não achei músicas nesse arquivo (precisa ter as colunas Track Name e Artist Name)'); return; }
            const have = new Set(String(person.playlist || '').split('\n').map(l => slug(l)).filter(Boolean));
            const add = songs.filter(x => !have.has(slug(x)));
            person.playlist = [String(person.playlist || '').trim(), ...add].filter(Boolean).join('\n');
            renderPeople(); changed();
            toastr.success(`${add.length} músicas adicionadas`);
        };
        inp.click();
    });
    box.find('.pui-phone').append(`<div class="pui-row"><div class="pui-wall" title="Wallpaper do celular"></div><div class="pui-small">Wallpaper da tela de bloqueio<br>(toque pra escolher)</div><div class="menu_button fa-solid fa-xmark pui-wall-del" title="Tirar wallpaper"></div></div>`);
    box.find('.pui-wall').css('background-image', person.wallpaper ? `url("${person.wallpaper}")` : 'none').on('click', async () => {
        const [f] = await pickFiles(false); if (!f) return;
        const path = await uploadFile(f, 1400);
        if (path) { person.wallpaper = path; renderPeople(); changed(); }
    });
    box.find('.pui-wall-del').on('click', () => { person.wallpaper = ''; renderPeople(); changed(); });
    box.find('.pui-ig-on').prop('checked', person.ig.enabled).on('change', function () { person.ig.enabled = this.checked; renderPeople(); changed(); });
    box.find('.pui-x-on').prop('checked', person.x.enabled).on('change', function () { person.x.enabled = this.checked; renderPeople(); changed(); });
    box.find('.pui-dt-on').prop('checked', person.dating.enabled).on('change', function () { person.dating.enabled = this.checked; renderPeople(); changed(); });
    if (person.ig.enabled) {
        const ig = $(`
<div>
  <div class="pui-grid2"><input class="text_pole" data-k="user" placeholder="@ do insta (sem @)"><input class="text_pole" data-k="display" placeholder="Nome exibido"></div>
  <textarea class="text_pole" data-k="bio" rows="3" placeholder="Bio (uma linha por linha)"></textarea>
  <div class="pui-grid3"><input class="text_pole" data-k="posts" placeholder="posts"><input class="text_pole" data-k="followers" placeholder="seguidores"><input class="text_pole" data-k="following" placeholder="seguindo"></div>
  <input class="text_pole pui-hl" placeholder="Destaques, separados por vírgula (opcional)">
  <div class="pui-grid2">
    <select class="text_pole" data-k="button"><option value="follow">Botão: Follow</option><option value="following">Botão: Following</option><option value="own">Botão: Edit profile</option></select>
    <input class="text_pole" data-k="note" placeholder="Nota pro bot (opcional)">
  </div>
  <div class="pui-small pui-tag">perfil: [[ig:${esc(person.name)}]] · post: [[post:${esc(person.name)}|legenda]] · story: [[story:${esc(person.name)}|texto]]</div>
</div>`);
        bindFields(ig, person.ig, changed);
        ig.find('.pui-hl').val((person.ig.highlights || []).join(', ')).on('input', function () { person.ig.highlights = this.value.split(',').map(x => x.trim()).filter(Boolean); changed(); });
        box.find('.pui-ig').append(ig);
    }
    if (person.x.enabled) {
        const x = $(`
<div>
  <div class="pui-small">Deixe o @ vazio pro bot inventar um que combine (fica salvo aqui depois).</div>
  <div class="pui-grid3"><input class="text_pole" data-k="user" placeholder="@ (vazio = bot escolhe)"><input class="text_pole" data-k="display" placeholder="Nome exibido"><input class="text_pole" data-k="followers" placeholder="seguidores"></div>
  <div class="pui-small pui-tag">post: [[x:${esc(person.name)}|2m|texto]]</div>
</div>`);
        bindFields(x, person.x, changed);
        box.find('.pui-x').append(x);
    }
    if (person.dating.enabled) {
        const d = person.dating;
        const dt = $(`
<div>
  <div class="pui-grid3"><input class="text_pole" data-k="age" placeholder="idade"><input class="text_pole" data-k="dist" placeholder="distância (ex: 3 km away)"><input class="text_pole" data-k="job" placeholder="trabalho (opcional)"></div>
  <textarea class="text_pole" data-k="bio" rows="2" placeholder="Bio do perfil"></textarea>
  <div class="pui-small">Fotos do perfil (até 5, a primeira é a principal). Toque numa foto pra trocar.</div>
  <div class="pui-dt-photos"></div>
  <div class="pui-small pui-tag">perfil: [[date:${esc(person.name)}]] · match: [[match:Dono do celular|${esc(person.name)}]]</div>
</div>`);
        bindFields(dt, d, changed);
        const strip = dt.find('.pui-dt-photos');
        d.photos.forEach((src, i) => {
            const t = $(`<div class="pui-dt-thumb"><div class="pui-dt-del fa-solid fa-xmark" title="Remover"></div></div>`).css('background-image', `url("${src}")`);
            t.on('click', async e => {
                if ($(e.target).hasClass('pui-dt-del')) { d.photos.splice(i, 1); renderPeople(); changed(); return; }
                const [f] = await pickFiles(false); if (!f) return;
                const path = await uploadFile(f, 1080);
                if (path) { d.photos[i] = path; renderPeople(); changed(); }
            });
            strip.append(t);
        });
        if (d.photos.length < 5) {
            const add = $('<div class="pui-dt-thumb pui-dt-add" title="Adicionar fotos"><i class="fa-solid fa-plus"></i></div>');
            add.on('click', async () => {
                const files = (await pickFiles(true)).slice(0, 5 - d.photos.length);
                for (const f of files) { const path = await uploadFile(f, 1080); if (path) d.photos.push(path); }
                if (files.length) { renderPeople(); changed(); }
            });
            strip.append(add);
        }
        box.find('.pui-dt').append(dt);
    }
    if (person.ig.enabled || person.x.enabled || person.dating?.enabled) {
        box.append($(`
<div class="pui-app">
  <div class="pui-app-head"><i class="fa-solid fa-images"></i><b>Fotos</b></div>
  <div class="pui-small"><b>Perfil</b>: já estava postada antes da história (aparece no grid). <b>Posts</b> / <b>Stories</b> / <b>Posts e stories</b>: fica guardada pra ser postada. <b>App de namoro</b>: aparece no perfil do app de namoro (o bot lê a descrição). Uma foto nunca sai duas vezes no mesmo chat.</div>
  <div class="pui-photos"></div>
  <div class="pui-row" style="flex-wrap:wrap;gap:6px;">
    <div class="menu_button pui-addphoto"><i class="fa-solid fa-plus"></i> Adicionar fotos</div>
    <div class="menu_button pui-pin"><i class="fa-brands fa-pinterest"></i> Importar do Pinterest</div>
    <div class="menu_button pui-descall"><i class="fa-solid fa-wand-magic-sparkles"></i> Descrever as sem descrição</div>
  </div>
</div>`));
    }
    const photos = box.find('.pui-photos');
    person.photos.forEach((ph, i) => {
        const row = $(`
<div class="pui-photo">
  <div class="pui-thumb" title="Trocar imagem"></div>
  <div class="pui-photo-main">
    <textarea class="text_pole" rows="2" placeholder="Descreva a foto pro bot (em inglês)"></textarea>
    <select class="text_pole pui-use"><option value="profile">Perfil (já postada)</option><option value="post">Posts</option><option value="story">Stories</option><option value="any">Posts e stories</option><option value="dating">App de namoro</option></select>
  </div>
  <div class="pui-photo-btns">
    <div class="menu_button fa-solid fa-wand-magic-sparkles pui-desc1" title="Descrever com IA"></div>
    <div class="menu_button fa-solid fa-arrow-up" title="Subir"></div>
    <div class="menu_button fa-solid fa-trash" title="Remover"></div>
  </div>
</div>`);
        row.find('.pui-thumb').css('background-image', ph.src ? `url("${ph.src}")` : 'none').on('click', async () => {
            const [f] = await pickFiles(false); if (!f) return;
            const path = await uploadFile(f, 1080);
            if (path) { ph.src = path; renderPeople(); changed(); }
        });
        row.find('textarea').val(ph.desc || '').on('input', function () { ph.desc = this.value; changed(); });
        row.find('.pui-use').val(photoUse(ph)).on('change', function () { ph.use = this.value; delete ph.posted; changed(); });
        row.find('.fa-arrow-up').on('click', () => { if (!i) return; [person.photos[i - 1], person.photos[i]] = [person.photos[i], person.photos[i - 1]]; renderPeople(); changed(); });
        row.find('.fa-trash').on('click', () => { person.photos.splice(i, 1); renderPeople(); changed(); });
        row.find('.pui-desc1').on('click', () => { toastr.info('Descrevendo...'); describeMany([ph], person.name); });
        photos.append(row);
    });
    box.find('.pui-addphoto').on('click', async () => {
        const files = await pickFiles(true);
        if (!files.length) return;
        toastr.info(`Subindo ${files.length} foto(s)...`);
        const added = [];
        for (const f of files) {
            const path = await uploadFile(f, 1080);
            if (path) { const ph = { id: newId(), src: path, desc: '', use: await autoUse(path) }; person.photos.push(ph); added.push(ph); }
        }
        renderPeople(); changed();
        if (added.length) { toastr.info('Descrevendo as fotos novas...'); describeMany(added, person.name); }
    });
    box.find('.pui-descall').on('click', () => {
        const list = person.photos.filter(p => p.src && !String(p.desc || '').trim());
        if (!list.length) { toastr.info('Todas as fotos já têm descrição'); return; }
        toastr.info(`Descrevendo ${list.length} foto(s)...`); describeMany(list, person.name);
    });
    box.find('.pui-pin').on('click', async () => {
        const url = prompt('Link da pasta (board) do Pinterest, ex: https://www.pinterest.com/seuuser/jin/');
        if (!url) return;
        let urls;
        try { urls = await pinterestImages(url); }
        catch (e) {
            const why = e.message === 'link' ? 'Esse link não é de uma pasta. Abra a pasta no Pinterest e copie o link dela (pinterest.com/usuario/nome-da-pasta).'
                : e.message === 'proxy' ? 'Falta ligar o proxy do SillyTavern: no config.yaml troque enableCorsProxy: false por true e reinicie o ST.'
                : 'O Pinterest não liberou essa pasta. Ela precisa ser pública.';
            toastr.warning(why, '', { timeOut: 10000 }); return;
        }
        const have = new Set(person.photos.map(p => p.pin).filter(Boolean));
        const fresh = urls.filter(u => !have.has(u));
        if (!fresh.length) { toastr.info('Nenhuma foto nova nessa pasta'); return; }
        toastr.info(`Baixando ${fresh.length} foto(s) do Pinterest...`);
        const added = [];
        for (const u of fresh) { const ph = await addPhotoFromUrl(person, u).catch(() => null); if (ph) { ph.pin = u; added.push(ph); } }
        renderPeople(); changed();
        toastr.success(`${added.length} foto(s) importada(s)`);
        if (added.length) { toastr.info('Descrevendo...'); describeMany(added, person.name); }
    });
    return box;
}

function changed() {
    $('#phone_ui_apply').addClass('pui-dirty');
    syncCss(); syncPrompt();
    saveSettingsDebounced();
}

function settingsHtml() {
    return `
<div id="phone_ui_settings" class="inline-drawer">
  <div class="inline-drawer-toggle inline-drawer-header">
    <b>📱 Phone UI <span class="pui-small" id="phone_ui_ver"></span></b>
    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
  </div>
  <div class="inline-drawer-content">
    <label class="checkbox_label"><input type="checkbox" id="phone_ui_inject"> Mandar as instruções de celular pro bot</label>
    <label class="checkbox_label"><input type="checkbox" id="phone_ui_remind"> Mandar o lembrete no fim do prompt</label>
    <hr>
    <b>Proteção da sua personagem</b>
    <div class="pui-small">Quando o bot escreve o que a sua personagem faz, fala ou pensa (ex: "Jin smiled", "she asked", "…," Jin said), a extensão age. "Cortar a resposta ali" termina a resposta antes desse ponto, porque o que vem depois costuma ser reação ao que o bot inventou. Dá pra desfazer tocando no aviso. Menções a ela ficam ("he looked at Jin"). Sem IA. Usa o nome da sua persona.</div>
    <select class="text_pole" id="phone_ui_guard"><option value="stop">Cortar a resposta ali (o resto dependia dela)</option><option value="cut">Tirar só as frases dela</option><option value="warn">Só avisar</option><option value="off">Desligada</option></select>
    <div class="pui-grid2 pui-small">
      <label>Profundidade das instruções <input type="number" min="0" max="50" class="text_pole" id="phone_ui_idepth"></label>
      <label>Profundidade do lembrete <input type="number" min="0" max="50" class="text_pole" id="phone_ui_rdepth"></label>
    </div>
    <hr>
    <b>Leitura de fotos (IA)</b>
    <div class="pui-small">Cada foto descrita gasta uma requisição, igual a uma mensagem. As mensagens do chat contam pro mesmo limite da proxy, então deixe uma folga.</div>
    <div class="pui-grid2 pui-small">
      <label>Fotos por minuto <input type="number" min="1" max="30" class="text_pole" id="phone_ui_rpm"></label>
      <label>Máximo por vez <input type="number" min="1" max="200" class="text_pole" id="phone_ui_maxdesc"></label>
    </div>
    <hr>
    <b>Ícones dos apps</b>
    <div class="pui-small">Toque pra escolher o ícone de cada app (aparece nas notificações da tela de bloqueio e no player). Sem ícone, usa um desenho simples.</div>
    <div id="phone_ui_icons" class="pui-icons"></div>
    <hr>
    <div class="pui-small">Toque na bolinha pra trocar a foto de perfil e na setinha pra abrir os apps de cada pessoa (celular, Instagram, X, app de namoro) e marcar quais ela tem.</div>
    <div id="phone_ui_people"></div>
    <div class="pui-row">
      <div class="menu_button" id="phone_ui_add"><i class="fa-solid fa-user-plus"></i> Adicionar pessoa</div>
      <div class="menu_button" id="phone_ui_apply"><i class="fa-solid fa-check"></i> Aplicar e recarregar chat</div>
    </div>
    <div class="pui-row">
      <div class="menu_button" id="phone_ui_import"><i class="fa-solid fa-file-import"></i> Importar</div>
      <div class="menu_button" id="phone_ui_export"><i class="fa-solid fa-file-export"></i> Exportar</div>
    </div>
  </div>
</div>`;
}

function bindSettings() {
    const s = S();
    $('#phone_ui_inject').prop('checked', s.injectInstructions).on('change', function () { s.injectInstructions = this.checked; changed(); });
    $('#phone_ui_remind').prop('checked', s.injectReminder).on('change', function () { s.injectReminder = this.checked; changed(); });
    $('#phone_ui_guard').val(s.guard ?? 'stop').on('change', function () { s.guard = this.value; saveSettingsDebounced(); });
    $('#phone_ui_idepth').val(s.instructionsDepth).on('input', function () { s.instructionsDepth = Number(this.value); changed(); });
    $('#phone_ui_rdepth').val(s.reminderDepth).on('input', function () { s.reminderDepth = Number(this.value); changed(); });
    $('#phone_ui_rpm').val(s.descPerMinute ?? 2).on('input', function () { s.descPerMinute = Math.max(1, Number(this.value) || 1); saveSettingsDebounced(); });
    $('#phone_ui_maxdesc').val(s.descMax ?? 10).on('input', function () { s.descMax = Math.max(1, Number(this.value) || 1); saveSettingsDebounced(); });
    $('#phone_ui_add').on('click', () => {
        s.people.push({ name: '', aliases: [], pfp: '', ig: emptyIg('', false), x: emptyX('', false), dating: emptyDating(false), photos: [] });
        openCards.add(s.people.length - 1);
        renderPeople(); changed();
    });
    $('#phone_ui_apply').on('click', async () => { $('#phone_ui_apply').removeClass('pui-dirty'); await applyAll(true); });
    $('#phone_ui_export').on('click', () => {
        const blob = new Blob([JSON.stringify({ phone_ui: 2, people: s.people }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'phone-ui-dados.json'; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#phone_ui_import').on('click', () => {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = '.json,application/json';
        input.onchange = async () => {
            const f = input.files?.[0]; if (!f) return;
            try {
                const data = JSON.parse(await f.text());
                const people = Array.isArray(data) ? data : data.people;
                if (!Array.isArray(people)) throw new Error('formato inválido');
                const replace = !s.people.length || confirm('Substituir as pessoas atuais pelas do arquivo?\n\nOK = substituir\nCancelar = juntar (quem tiver o mesmo nome é atualizado)');
                const incoming = people.map(migratePerson);
                if (replace) s.people = incoming;
                else for (const p of incoming) {
                    const i = s.people.findIndex(x => slug(x.name) === slug(p.name));
                    if (i >= 0) s.people[i] = p; else s.people.push(p);
                }
                renderPeople(); await applyAll(true);
                toastr.success(`${incoming.length} pessoa(s) importada(s)`);
            } catch (e) { console.error(e); toastr.error('Arquivo inválido'); }
        };
        input.click();
    });
    renderPeople();
    renderIcons();
}

const ICON_LIST = [['instagram', 'Instagram'], ['x', 'X'], ['spotify', 'Spotify'], ['messages', 'Mensagens'], ['whatsapp', 'WhatsApp'], ['phone', 'Telefone'], ['mail', 'Mail'], ['gmail', 'Gmail'], ['discord', 'Discord'], ['tinder', 'Tinder'], ['calendar', 'Calendário']];
function renderIcons() {
    const s = S(); s.icons = s.icons || {};
    const box = $('#phone_ui_icons').empty();
    for (const [key, label] of ICON_LIST) {
        const tile = $(`<div class="pui-icon-tile"><div class="pui-icon-img"></div><span>${label}</span><div class="pui-icon-del fa-solid fa-xmark" title="Tirar"></div></div>`);
        tile.find('.pui-icon-img').html(appIcon(key, 44)).on('click', async () => {
            const [f] = await pickFiles(false); if (!f) return;
            const path = await uploadFile(f, 256);
            if (path) { s.icons[key] = path; renderIcons(); changed(); }
        });
        tile.find('.pui-icon-del').toggle(!!s.icons[key]).on('click', () => { delete s.icons[key]; renderIcons(); changed(); });
        box.append(tile);
    }
}


/* ======================================================================
   Composer: 📱 button next to the chat box -> pick type, person, photo, caption
   ====================================================================== */

function insertAtCursor(text) {
    const ta = document.getElementById('send_textarea');
    if (!ta) return;
    const start = ta.selectionStart ?? ta.value.length; const end = ta.selectionEnd ?? ta.value.length;
    const before = ta.value.slice(0, start); const after = ta.value.slice(end);
    const pre = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
    const post = after && !after.startsWith('\n') ? '\n\n' : '';
    ta.value = before + pre + text + post + after;
    const pos = (before + pre + text).length;
    ta.focus(); ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
}

function cleanField(v) { return String(v ?? '').replace(/[|\]\[]/g, ' ').replace(/\s+/g, ' ').trim(); }

function openComposer() {
    const people = activePeople();
    if (!people.length) { toastr.warning('Adicione pessoas no painel 📱 Phone UI primeiro'); return; }
    const ctx = getContext();
    const me = findPerson(ctx.name1) || people[0];
    const state = { type: 'post', person: me, photo: 'random' };
    $('#pui_composer').remove();
    const box = $(`
<div id="pui_composer" class="pui-modal-bg">
  <div class="pui-modal">
    <div class="pui-row" style="justify-content:space-between;"><b>📱 Postar</b><div class="menu_button fa-solid fa-xmark pui-close"></div></div>
    <div class="pui-tabs">
      <div class="menu_button" data-t="post">Post insta</div>
      <div class="menu_button" data-t="story">Story</div>
      <div class="menu_button" data-t="x">Post no X</div>
      <div class="menu_button" data-t="sms">Mensagem</div>
      <div class="menu_button" data-t="call">Ligação</div>
    </div>
    <div class="pui-msgbox" style="display:none;">
      <label class="pui-small">Com quem</label>
      <select class="text_pole pui-to"></select>
      <div class="pui-call-only"><label class="pui-small">Tipo</label>
        <select class="text_pole pui-calltype"><option value="missed">Ligação perdida (dele/dela)</option><option value="incoming">Ligando agora pra mim</option><option value="outgoing">Eu ligando</option><option value="ended">Ligação encerrada</option></select>
        <input class="text_pole pui-callextra" placeholder="quantas perdidas (ex: 3) ou duração (ex: 4:12)"></div>
      <div class="pui-sms-only"><label class="pui-small">Horário (opcional)</label>
        <input class="text_pole pui-time" placeholder="ex: 23:41">
        <label class="pui-small">Suas mensagens, uma por linha</label>
        <textarea class="text_pole pui-lines" rows="4"></textarea></div>
    </div>
    <div class="pui-postbox">
    <label class="pui-small">Quem posta</label>
    <select class="text_pole pui-who"></select>
    <label class="pui-small pui-photo-label">Foto</label>
    <div class="pui-pick"></div>
    <label class="pui-small pui-cap-label">Legenda</label>
    <textarea class="text_pole pui-cap" rows="2"></textarea>
    <div class="pui-grid3 pui-stats">
      <input class="text_pole pui-likes" placeholder="curtidas">
      <input class="text_pole pui-comments" placeholder="comentários">
      <input class="text_pole pui-more" placeholder="reposts">
    </div>
    <div class="pui-small pui-hint">Números em branco: a extensão inventa.</div>
    </div>
    <div class="menu_button pui-insert" style="margin-top:8px;"><i class="fa-solid fa-paper-plane"></i> Colocar na mensagem</div>
  </div>
</div>`);
    people.forEach((p, i) => box.find('.pui-who').append(`<option value="${i}">${esc(p.name)}</option>`));
    box.find('.pui-who').val(String(people.indexOf(me)));
    people.filter(p => p !== me).forEach(p => box.find('.pui-to').append(`<option value="${esc(p.name)}">${esc(savedName(me, p.name) ? `${p.name} (${savedName(me, p.name)})` : p.name)}</option>`));

    const render = () => {
        box.find('.pui-tabs .menu_button').removeClass('pui-active').filter(`[data-t="${state.type}"]`).addClass('pui-active');
        const t = state.type;
        const phone = t === 'sms' || t === 'call';
        box.find('.pui-msgbox').toggle(phone);
        box.find('.pui-call-only').toggle(t === 'call'); box.find('.pui-sms-only').toggle(t === 'sms');
        box.find('.pui-postbox').toggle(!phone);
        if (phone) return;
        box.find('.pui-cap-label').text(t === 'story' ? 'Texto por cima (opcional)' : t === 'x' ? 'Texto do post' : 'Legenda');
        box.find('.pui-more').attr('placeholder', t === 'x' ? 'reposts' : t === 'post' ? '' : '').toggle(t === 'x');
        box.find('.pui-stats, .pui-hint').toggle(t !== 'story');
        box.find('.pui-comments').attr('placeholder', t === 'x' ? 'respostas' : 'comentários');
        const kind = t === 'story' ? 'story' : 'post';
        const free = availablePhotos(state.person, kind);
        const pick = box.find('.pui-pick').empty();
        const opts = [];
        if (t === 'x') opts.push(['none', 'Sem foto']);
        if (free.length) opts.push(['random', 'Sorteada']);
        if (!free.some(f => f.id === state.photo) && !opts.some(o => o[0] === state.photo)) state.photo = opts[0]?.[0] || 'none';
        for (const [v, label] of opts) pick.append($(`<div class="pui-opt" data-v="${v}">${label}</div>`));
        for (const f of free) pick.append($(`<div class="pui-opt pui-opt-img" data-v="${f.id}" title="${esc(f.desc)}"></div>`).css('background-image', `url("${f.src}")`));
        if (!opts.length && !free.length) pick.append(`<div class="pui-small">${esc(state.person.name)} não tem fotos livres pra ${t === 'story' ? 'stories' : 'posts'}. Adicione no painel.</div>`);
        pick.find('.pui-opt').removeClass('pui-active').filter(`[data-v="${state.photo}"]`).addClass('pui-active');
        pick.find('.pui-opt').on('click', function () { state.photo = this.dataset.v; render(); });
        const chosen = free.find(f => f.id === state.photo);
        box.find('.pui-photo-label').text(chosen?.desc ? `Foto: ${chosen.desc}` : 'Foto');
    };
    const defPhoto = () => (state.type === 'x' ? 'none' : 'random');
    box.find('.pui-tabs .menu_button').on('click', function () { state.type = this.dataset.t; state.photo = defPhoto(); render(); });
    box.find('.pui-who').on('change', function () { state.person = people[Number(this.value)]; state.photo = defPhoto(); render(); });
    box.find('.pui-close').on('click', () => box.remove());
    box.on('click', e => { if (e.target === box[0]) box.remove(); });
    box.find('.pui-insert').on('click', () => {
        const t = state.type; const p = state.person;
        if (t === 'sms' || t === 'call') {
            const to = box.find('.pui-to').val();
            if (!to) { toastr.warning('Adicione mais pessoas no painel'); return; }
            if (t === 'call') {
                const ty = box.find('.pui-calltype').val(); const ex = cleanField(box.find('.pui-callextra').val());
                insertAtCursor(`[[call:${to}|${ty}${ex ? '|' + ex : ''}]]`);
            } else {
                const lines = String(box.find('.pui-lines').val() || '').split('\n').map(cleanField).filter(Boolean);
                if (!lines.length) { toastr.warning('Escreva pelo menos uma mensagem'); return; }
                const tm = cleanField(box.find('.pui-time').val());
                insertAtCursor(`[[sms:${to}${tm ? '|' + tm : ''}]]\n` + lines.map(l => `@${me.name}: ${l}`).join('\n') + '\n[[/sms]]');
            }
            box.remove();
            return;
        }
        const kind = t === 'story' ? 'story' : 'post';
        let id = state.photo;
        if (id === 'random') { const free = availablePhotos(p, kind); id = free.length ? free[Math.floor(Math.random() * free.length)].id : ''; }
        if (id === 'none') id = '';
        const cap = cleanField(box.find('.pui-cap').val());
        const likes = cleanField(box.find('.pui-likes').val()); const com = cleanField(box.find('.pui-comments').val()); const more = cleanField(box.find('.pui-more').val());
        const name = p.name + (id ? '#' + id : '');
        let tag;
        if (t === 'story') tag = `[[story:${name}${cap ? '|' + cap : ''}]]`;
        else if (t === 'post') {
            const st = [likes && `${likes} likes`, com && `${com} comments`].filter(Boolean).join(', ');
            tag = `[[post:${name}|${cap}${st ? '|' + st : ''}]]`;
        } else {
            if (!cap && !id) { toastr.warning('Escreva o texto ou escolha uma foto'); return; }
            const st = [likes && `${likes} likes`, more && `${more} reposts`, com && `${com} replies`].filter(Boolean).join(', ');
            tag = `[[x:${name}|now|${cap || ' '}${st ? '|' + st : ''}]]`;
        }
        insertAtCursor(tag);
        box.remove();
    });
    $('body').append(box);
    render();
}

function placeComposerBtn() {
    let btn = document.getElementById('pui_compose_btn');
    if (!btn) {
        btn = document.createElement('div');
        btn.id = 'pui_compose_btn';
        btn.className = 'fa-solid fa-mobile-screen-button interactable';
        btn.title = 'Postar (Phone UI)';
        btn.tabIndex = 0;
        btn.addEventListener('click', openComposer);
    }
    // ao lado dos botões de cima (ex.: o cachorrinho do Guided Generations)
    const dog = document.querySelector('#send_form .fa-dog');
    const sib = dog ? (dog.closest('button, .menu_button, [class*="button"]') || dog) : null;
    if (sib && sib.parentElement) {
        if (btn.nextElementSibling !== sib) sib.parentElement.insertBefore(btn, sib);
        btn.classList.add('pui-in-bar');
        document.getElementById('pui_bar')?.remove();
        return true;
    }
    let bar = document.getElementById('pui_bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'pui_bar';
        const form = document.getElementById('send_form');
        if (!form) return false;
        form.classList.add('pui-has-bar');
        form.appendChild(bar);
    }
    if (btn.parentElement !== bar) bar.appendChild(btn);
    return false;
}

function initComposer() {
    placeComposerBtn();
    let tries = 0;
    const t = setInterval(() => { if (placeComposerBtn() || ++tries > 30) clearInterval(t); }, 1000);
}

/* ======================================================================
   Init
   ====================================================================== */

jQuery(async () => {
    if (!extension_settings[KEY]) extension_settings[KEY] = structuredClone(DEFAULT_SETTINGS);
    const s = extension_settings[KEY];
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) if (s[k] === undefined) s[k] = structuredClone(v);
    if (!s.people.length) s.people = structuredClone(DEFAULT_PEOPLE);
    s.people = s.people.map(migratePerson);
    for (const p of s.people) for (const ph of p.photos || []) { if (!ph.use) ph.use = ph.posted ? 'profile' : 'any'; delete ph.posted; }
    const ownerNow = (() => { try { return defaultOwner(); } catch { return null; } })();
    for (const p of s.people) if (p.savedAs !== undefined) { if (ownerNow && p.savedAs) rememberContact(ownerNow, p.name, p.savedAs); delete p.savedAs; }
    s.version = VERSION;

    $('#extensions_settings2').append(settingsHtml());
    bindSettings();
    fetch(new URL('./manifest.json', import.meta.url)).then(r => r.json()).then(j => $('#phone_ui_ver').text('v' + j.version)).catch(() => {});
    await applyAll(false);

    pickPending(); syncPrompt();
    eventSource.on(event_types.CHAT_CHANGED, () => { pickPending(); syncPrompt(); setTimeout(fillMounts, 300); setTimeout(fixChatSms, 500); });
    eventSource.on(event_types.GENERATION_STARTED, () => { pickPending(); syncPrompt(); });
    eventSource.on(event_types.MESSAGE_RECEIVED, onReceived);
    eventSource.on(event_types.MESSAGE_SENT, onMessage);
    eventSource.on(event_types.MESSAGE_EDITED, onMessage);
    // when posts appear or disappear, profiles and the prompt must follow
    for (const ev of [event_types.MESSAGE_DELETED, event_types.MESSAGE_SWIPED, event_types.MESSAGE_RECEIVED, event_types.MESSAGE_EDITED]) {
        eventSource.on(ev, () => setTimeout(() => { syncPrompt(); refreshMounts(); }, 200));
    }

    initComposer();
    loadBundledIcons().then(() => { renderIcons(); if (Object.keys(BUNDLED_ICONS).length) refreshMounts(); });

    const chatEl = document.getElementById('chat');
    if (chatEl) new MutationObserver(() => fillMounts()).observe(chatEl, { childList: true, subtree: true });
    fillMounts();
});
