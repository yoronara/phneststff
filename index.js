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
     photos: [{ id, src, desc, posted }]   // posted = already on the profile before the story
   }
   ====================================================================== */

const DEFAULT_SETTINGS = {
    version: VERSION,
    injectInstructions: true,
    instructionsDepth: 4,
    injectReminder: true,
    reminderDepth: 1,
    people: [],
};

function S() { return extension_settings[KEY]; }

function newId() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function migratePerson(p) {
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
        photos: (ins?.photos || []).map(ph => ({ id: newId(), src: ph.src, desc: ph.desc || '', posted: true })),
    };
    if (p.x) out.x = { ...out.x, ...p.x, enabled: true };
    return out;
}

function emptyIg(name, enabled = true) {
    return { enabled, user: slug(name), display: name, bio: '', posts: '0', followers: '0', following: '0', highlights: [], button: 'follow', note: '' };
}
function emptyX(name, enabled = true) {
    return { enabled, user: slug(name) + '_', display: name, followers: '100' };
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
    const m = String(v ?? '').trim().replace(',', '.').match(/^([\d.]+)\s*([kKmM]?)/);
    if (!m) return 0;
    return Math.round(parseFloat(m[1]) * (m[2].toLowerCase() === 'k' ? 1000 : m[2].toLowerCase() === 'm' ? 1e6 : 1));
}
function fmt(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.0', '') + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace('.0', '') + 'K';
    return n.toLocaleString('en-US');
}

function findPerson(name) {
    const s = slug(name);
    if (!s) return null;
    return S().people.find(p => slug(p.name) === s || (p.aliases || []).some(a => slug(a) === s))
        || S().people.find(p => p.ig?.enabled && slug(p.ig.user) === s)
        || S().people.find(p => p.x?.enabled && slug(p.x.user) === s)
        || null;
}

function pfpHtml(person, name, size) {
    const base = `display:inline-block;width:${size}px;height:${size}px;border-radius:50%;flex-shrink:0;vertical-align:middle;`;
    if (person?.pfp) return `<img src="${esc(person.pfp)}" alt="" style="${base}object-fit:cover;background:#2f3336;">`;
    return `<span style="${base}line-height:${size}px;text-align:center;background:#2f3336;color:#e7e9ea;font-weight:700;font-size:${Math.round(size / 2.6)}px;">${esc((name || '?')[0].toUpperCase())}</span>`;
}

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

function chatPosts() {
    const chat = getContext().chat || [];
    const posts = []; const stories = [];
    chat.forEach((m, i) => {
        if (!m?.mes) return;
        for (const x of m.mes.matchAll(POST_RE)) if (x[2]) posts.push({ mes: i, name: x[1], id: x[2], rest: x[3] });
        for (const x of m.mes.matchAll(STORY_RE)) if (x[2]) stories.push({ mes: i, name: x[1], id: x[2] });
    });
    return { posts, stories };
}

function availablePhotos(person, kind) {
    const { posts, stories } = chatPosts();
    const used = new Set((kind === 'story' ? stories : posts).map(p => p.id));
    if (kind === 'post') person.photos.forEach(p => { if (p.posted) used.add(p.id); });
    return person.photos.filter(p => p.src && !used.has(p.id));
}

/* pending picks: chosen before each generation and told to the model */
const pending = { post: {}, story: {} };

function pickPending() {
    for (const kind of ['post', 'story']) {
        pending[kind] = {};
        for (const p of S().people) {
            const free = availablePhotos(p, kind);
            if (free.length) pending[kind][slug(p.name)] = free[Math.floor(Math.random() * free.length)].id;
        }
    }
}

/* give every new [[post:...]] / [[story:...]] in a message a fixed photo id */
function assignIds(text) {
    const takenNow = { post: new Set(), story: new Set() };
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
        const nid = pick('post', name);
        if (!nid) return all;
        changed = true;
        return `[[post:${name}#${nid}|${rest}]]`;
    });
    text = text.replace(STORY_RE, (all, name, id, rest) => {
        if (id) return all;
        const nid = pick('story', name);
        if (!nid) return all;
        changed = true;
        return `[[story:${name}#${nid}${rest !== undefined ? '|' + rest : ''}]]`;
    });
    return { text, changed };
}

