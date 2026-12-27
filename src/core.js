// Shared state, settings, helpers and per-character storage.

export const MODULE = 'lemona_companion';
export const EXT_FIELD = 'lemona_companion'; // character card data.extensions key
export const LEGACY_FIELD = 'character_insight'; // Character Insight v0.1 data, read as fallback
export const META_KEY = 'lemona_companion'; // chat metadata key
export const MVU_KEY = '캐해';
export const LOG = '[레모나]';

export const LIMITS = Object.freeze({ layer: 160, side: 24, pair_text: 160, max_pairs: 3, recent: 120, who: 24, relation: 160, max_relations: 3, change: 160, max_changes: 3, name: 24, role: 80, member: 140, voice: 100, world: 160, max_cast: 8 });

// extension_prompt_types / extension_prompt_roles from script.js (not exported via getContext)
export const PROMPT_TYPE = Object.freeze({ NONE: -1, IN_PROMPT: 0, IN_CHAT: 1 });
export const PROMPT_ROLE = Object.freeze({ system: 0, user: 1, assistant: 2 });

export const defaultSettings = Object.freeze({
    // master switches
    enabled: true,
    lemona_only: true, // sleep automatically on any preset that is not Lemona

    // side API
    api_profile: '', // '' = main API
    api_max_tokens: 0, // 0 = automatic (2000, more for lorebooks and casts); any other number is used as is
    output_language: 'preset',

    // insight
    insight_module: true, // the whole 캐릭터 해석 feature; off = no analysis, no insight prompt, no MVU tracking
    insight_enabled: true,
    insight_passes: 'deep', // v2.7: 'deep' = collect, write, edit (3 calls); 'quick' = 1 call
    insight_fallback_depth: 4,
    insight_think_line: false, // v8.0's 🔍 steps (Character, Inside) already cover it
    insight_think_carbon_off: true, // 🔶 Carbon asks for brief thinking: no extra checklist line there

    // long chats
    insight_soft_long: true, // card version in a long chat: deep motives only
    insight_long_chat: 40, // AI replies that count as a long chat
    chat_budget: 24000, // characters of chat history read by the chat analysis

    // 다인봇 / 시뮬봇 / RPG봇
    cast_scene_only: true, // only the people mentioned in the last few messages get full notes
    cast_scan_messages: 4,

    // lorebook in the analysis
    lore_enabled: true,
    lore_include_global: false,
    lore_budget: 12000,

    // MVU
    mvu_enabled: true,
    mvu_inject_rules: true,
    mvu_inject_format: false,
    mvu_max_delta: 10,

    // preset toggles
    toggles_auto_apply: true,
    toggles_keep_on_reload: true, // re-selecting the same preset (a connection profile, say) keeps the current toggles
    toggle_baseline: null, // { preset, snap }: the user's own toggles, restored for characters without a set
    toggle_set_active: false, // the toggles on screen came from a character's set
    model_auto_toggle: true, // 🔷 Argon / 🔶 Carbon / 🟣 Neon / ⚪ Hydrogen / 🎈 Helium follow the connected model
    model_other_off: true, // any other model turns both off
    model_auto_reasoning: true, // reasoning effort follows too, at the level picked per model below
    // v2.2: thinking level per Gemini model. low / medium / high (/ xhigh for Neon, Hydrogen, Helium; minimal for Helium),
    // 'auto' = send nothing (the model's own default), 'keep' = leave SillyTavern's dropdown alone
    model_reasoning: { argon: 'medium', carbon: 'low', neon: 'high', hydrogen: 'high', helium: 'high' },
    model_reasoning_send: true, // add the level to OpenRouter / custom-endpoint requests, which SillyTavern sends without it

    // ban checker
    bans_enabled: true,
    bans_highlight: true,
    bans_auto_fix: false,
    bans_skip: [], // v2.4: words the user told the checker to leave alone (the rule's word, e.g. 미세)

    // repetition
    repeat_enabled: false, // v2.0: opt-in; it adds a note to the prompt, and the preset has its own 🧹
    repeat_window: 6,
    repeat_min_count: 3,
    repeat_max_items: 5,
    repeat_traits: {}, // v2.6: { [avatar]: records } — which repeats the user keeps as the character's own (traits.js)
});

export const state = {
    busy: new Set(),
    mvu: null,
    lemona: false, // active preset looks like Lemona
    sidePrompts: new Set(), // system prompts of our own side generations in flight
    lastGenType: null,
    promptStats: null, // v2.2.1: how much recent chat the last assembled Lemona prompt carried
    stVersion: '', // v2.3.1: SillyTavern version, read once at startup ('' = could not be read)
    habitsDropped: 0, // v2.3: AI habits dropped because recent replies no longer show them
};

