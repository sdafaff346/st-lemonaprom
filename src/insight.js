// Modules 1 & 2: how a reading is stored and what of it goes into the prompt. The analysis itself is in
// deep.js. Model-facing text is English.

import { cleanText, ctx, currentCharacter, getMeta, getSettings, isReadableMessage, LIMITS, maskNonStory, readCharData, saveMeta, speakingCharacter, toPercent, writeCharData, wroteBy } from './core.js';
import { buildCastPrompt, CAST_THINK_LINE, isCastKind, KIND_LABELS, normalizeCast, normalizeKind, normalizeWorld } from './cast.js';
import { deepLines, normalizeDeep } from './deep.js';
import { presetLanguage } from './preset.js';

export const LAYER_FIELDS = Object.freeze([
    { key: 'surface', label: '보여주는 모습', help: '남들이 보는 행동' },
    { key: 'desire', label: '진짜 욕구', help: '속으로 바라는 것' },
    { key: 'fear', label: '두려움·상처', help: '움직이게 만드는 원인' },
    { key: 'self_deception', label: '스스로 믿는 착각', help: '이야기가 흔들 수 있는 믿음' },
]);

const BOT_TYPES = ['original', 'motif', 'korean', 'japanese', 'chinese', 'western'];
const MOODS = ['none', 'slow', 'comedy', 'tense', 'work'];
const FLAGS = ['harsh', 'gentle', 'romcom', 'angst', 'multi_cast', 'foreign_speaker'];

export function emptyPair() {
    return { a: '', b: '', lean: 50, behavior: '', cost: '' };
}

export function emptyRelation() {
    return { who: '', shows: '' };
}

/** {{user}} is the player; a relation entry for them would steer the player's own scenes. */
function isUserName(who) {
    if (/\{\{\s*user\s*\}\}/i.test(who)) return true;
    let name = '';
    try {
        name = String(ctx().name1 ?? '').trim();
    } catch {
        /* no context in tests */
    }
    return !!name && who.trim() === name;
}

function normalizeBasedOn(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const messages = Math.max(0, Math.round(Number(raw.messages) || 0));
    const total = Math.max(messages, Math.round(Number(raw.total) || 0));
    return messages ? { messages, total } : null;
}

function normalizeLoreMeta(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const books = (Array.isArray(raw.books) ? raw.books : []).map(b => cleanText(b, 80)).filter(Boolean).slice(0, 12);
    const used = Math.max(0, Math.round(Number(raw.used) || 0));
    return books.length || used ? { books, used } : null;
}

function normalizeRecommendation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rec = {
        bot_type: BOT_TYPES.includes(raw.bot_type) ? raw.bot_type : '',
        mood: MOODS.includes(raw.mood) ? raw.mood : '',
        canon: cleanText(raw.canon, 80),
        reason: cleanText(raw.reason, 300),
    };
    for (const f of FLAGS) if (typeof raw[f] === 'boolean') rec[f] = raw[f];
    return rec;
}