async function onMessage(mesId) {
    const ctx = getContext();
    const msg = ctx.chat?.[mesId];
    if (!msg?.mes) return;
    const { text, changed } = assignIds(msg.mes);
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

function renderX(nameRaw, time, text, statsText, seed) {
    const person = findPerson(nameRaw);
    const x = person?.x?.enabled ? person.x : null;
    const display = x?.display || person?.name || nameRaw;
    const user = x?.user || slug(nameRaw);
    const st = fillStats(parseStats(statsText), x?.followers || '150', seed, 'x');
    const stat = (icon, n) => `<span>${icon} <b style="color:#e7e9ea;font-weight:400;">${fmt(n)}</b></span>`;
    return `<div style="max-width:560px;background:#000;color:#e7e9ea;border:1px solid #2f3336;border-radius:16px;padding:12px 16px;margin:8px 0;${FONT}">`
        + `<div style="display:flex;gap:10px;align-items:center;font-size:15px;line-height:20px;">${pfpHtml(person, display, 36)}<div style="min-width:0;"><b>${esc(display)}</b><br><span style="color:#71767b;">@${esc(user)} · ${esc(time || 'now')}</span></div></div>`
        + `<div style="font-size:15px;line-height:21px;margin:10px 0;white-space:pre-wrap;">${esc(text)}</div>`
        + `<div style="display:flex;justify-content:space-between;font-size:13px;color:#71767b;border-top:1px solid #2f3336;padding-top:8px;flex-wrap:wrap;gap:6px;">`
        + stat('💬', st.replies) + stat('🔁', st.reposts) + stat('♡', st.likes) + stat('📊', st.views) + stat('🔖', st.saves)
        + '</div></div>';
}

function renderPost(nameRaw, id, caption, statsText) {
    const person = findPerson(nameRaw);
    const ph = id ? photoById(id)?.photo : null;
    const user = person?.ig?.user || slug(nameRaw);
    const st = fillStats(parseStats(statsText), person?.ig?.followers || '300', id || caption, 'ig');
    const img = ph?.src
        ? `<img src="${esc(ph.src)}" alt="" style="display:block;width:100%;aspect-ratio:4/5;object-fit:cover;background:#1a1a1a;">`
        : '<div style="width:100%;aspect-ratio:4/5;background:#1a1a1a;display:flex;align-items:center;justify-content:center;color:#8e8e8e;font-size:28px;">📷</div>';
    return `<div style="max-width:420px;background:#000;color:#f5f5f5;border:1px solid #262626;border-radius:12px;margin:8px 0;${FONT}overflow:hidden;">`
        + `<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;font-size:14px;font-weight:600;">${pfpHtml(person, nameRaw, 32)}${esc(user)}</div>`
        + img
        + '<div style="display:flex;gap:14px;padding:10px 12px 4px;font-size:20px;line-height:22px;">♡ 💬 ➤<span style="margin-left:auto;">🔖</span></div>'
        + `<div style="padding:0 12px 12px;font-size:14px;line-height:19px;"><b>${fmt(st.likes)} likes</b><br><b>${esc(user)}</b> ${esc(caption)}`
        + (st.replies ? `<br><span style="color:#a8a8a8;">View all ${fmt(st.replies)} comments</span>` : '')
        + '</div></div>';
}

function renderStory(nameRaw, id, text) {
    const person = findPerson(nameRaw);
    const ph = id ? photoById(id)?.photo : null;
    const user = person?.ig?.user || slug(nameRaw);
    const bg = ph?.src ? `url(&quot;${esc(ph.src)}&quot;) center/cover no-repeat,#111` : '#111';
    return `<div style="position:relative;width:240px;max-width:100%;aspect-ratio:9/16;border-radius:14px;margin:8px 0;overflow:hidden;background:${bg};color:#fff;${FONT}">`
        + '<div style="position:absolute;left:8px;right:8px;top:8px;height:2px;border-radius:2px;background:rgba(255,255,255,.9);"></div>'
        + `<div style="position:absolute;left:10px;top:16px;display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;text-shadow:0 1px 3px rgba(0,0,0,.7);">${pfpHtml(person, nameRaw, 28)}${esc(user)}</div>`
        + (text ? `<div style="position:absolute;left:12px;right:12px;bottom:24%;text-align:center;font-size:15px;line-height:20px;font-weight:600;"><span style="background:rgba(0,0,0,.55);padding:3px 8px;border-radius:6px;-webkit-box-decoration-break:clone;box-decoration-break:clone;">${esc(text)}</span></div>` : '')
        + '</div>';
}

const BUTTONS = {
    follow: '<div style="flex:1;background:#0095f6;border-radius:8px;padding:6px 0;">Follow</div><div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Message</div>',
    following: '<div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Following ⌄</div><div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Message</div>',
    own: '<div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Edit profile</div><div style="flex:1;background:#262626;border-radius:8px;padding:6px 0;">Share profile</div>',
};

function profileFeed(person) {
    const { posts } = chatPosts();
    const mine = posts.filter(p => findPerson(p.name) === person).reverse().map(p => photoById(p.id)?.photo).filter(Boolean);
    const base = person.photos.filter(p => p.posted && p.src);
    return { feed: [...mine, ...base], added: mine.length };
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
    return `<div style="max-width:420px;background:#000;color:#f5f5f5;border:1px solid #262626;border-radius:12px;margin:8px 0;${FONT}overflow:hidden;">`
        + `<div style="padding:12px 14px;font-size:16px;line-height:22px;font-weight:700;border-bottom:1px solid #262626;">${esc(ig.user)}</div>`
        + `<div style="display:flex;align-items:center;gap:20px;padding:14px;">${pfpHtml(person, person.name, 76)}`
        + `<div style="display:flex;flex:1;justify-content:space-around;text-align:center;font-size:13px;line-height:18px;"><div><b style="font-size:16px;">${posts}</b><br>posts</div><div><b style="font-size:16px;">${esc(ig.followers)}</b><br>followers</div><div><b style="font-size:16px;">${esc(ig.following)}</b><br>following</div></div></div>`
        + `<div style="padding:0 14px;font-size:14px;line-height:20px;">${bio}</div>`
        + `<div style="display:flex;gap:6px;padding:12px 14px;font-size:14px;line-height:20px;text-align:center;font-weight:600;">${BUTTONS[ig.button] || BUTTONS.follow}</div>`
        + (hl.length ? '<div style="display:flex;gap:14px;padding:4px 14px 12px;font-size:11px;line-height:14px;text-align:center;">' + hl.map(h => `<div><div style="width:56px;height:56px;border-radius:50%;border:1px solid #363636;background:#1a1a1a;margin-bottom:4px;"></div>${esc(h)}</div>`).join('') + '</div>' : '')
        + '<div style="display:flex;justify-content:space-around;border-top:1px solid #262626;padding:10px 0;font-size:18px;line-height:18px;">▦ ▶ ☺</div>'
        + `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:2px;">${cells}</div></div>`;
}

/* placeholders: the regex turns tags into <div class="pui-mount pui-TYPE"><span>arg</span>...</div> */
function fillMounts(root = document) {
    root.querySelectorAll('.mes_text [class*="pui-mount"]').forEach(el => {
        if (el.dataset.puiDone === '1') return;
        const type = (el.className.match(/pui-(x|post|story|ig)\b/) || [])[1];
        const a = [...el.querySelectorAll('[class*="pui-arg"]')].map(s => s.textContent);
        const mesId = el.closest('.mes')?.getAttribute('mesid') ?? '';
        let html = null;
        try {
            if (type === 'x') html = renderX(a[0], a[1], a[2], a[3], `${mesId}|${a[0]}|${a[2]}`);
            if (type === 'post') { const [n, id] = a[0].split('#'); html = renderPost(n, id, a[1], a[2]); }
            if (type === 'story') { const [n, id] = a[0].split('#'); html = renderStory(n, id, a[1]); }
            if (type === 'ig') html = renderProfile(a[0]);
        } catch (e) { console.error('[PhoneUI] render failed', e); }
        if (html) { el.innerHTML = html; el.dataset.puiDone = '1'; el.style.display = 'block'; }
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
const PHONE_OPEN = `<div style="max-width:420px;background:#000;color:#f2f2f7;border:1px solid #2c2c2e;border-radius:14px;margin:8px 0;${FONT}overflow:hidden;">`;
const HEADER_OPEN = '<div style="background:#1c1c1e;padding:10px 12px;font-size:15px;line-height:20px;text-align:center;border-bottom:1px solid #2c2c2e;">';
const BUBBLE_IN = 'background:#2c2c2e;border-radius:16px;padding:7px 12px;width:fit-content;font-size:14px;line-height:19px;';
const BUBBLE_OUT = 'background:#0a84ff;border-radius:16px;padding:7px 12px;margin:0 0 6px auto;max-width:75%;width:fit-content;font-size:14px;line-height:19px;';
const RESCUE_TIME = '(?: · |: | - )(?:Today|Yesterday|Hoje|Ontem|\\d{1,2}:\\d{2})[^\\n]*';
const ARG = n => `<span class="pui-arg" style="display:none;">$${n}</span>`;
const MOUNT = (type, args) => `<div class="pui-mount pui-${type}" style="display:none;">${args}</div>`;

function staticScripts() {
    return [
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
    for (const p of S().people) {
        if (!p.pfp) continue;
        for (const n of [p.name, ...(p.aliases || [])].filter(n => n && !n.includes('{{'))) rules.push([n, p.pfp]);
    }
    rules.sort((a, b) => a[0].length - b[0].length);
    style.textContent = rules.map(([n, src]) => `.mes_text [class*="pfp-${n.replace(/["\\]/g, '')}" i] { background-image: url("${src.replace(/"/g, '%22')}") !important; }`).join('\n');
}

function buildInstructions() {
    const people = S().people.filter(p => p.name);
    const lines = [];
    for (const p of people) {
        const bits = [];
        if (p.ig?.enabled) bits.push(`Instagram @${p.ig.user} (${p.ig.followers} followers)`);
        if (p.x?.enabled) bits.push(`X @${p.x.user}, display name "${p.x.display}" (${p.x.followers} followers)`);
        if (!bits.length) continue;
        lines.push(`- ${p.name}: ${bits.join('; ')}. Use "${p.name}" in the tags; the app fills in the right handle and picture.`);
    }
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
    const next = [];
    for (const p of people) {
        const post = pending.post[slug(p.name)] && photoById(pending.post[slug(p.name)])?.photo;
        const story = pending.story[slug(p.name)] && photoById(pending.story[slug(p.name)])?.photo;
        if (post) next.push(`- If ${p.name} posts on Instagram, the photo shows: ${post.desc || 'a new photo'}`);
        if (story && story !== post) next.push(`- If ${p.name} posts a story, the photo shows: ${story.desc || 'a new photo'}`);
    }
    return `<phone_ui>
Whenever a character reads, sends or shows something on a phone or computer, show it with the matching tag below, placed where it happens in the narration. Never write HTML for any of these. Never mention the tags in the narration. Do not write posts or messages for {{user}}'s character unless {{user}} already provided them. Text inside posts and messages follows the writing style of whoever wrote it.

TEXT MESSAGES:
[[sms:Contact name|Today 23:41]]
:: message received from the contact
>> message sent by the phone owner
[[/sms]]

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
The app attaches the photo itself; never describe a different photo than the one listed below.

INSTAGRAM STORY (one line): [[story:Name|text on the story]]

INSTAGRAM PROFILE: [[ig:Name]] alone on its own line. Only refer to what the profile contains, as described below.

Accounts (each person uses different handles on Instagram and X; never swap them):
${lines.join('\n')}

${profiles}${next.length ? `Next photos (one Instagram post per person per response at most):\n${next.join('\n')}\n` : ''}</phone_ui>`;
}

const REMINDER = `<phone_reminder>
Phone content in this response must use the tags, never HTML and never plain lines: [[sms:...]] / :: / >> / [[/sms]], [[grupo:...]] / @Name: / [[/grupo]], [[x:Name|time|text|stats]], [[post:Name|caption|stats]], [[story:Name|text]], [[ig:Name]]. No blank lines inside message blocks.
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
    const box = $(`
<div class="pui-igbox">
  <label class="checkbox_label"><input type="checkbox" class="pui-ig-on"> <b>Instagram</b></label>
  <div class="pui-ig"></div>
  <label class="checkbox_label"><input type="checkbox" class="pui-x-on"> <b>X / Twitter</b></label>
  <div class="pui-x"></div>
  <b>Fotos</b>
  <div class="pui-small">Marque "no perfil" nas fotos que já estavam postadas antes da história (aparecem no grid). As outras ficam guardadas: o bot sorteia uma quando a pessoa posta e nunca repete no mesmo chat.</div>
  <div class="pui-photos"></div>
  <div class="menu_button pui-addphoto"><i class="fa-solid fa-plus"></i> Adicionar fotos</div>
</div>`);
    box.find('.pui-ig-on').prop('checked', person.ig.enabled).on('change', function () { person.ig.enabled = this.checked; renderPeople(); changed(); });
    box.find('.pui-x-on').prop('checked', person.x.enabled).on('change', function () { person.x.enabled = this.checked; renderPeople(); changed(); });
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
  <div class="pui-grid3"><input class="text_pole" data-k="user" placeholder="@ do X (sem @)"><input class="text_pole" data-k="display" placeholder="Nome exibido"><input class="text_pole" data-k="followers" placeholder="seguidores"></div>
  <div class="pui-small pui-tag">post: [[x:${esc(person.name)}|2m|texto]]</div>
</div>`);
        bindFields(x, person.x, changed);
        box.find('.pui-x').append(x);
    }
    const photos = box.find('.pui-photos');
    person.photos.forEach((ph, i) => {
        const row = $(`
<div class="pui-photo">
  <div class="pui-thumb" title="Trocar imagem"></div>
  <div class="pui-photo-main">
    <textarea class="text_pole" rows="2" placeholder="Descreva a foto pro bot (em inglês)"></textarea>
    <label class="checkbox_label pui-small"><input type="checkbox"> no perfil</label>
  </div>
  <div class="pui-photo-btns">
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
        row.find('input[type=checkbox]').prop('checked', !!ph.posted).on('change', function () { ph.posted = this.checked; changed(); });
        row.find('.fa-arrow-up').on('click', () => { if (!i) return; [person.photos[i - 1], person.photos[i]] = [person.photos[i], person.photos[i - 1]]; renderPeople(); changed(); });
        row.find('.fa-trash').on('click', () => { person.photos.splice(i, 1); renderPeople(); changed(); });
        photos.append(row);
    });
    box.find('.pui-addphoto').on('click', async () => {
        const files = await pickFiles(true);
        if (!files.length) return;
        toastr.info(`Subindo ${files.length} foto(s)...`);
        for (const f of files) {
            const path = await uploadFile(f, 1080);
            if (path) person.photos.push({ id: newId(), src: path, desc: '', posted: false });
        }
        renderPeople(); changed();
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
    <b>📱 Phone UI</b>
    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
  </div>
  <div class="inline-drawer-content">
    <label class="checkbox_label"><input type="checkbox" id="phone_ui_inject"> Mandar as instruções de celular pro bot</label>
    <label class="checkbox_label"><input type="checkbox" id="phone_ui_remind"> Mandar o lembrete no fim do prompt</label>
    <div class="pui-grid2 pui-small">
      <label>Profundidade das instruções <input type="number" min="0" max="50" class="text_pole" id="phone_ui_idepth"></label>
      <label>Profundidade do lembrete <input type="number" min="0" max="50" class="text_pole" id="phone_ui_rdepth"></label>
    </div>
    <hr>
    <div class="pui-small">Toque na bolinha pra trocar a foto de perfil e na setinha pra abrir insta, X e fotos.</div>
    <div id="phone_ui_people"></div>
    <div class="pui-row">
      <div class="menu_button" id="phone_ui_add"><i class="fa-solid fa-user-plus"></i> Adicionar pessoa</div>
      <div class="menu_button" id="phone_ui_apply"><i class="fa-solid fa-check"></i> Aplicar e recarregar chat</div>
    </div>
  </div>
</div>`;
}

function bindSettings() {
    const s = S();
    $('#phone_ui_inject').prop('checked', s.injectInstructions).on('change', function () { s.injectInstructions = this.checked; changed(); });
    $('#phone_ui_remind').prop('checked', s.injectReminder).on('change', function () { s.injectReminder = this.checked; changed(); });
    $('#phone_ui_idepth').val(s.instructionsDepth).on('input', function () { s.instructionsDepth = Number(this.value); changed(); });
    $('#phone_ui_rdepth').val(s.reminderDepth).on('input', function () { s.reminderDepth = Number(this.value); changed(); });
    $('#phone_ui_add').on('click', () => {
        s.people.push({ name: '', aliases: [], pfp: '', ig: emptyIg('', false), x: emptyX('', false), photos: [] });
        openCards.add(s.people.length - 1);
        renderPeople(); changed();
    });
    $('#phone_ui_apply').on('click', async () => { $('#phone_ui_apply').removeClass('pui-dirty'); await applyAll(true); });
    renderPeople();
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
    s.version = VERSION;

    $('#extensions_settings2').append(settingsHtml());
    bindSettings();
    await applyAll(false);

    pickPending(); syncPrompt();
    eventSource.on(event_types.CHAT_CHANGED, () => { pickPending(); syncPrompt(); setTimeout(fillMounts, 300); });
    eventSource.on(event_types.GENERATION_STARTED, () => { pickPending(); syncPrompt(); });
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessage);
    eventSource.on(event_types.MESSAGE_SENT, onMessage);
    eventSource.on(event_types.MESSAGE_EDITED, onMessage);
    // when posts appear or disappear, profiles and the prompt must follow
    for (const ev of [event_types.MESSAGE_DELETED, event_types.MESSAGE_SWIPED, event_types.MESSAGE_RECEIVED, event_types.MESSAGE_EDITED]) {
        eventSource.on(ev, () => setTimeout(() => { syncPrompt(); refreshMounts(); }, 200));
    }

    const chatEl = document.getElementById('chat');
    if (chatEl) new MutationObserver(() => fillMounts()).observe(chatEl, { childList: true, subtree: true });
    fillMounts();
});