export function ctx() {
    return SillyTavern.getContext();
}

export function getSettings() {
    const { extensionSettings } = ctx();
    if (!extensionSettings[MODULE]) extensionSettings[MODULE] = structuredClone(defaultSettings);
    const s = extensionSettings[MODULE];
    for (const key of Object.keys(defaultSettings)) {
        if (!Object.hasOwn(s, key)) s[key] = structuredClone(defaultSettings[key]);
    }
    // v1.8.0: 2000 used to be the fixed default and silently got raised; it now means "automatic"
    if (!s._migrated_180) {
        if (Number(s.api_max_tokens) === 2000) s.api_max_tokens = 0;
        s._migrated_180 = true;
    }
    // v1.9.0: Lemona v8.0's reasoning already walks through the character; the extra line is opt-in now
    if (!s._migrated_190) {
        s.insight_think_line = false;
        s._migrated_190 = true;
    }
    // v2.0: the extension stays a side tool. The chat-made breaker note is the one thing that wrote into
    // every prompt on its own, so it starts off once; turning it back on is one click.
    if (!s._migrated_200) {
        s.repeat_enabled = false;
        s._migrated_200 = true;
    }
    return s;
}

/** Response length for a side call: the user's number when set, otherwise `auto`. */
export function sideMaxTokens(auto = 2000) {
    const n = Number(getSettings().api_max_tokens);
    // Thinking models (Gemini 3/4, o-series, Claude with thinking) spend the response length on
    // thinking first; 2000 left them no room for the answer, which came back empty or cut off.
    // The cap costs nothing unless it is used.
    return n > 0 ? n : Math.max(auto, AUTO_SIDE_TOKENS);
}

export const AUTO_SIDE_TOKENS = 8192;

/**
 * {{char}} and {{user}} only. SillyTavern's substituteParams also runs {{setvar}}, {{addvar}} and
 * friends, so card or lorebook text sent to an analysis call could change the chat's variables.
 */
export function safeSub(text) {
    const c = ctx();
    const charName = c.name2 ?? currentCharacter()?.char?.name ?? '{{char}}';
    const userName = c.name1 ?? '{{user}}';
    return String(text ?? '')
        .replace(/\{\{\s*char\s*\}\}|<bot>|<char>/gi, () => charName) // a function, so a name holding $ is not read as a pattern
        .replace(/\{\{\s*user\s*\}\}|<user>/gi, () => userName);
}

export function saveSettings() {
    ctx().saveSettingsDebounced();
}

// ---------------------------------------------------------------- small helpers

export function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
}