/** Repairs any input (AI output, stored data, editor draft) into a valid profile. */
export function normalizeProfile(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const layersSrc = src.layers && typeof src.layers === 'object' ? src.layers : {};
    const layers = {};
    for (const { key } of LAYER_FIELDS) layers[key] = cleanText(layersSrc[key], LIMITS.layer);
    const pairs = (Array.isArray(src.pairs) ? src.pairs : [])
        .map(p => ({
            a: cleanText(p?.a, LIMITS.side),
            b: cleanText(p?.b, LIMITS.side),
            lean: toPercent(p?.lean, 50),
            behavior: cleanText(p?.behavior, LIMITS.pair_text),
            cost: cleanText(p?.cost, LIMITS.pair_text),
        }))
        .filter(p => p.a && p.b)
        .slice(0, LIMITS.max_pairs);
    const relations = (Array.isArray(src.relations) ? src.relations : [])
        .map(r => ({ who: cleanText(r?.who, LIMITS.who), shows: cleanText(r?.shows, LIMITS.relation) }))
        .filter(r => r.who && r.shows && !isUserName(r.who))
        .slice(0, LIMITS.max_relations);
    const changes = (Array.isArray(src.changes) ? src.changes : [])
        .map(t => cleanText(t, LIMITS.change))
        .filter(Boolean)
        .slice(0, LIMITS.max_changes);
    const kind = normalizeKind(src.kind);
    return {
        kind,
        // v2.7; null on readings saved before it. In a cast it holds the world; people carry their own lines
        deep: kind === 'multi' ? null : normalizeDeep(src.deep, kind === 'single' ? 'single' : 'world'),
        cast: kind === 'single' ? [] : normalizeCast(src.cast).filter(m => !isUserName(m.name)),
        world: normalizeWorld(kind === 'sim' || kind === 'rpg' ? src.world : null),
        layers,
        pairs,
        relations,
        changes,
        based_on: normalizeBasedOn(src.based_on),
        lore: normalizeLoreMeta(src.lore),
        base_crack: toPercent(src.base_crack, 20),
        recommend: normalizeRecommendation(src.recommend ?? src.toggles),
        updated_at: typeof src.updated_at === 'string' ? src.updated_at : '',
    };
}

export function isProfileEmpty(profile) {
    return !profile || (!profile.deep && LAYER_FIELDS.every(f => !profile.layers[f.key]) && profile.pairs.length === 0 && (profile.relations?.length ?? 0) === 0 && (profile.changes?.length ?? 0) === 0
        && (profile.cast?.length ?? 0) === 0 && !profile.world?.stance && !profile.world?.npc_rule);
}

export function loadProfile(cur = currentCharacter()) {
    const raw = readCharData(cur).insight;
    if (!raw) return null;
    const p = normalizeProfile(raw);
    return isProfileEmpty(p) ? null : p;
}

export async function saveProfile(profile) {
    await writeCharData({ insight: { ...normalizeProfile(profile), updated_at: new Date().toISOString() } });
}

export async function deleteProfile() {
    await writeCharData({ insight: null });
}

// ---------------------------------------------------------------- this chat's version
// A long chat can move a character away from the card. The chat version lives in the chat's
// metadata (keyed by character, so it never leaks into another chat) and wins over the card version.

function chatStore() {
    const cur = currentCharacter();
    if (!cur) return null;
    const meta = getMeta();
    meta.insights ??= {};
    return { meta, key: cur.char.avatar || cur.char.name };
}

export function loadChatProfile() {
    const st = chatStore();
    const raw = st?.meta.insights[st.key];
    if (!raw) return null;
    const p = normalizeProfile(raw);
    return isProfileEmpty(p) ? null : p;
}

export function saveChatProfile(profile) {
    const st = chatStore();
    if (!st) return;
    st.meta.insights[st.key] = { ...normalizeProfile(profile), updated_at: new Date().toISOString() };
    saveMeta();
}

export function deleteChatProfile() {
    const st = chatStore();
    if (!st) return;
    delete st.meta.insights[st.key];
    saveMeta();
}

/** AI replies in the open chat, the measure of how far a chat has run. */
export function storyLength() {
    const char = speakingCharacter()?.char;
    return (ctx().chat ?? []).filter(m => m && !m.is_user && isReadableMessage(m) && wroteBy(m, char)).length;
}

/**
 * The version that goes into the prompt: this chat's if there is one, otherwise the card's.
 * @returns {{ profile: any, source: 'chat'|'card' } | null}
 */
export function activeProfile() {
    const cur = speakingCharacter();
    if (!cur) return null;
    const chat = loadChatProfile(); // 1:1 only: a group uses each member's card version
    if (chat) return { profile: chat, source: 'chat' };
    const card = loadProfile(cur);
    return card ? { profile: card, source: 'card' } : null;
}

/** Card version in a chat long enough that it has probably drifted. */
export function isLongChatOnCard(active = activeProfile(), settings = getSettings()) {
    return active?.source === 'card' && storyLength() >= Math.max(1, Number(settings.insight_long_chat) || 40);
}

// ---------------------------------------------------------------- analysis

const LANGUAGE_LINE = {
    ko: 'Write every string value in Korean (한국어). Keep JSON keys and enum values in English exactly as specified.',
    en: 'Write every string value in English.',
    card: "Write every string value in the same language as the character card's main text.",
};

/** The one line telling the analyst which language to answer in. */
export function languageLine(settings) {
    if (settings.output_language === 'preset') {
        const lang = presetLanguage();
        if (lang) return `Write every string value in ${lang}, the language this story is narrated in. Keep JSON keys and enum values in English exactly as specified.`;
        return LANGUAGE_LINE.card;
    }
    return LANGUAGE_LINE[settings.output_language] ?? LANGUAGE_LINE.ko;
}

/** Which preset switches fit the card. Asked for by the analysis (deep.js). */
export const RECOMMEND_SPEC = [
    'recommend — which writing-preset switches fit this card:',
    '   - bot_type: "original" (the card\'s own original character), "motif" (inspired by an existing work but not that canon), "korean" / "japanese" (anime, manga, or game) / "chinese" (wuxia, xianxia, Three Kingdoms) / "western" (a fan-work character from an existing Korean / Japanese anime-manga / Chinese / Western work).',
    '   - canon: the name of the original work for a fan-work character, otherwise "".',
    '   - mood: "none", "slow" (slow-burn flirting), "comedy" (everyday comedy), "tense" (thriller tension) or "work" (case- or job-driven); "none" unless the card clearly sets one.',
    '   - harsh: true if being rude, cruel, selfish or contemptuous is core to them. gentle: true if gentle, courteous kindness is core to them. Never both.',
    '   - romcom: true if the card sets up a romantic-comedy dynamic. angst: true if the card is built on sorrow, loss or tragedy.',
    '   - multi_cast: true if the card plays several characters at once. foreign_speaker: true if the character cannot speak the narration language well.',
    '   - reason: one short sentence explaining the picks.',
].join('\n');
export const RECOMMEND_SHAPE = '{"bot_type":"original","canon":"","mood":"none","harsh":false,"gentle":false,"romcom":false,"angst":false,"multi_cast":false,"foreign_speaker":false,"reason":"..."}';

/** A single character's reading from before v2.7, as text for the analysis. */
export function readingText(p) {
    const lines = [];
    for (const { key } of LAYER_FIELDS) if (p.layers[key]) lines.push(`${key}: ${p.layers[key]}`);
    p.pairs.forEach((x, i) => lines.push(`pair ${i + 1}: "${x.a}" vs "${x.b}", lean ${x.lean} toward "${x.a}". behavior: ${x.behavior} cost: ${x.cost}`));
    for (const r of p.relations ?? []) lines.push(`around ${r.who}: ${r.shows}`);
    for (const c of p.changes ?? []) lines.push(`changed: ${c}`);
    lines.push(`base_crack: ${p.base_crack}`);
    return lines.join('\n');
}

/** Most recent story messages, newest kept, within `budget` characters. */
export function storyExcerpt(budget) {
    const c = ctx();
    const msgs = (c.chat ?? []).filter(isReadableMessage);
    const picked = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        const text = maskNonStory(m.mes).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
        if (!text) continue;
        const line = `${m.is_user ? '{{user}}' : m.name || '{{char}}'}: ${text.length > 2500 ? `${text.slice(0, 2500)} [...]` : text}`;
        if (size + line.length > budget && picked.length) break;
        picked.unshift(line);
        size += line.length + 1;
    }
    return { text: picked.join('\n'), used: picked.length, total: msgs.length };
}

// ---------------------------------------------------------------- prompt text