export function cleanText(value, max) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Text reduced to its letters and digits, to look a quote up whatever its spacing and punctuation. */
export function normalizeQuote(text) {
    return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export function toPercent(value, fallback) {
    const n = Number(value);
    const v = value === null || value === undefined || value === '' || !Number.isFinite(n) ? fallback : n;
    return clamp(Math.round(v), 0, 100);
}

export function esc(text) {
    return String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function toast(type, msg, title = '레모나', opts = {}) {
    return toastr[type](msg, title, opts);
}

/** Runs fn once at a time per key; shows errors as toasts. */
/**
 * True while another extension is still producing this message. ST-Background-Reply tags an in-flight
 * reply with extra.bg_reply (on the message and on its swipe_info entry) and shows "..." until text arrives.
 */
export function isInFlight(message) {
    if (!message || typeof message !== 'object') return false;
    if (message.extra?.bg_reply) return true;
    const info = Array.isArray(message.swipe_info) ? message.swipe_info[message.swipe_id ?? 0] : null;
    return !!info?.extra?.bg_reply;
}

/** A finished story message: not a system line, not empty, not a placeholder someone is still filling. */
export function isStoryMessage(message) {
    return !!message && !message.is_system && !!message.mes && message.mes !== '...' && !isInFlight(message);
}

/**
 * v2.2.1: a story message that can still be read back, including one a memory extension hid after
 * summarising it (ST marks hidden messages is_system). Narrator / comment / ST notices carry extra.type
 * and stay out. For reading only (analysis, long-chat count, repetition).
 */
export function isReadableMessage(message) {
    if (isStoryMessage(message)) return true;
    if (!message?.is_system || message.extra?.type || message.extra?.isSmallSys || message.name === 'SillyTavern System') return false;
    return !!message.mes && message.mes !== '...' && !isInFlight(message);
}

/**
 * Which chat and character are open. Long side calls compare this before and after: with a
 * background-reply extension the user (or its notification dock) can switch chats mid-call, and a
 * result written then would land on the wrong character or chat.
 */
export function chatIdentity() {
    const c = ctx();
    const cur = currentCharacter();
    return `${c.getCurrentChatId?.() ?? ''}\u0000${cur?.char?.avatar ?? cur?.char?.name ?? ''}`;
}

/** Marks an error as "the request was cancelled", which is routine rather than a failure. */
export class CancelledError extends Error {
    constructor(message = '요청이 중단됐어요. 정지 버튼을 눌렀거나, 답변 생성 중에 채팅을 옮기면 같이 멈춰요. 다시 눌러 주세요.') {
        super(message);
        this.name = 'CancelledError';
    }
}

export async function guarded(key, fn) {
    if (state.busy.has(key)) return undefined;
    state.busy.add(key);
    document.dispatchEvent(new CustomEvent('lemona:busy'));
    try {
        return await fn();
    } catch (e) {
        if (e?.name === 'CancelledError') {
            console.info(LOG, key, 'cancelled');
            if (!e.silent) toast('info', e.message, '레모나', { timeOut: 7000 });
            return undefined;
        }
        console.error(LOG, key, e);
        toast('error', String(e?.message ?? e) + (e?.cause ? ` (${e.cause?.message ?? e.cause})` : ''), '레모나 오류', { timeOut: 10000 });
        return undefined;
    } finally {
        state.busy.delete(key);
        document.dispatchEvent(new CustomEvent('lemona:busy'));
    }
}

export function extractJson(reply) {
    const cleaned = String(reply ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
        .replace(/```(?:json)?/gi, '')
        .trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    const cut = '응답이 중간에 잘렸거나 형식이 깨졌어요. 서랍 🔌 보조 API의 응답 길이를 늘리고 다시 해 보세요.';
    if (!cleaned) throw new Error('AI가 빈 답을 보냈어요. 생각(추론)하느라 응답 길이를 다 썼을 수 있어요. 서랍 🔌 보조 API의 응답 길이를 0(자동)으로 두거나 늘려 주세요.');
    // A bare array ([{…}, …]) is accepted too
    const as = cleaned.indexOf('[');
    const ae = cleaned.lastIndexOf(']');
    if (as !== -1 && ae > as && (start === -1 || as < start)) {
        try {
            return JSON.parse(cleaned.slice(as, ae + 1));
        } catch { /* fall back to the object */ }
    }
    if (start === -1 || end <= start) throw new Error(cut);
    try {
        return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
        throw new Error(cut);
    }
}

// ---------------------------------------------------------------- character storage

/** { id, char } for the open 1:1 character, or null (group chat / none). */
export function currentCharacter() {
    const c = ctx();
    if (c.groupId || c.characterId === undefined || c.characterId === null) return null;
    const char = c.characters?.[Number(c.characterId)];
    return char ? { id: c.characterId, char } : null;
}

/**
 * The character whose reply is being written: the open 1:1 character, or in a group the member whose turn
 * it is (SillyTavern sets characterId only while that member's reply is generated). Null otherwise.
 */
export function speakingCharacter() {
    const c = ctx();
    if (!c.groupId) return currentCharacter();
    if (c.characterId === undefined || c.characterId === null) return null;
    const char = c.characters?.[Number(c.characterId)];
    return char ? { id: c.characterId, char } : null;
}

export async function ensureFullCharacter() {
    const cur = currentCharacter();
    if (!cur) return null;
    const { unshallowCharacter } = ctx();
    if (typeof unshallowCharacter === 'function') {
        try {
            await unshallowCharacter(cur.id);
        } catch (e) {
            console.warn(LOG, 'unshallowCharacter failed', e);
        }
    }
    return currentCharacter();
}

export function readCharData(cur = currentCharacter()) {
    const ext = cur?.char?.data?.extensions ?? {};
    const data = ext[EXT_FIELD] && typeof ext[EXT_FIELD] === 'object' ? { ...ext[EXT_FIELD] } : {};
    // null = deleted by the user, so the old field must not bring it back
    if (data.insight === undefined && ext[LEGACY_FIELD]) data.insight = ext[LEGACY_FIELD];
    return data;
}

/** True when `next` puts an object where `prev` holds null (or another non-object), at any depth. */
function fillsEmptySlot(prev, next) {
    const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
    if (!isObj(prev) || !isObj(next)) return false;
    return Object.keys(next).some(k => isObj(next[k]) && k in prev && (!isObj(prev[k]) || fillsEmptySlot(prev[k], next[k])));
}

export async function writeCharData(patch) {
    const cur = currentCharacter();
    if (!cur) throw new Error('1:1 채팅에서 캐릭터를 연 상태여야 해요.');
    const data = { ...readCharData(), ...patch };
    // Deleted parts stay as null: SillyTavern merges this object into the card file, so a key that is
    // simply left out keeps its old value there and comes back after a restart
    const twice = fillsEmptySlot(cur.char.data?.extensions?.[EXT_FIELD], data);
    await ctx().writeExtensionField(cur.id, EXT_FIELD, data);
    // SillyTavern's merge turns "null, then an object" into an empty {}; the second write fills it
    if (twice) await ctx().writeExtensionField(cur.id, EXT_FIELD, data);
}

export function requireCharacter() {
    const cur = currentCharacter();
    if (!cur) toast('warning', '1:1 채팅에서 캐릭터를 연 상태에서 사용해 주세요. (그룹에서는 미리 저장해 둔 캐해를 멤버 차례마다 넣어요)');
    return cur;
}

// ---------------------------------------------------------------- chat metadata

export function getMeta() {
    const { chatMetadata } = ctx();
    if (!chatMetadata) return {};
    chatMetadata[META_KEY] ??= {};
    return chatMetadata[META_KEY];
}

export function saveMeta() {
    const c = ctx();
    (c.saveMetadataDebounced ?? c.saveMetadata)?.();
}

// ---------------------------------------------------------------- message text

/**
 * Blanks out non-story parts of a reply (thinking, MVU blocks, code, HTML tags, status line)
 * with spaces of equal length, so offsets still match the original text.
 */
export function maskNonStory(text, { blocks = false } = {}) {
    const blank = m => m.replace(/[^\n]/g, ' ');
    let out = String(text ?? '')
        .replace(/<(think|thinking|thinkingProcess|UpdateVariable|StatusPlaceHolderImpl|status_current_variables?)\b[^>]*>[\s\S]*?<\/\1>/gi, blank)
        .replace(/<UpdateVariable>[\s\S]*$/i, blank) // unterminated block at the end
        .replace(/```[\s\S]*?```/g, blank);
    if (blocks) out = maskHtmlBlocks(out, blank).replace(/^[ \t]*\|.*\|[ \t]*$/gm, blank); // + markdown table rows
    return out
        .replace(/<[^>\n]{1,200}>/g, blank)
        .replace(/^\s*\[[^\]\n]*(?:년|월|°C|AM|PM|오전|오후)[^\]\n]*\]\s*$/gm, blank); // Lemona status line
}

/**
 * Blanks block-level HTML (an external status window or choice panel) together with its text.
 * A block holding most (over 80%) of the reply's text is the story's own styling and stays.
 */
function maskHtmlBlocks(text, blank) {
    const solid = s => s.replace(/<[^>]*>/g, '').replace(/\s/g, '').length;
    const total = solid(text);
    const re = /<(\/?)(div|details|table|section|aside|style)\b[^>]*>/gi;
    const open = [];
    let out = text, m;
    while ((m = re.exec(text))) {
        const tag = m[2].toLowerCase();
        if (!m[1]) { open.push({ tag, at: m.index }); continue; }
        const i = open.map(o => o.tag).lastIndexOf(tag);
        if (i === -1) continue;
        const { at } = open[i];
        open.length = i;
        const block = text.slice(at, re.lastIndex);
        if (tag === 'style' || solid(block) * 5 <= total * 4) out = out.slice(0, at) + blank(block) + out.slice(re.lastIndex);
    }
    return out;
}

/** Assistant messages (newest last) that are real character replies. */
/** In a group, the reply was written by this character. Always true in a 1:1 chat. */
export function wroteBy(message, char) {
    if (!ctx().groupId || !char) return true;
    return message.original_avatar ? message.original_avatar === char.avatar : message.name === char.name;
}

/** The latest `limit` replies; in a group only those of the member whose turn it is. */
export function recentReplies(limit) {
    const { chat } = ctx();
    const char = speakingCharacter()?.char;
    const out = [];
    for (let i = (chat?.length ?? 0) - 1; i >= 0 && out.length < limit; i--) {
        const m = chat[i];
        if (!m || m.is_user || !isReadableMessage(m) || !wroteBy(m, char)) continue;
        out.unshift({ id: i, text: m.mes });
    }
    return out;
}