function crackBand(v) {
    if (v <= 20) return 'the surface holds; the inner layer shows only in tiny, deniable slips';
    if (v <= 40) return 'mostly surface; the inner layer leaks through small habits and pauses';
    if (v <= 60) return 'the mask is visibly strained; inner motives surface under pressure';
    if (v <= 80) return 'the inner layer often breaks through; they struggle to keep up appearances';
    return 'the mask has largely fallen; they act from the inner layer and know it';
}

function leanText(a, b, lean) {
    if (lean >= 85) return `firmly toward "${a}"`;
    if (lean >= 60) return `toward "${a}"`;
    if (lean > 40) return 'torn between them';
    if (lean > 15) return `toward "${b}"`;
    return `firmly toward "${b}"`;
}

/** The <character_insight> block. Lemona's realism rules already cover how a wound surfaces, so this stays factual. */
/**
 * @param {{ source?: 'card'|'chat', soft?: boolean }} [opts]
 *   source: where the reading came from. soft: card reading in a long chat, so keep only the deep motives.
 */
export function buildInsightPrompt(profile, mvuState, { source = 'card', soft = false, text, carbon = false, reset = false, fandom = false } = {}) {
    if (isCastKind(profile.kind)) return buildCastPrompt(profile, { source, soft, text, carbon, reset, fandom });
    const l = profile.layers;
    // v2.0: the preset (👤 realism, 🔍, 🔶, 📺, 🎨) already says how to play a character, and Carbon
    // over-weighs anything said twice. So this note carries facts only, with one line of framing:
    // no style, voice, or behaviour instructions of its own.
    const out = [
        '<character_insight for="{{char}}">',
        source === 'chat'
            ? 'Reference notes on {{char}}, kept up to date from this chat. Background only; the card, canon, and chat come first.'
            : 'Reference notes on {{char}}, read from the card. Background only; the card, canon, and chat come first.',
    ];
    const changes = profile.changes ?? [];
    if (changes.length) out.push('Changed in this story:', ...changes.map(t => `- ${t}`));
    const lines = profile.deep ? deepLines(profile.deep, { soft }) : [
        l.desire && `- Wants: ${l.desire}`,
        !soft && l.surface && `- Shows others: ${l.surface}`,
        // 📺 2차봇 (v8.4.3): a pretext is used only if canon shows them making excuses; the preset decides that, not this note
        !fandom && l.self_deception && `- Tells themselves: ${l.self_deception}`,
        !carbon && l.fear && `- Underneath, rarely touched: ${l.fear}`,
    ].filter(Boolean);
    if (mvuState && lines.length) lines.push(`- Mask right now: ${crackBand(mvuState.가면균열)}.`);
    // The new reading carries its tensions in its own lines; the pairs are there for MVU to move
    if (!profile.deep || mvuState) profile.pairs.forEach((p, i) => {
        const lean = mvuState?.기울기[i] ?? p.lean;
        lines.push(`- Pulled between "${p.a}" and "${p.b}": ${leanText(p.a, p.b, lean)}.${p.behavior && !soft ? ` When it bites: ${p.behavior}` : ''}`);
    });
    if (!soft) for (const r of profile.relations ?? []) lines.push(`- With ${r.who}: ${r.shows}`);
    // Every line unticked: a heading with nothing under it is only noise
    if (!lines.length && !changes.length) return '';
    out.push(...lines, '</character_insight>');
    return out.join('\n');
}

/** Checklist line that fits the profile's kind. */
export function thinkLineFor(profile) {
    return isCastKind(profile?.kind) ? CAST_THINK_LINE : THINK_LINE;
}

export { KIND_LABELS };

/** Extra checklist line for Lemona's <thinkingProcess>. */
export const THINK_LINE = '\n- Insight note: only if this moment touches it, let it sharpen steps 2 and 3, as {{char}} is now in this story; it never shows as analysis.';
