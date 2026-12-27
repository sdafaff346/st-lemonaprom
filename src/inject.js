// Prompt assembly. With the Lemona preset the insight goes right after </realism> and a checklist line
// goes into <thinkingProcess>; with any other preset it falls back to an in-chat extension prompt.

import { chatIdentity, ctx, getSettings, isReadableMessage, PROMPT_ROLE, PROMPT_TYPE, safeSub, speakingCharacter, state } from './core.js';
import { activeProfile as pickProfile, buildInsightPrompt, isLongChatOnCard, thinkLineFor } from './insight.js';
import { buildMvuRulesPrompt, mvuActive, MVU_OUTPUT_FORMAT, readMvuState } from './mvu.js';
import { characterResetOn, detectLemona, fandomOn, isActive, modelToggles, presetBreakerOn } from './preset.js';
import { buildBreakerNote, detectRepeats, pruneHabits, reviewHabits } from './repeat.js';

const KEYS = Object.freeze({
    insight: 'lemona_insight',
    rules: 'lemona_mvu_rules',
    format: 'lemona_mvu_format',
    breaker: 'lemona_breaker',
});

const ANCHORS = ['</realism>', '</narrative>', '</mainInstruction>'];

/** 🔶 Carbon 호환 is on: it asks for brief thinking, so the extra checklist line stays out. */
function carbonOn() {
    return !!modelToggles().carbon?.enabled;
}

function lemonaChatCompletion() {
    return detectLemona() && ctx().mainApi === 'openai';
}

/** Profile for the prompt plus how to phrase it: chat version, card version, or card version softened for a long chat. */
/** What the active Lemona preset switches on that changes how the note reads (🔶 Carbon, 🔧 캐해 리셋). */
export function presetModes() {
    const lemona = detectLemona();
    return { carbon: lemona && carbonOn(), reset: lemona && characterResetOn(), fandom: lemona && fandomOn() };
}

export function insightForPrompt() {
    const s = getSettings();
    if (!s.insight_module || !s.insight_enabled || !speakingCharacter()) return null;
    const active = pickProfile();
    if (!active) return null;
    return { profile: active.profile, opts: { source: active.source, soft: !!s.insight_soft_long && isLongChatOnCard(active, s), ...presetModes() } };
}

export function activeProfile() {
    return insightForPrompt()?.profile ?? null;
}

/** MVU keeps one set of variables per chat, so in a group they could not tell the members apart. */
function mvuFor(profile) {
    return ctx().groupId ? null : readMvuState(profile);
}

export function clearInjection() {
    const { setExtensionPrompt } = ctx();
    for (const key of Object.values(KEYS)) setExtensionPrompt(key, '', PROMPT_TYPE.NONE, 0);
}

/** Extension prompts (everything that is not spliced into the Lemona prompt). Cheap; run before each generation. */
export function refreshInjection() {
    clearInjection();
    if (!isActive()) {
        document.dispatchEvent(new CustomEvent('lemona:injected'));
        return;
    }
    const s = getSettings();
    const c = ctx();
    const sub = t => safeSub(t);
    const ins = insightForPrompt();
    const profile = ins?.profile ?? null;
    const mvuState = mvuFor(profile);

    if (profile && !lemonaChatCompletion()) {
        c.setExtensionPrompt(KEYS.insight, sub(buildInsightPrompt(profile, mvuState, ins.opts)), PROMPT_TYPE.IN_CHAT, Number(s.insight_fallback_depth) || 0, false, PROMPT_ROLE.system);
    }
    if (profile && mvuState && s.mvu_inject_rules) {
        c.setExtensionPrompt(KEYS.rules, sub(buildMvuRulesPrompt(profile, s)), PROMPT_TYPE.IN_CHAT, 0, false, PROMPT_ROLE.system);
        if (s.mvu_inject_format) c.setExtensionPrompt(KEYS.format, MVU_OUTPUT_FORMAT, PROMPT_TYPE.IN_CHAT, 0, false, PROMPT_ROLE.system);
    }
    // The preset's own 🧹 반복 끊기 is on: two breaker notes would stack the same instruction
    if (s.repeat_enabled && speakingCharacter() && !(detectLemona() && presetBreakerOn())) {
        const group = !!c.groupId; // AI habits describe a whole chat, not one member
        if (!group) pruneHabits(); // v2.3: habits recent replies no longer show are not sent any more
        const note = buildBreakerNote(detectRepeats(), group ? [] : reviewHabits().send);
        if (note) c.setExtensionPrompt(KEYS.breaker, sub(note), PROMPT_TYPE.IN_CHAT, 1, false, PROMPT_ROLE.system);
    }
    document.dispatchEvent(new CustomEvent('lemona:injected'));
}

/** Whitespace-collapsed text, so a message is found in the prompt however its line breaks were changed. */
const flat = t => String(t ?? '').replace(/\s+/g, ' ').trim();

/** Up to three 40-character pieces of a message (start, middle, end); finding any one counts as "sent". */
function pieces(text) {
    const t = flat(text);
    if (t.length < 12) return [];
    if (t.length <= 40) return [t];
    const mid = Math.floor(t.length / 2) - 20;
    return [t.slice(0, 40), t.slice(mid, mid + 40), t.slice(-40)];
}

/**
 * v2.2.1: reads (never changes) the assembled prompt and records how many recent replies went in as
 * their original text. A long chat whose prompt holds almost none of them loses its voice to summaries.
 */
export function measurePrompt(chat) {
    const prompt = flat(chat.map(m => (typeof m?.content === 'string' ? m.content : '')).join('\n'));
    if (!prompt) return;
    const sent = m => pieces(m.mes).some(p => prompt.includes(p));
    const all = (ctx().chat ?? []).filter(isReadableMessage);
    const replies = all.filter(m => !m.is_user);
    const recent = replies.slice(-10);
    let original = 0;
    for (const m of all.slice(-60)) if (sent(m)) original += flat(m.mes).length;
    state.promptStats = {
        id: chatIdentity(),
        replies: replies.length,
        checked: recent.length,
        shown: recent.filter(sent).length,
        share: Math.min(100, Math.round((original / prompt.length) * 100)),
    };
}

/** CHAT_COMPLETION_PROMPT_READY: splice into the assembled Lemona prompt. */
export function onPromptReady(eventData) {
    if (state.lastGenType === 'quiet' || !isActive()) return;
    const chat = eventData?.chat;
    if (!Array.isArray(chat) || !lemonaChatCompletion()) return;
    // One of our own side requests (analysis, fix, habits)
    if (state.sidePrompts.size && chat.some(m => typeof m?.content === 'string' && state.sidePrompts.has(m.content))) return;
    const s = getSettings();
    const isText = m => typeof m?.content === 'string';
    const thinkIdx = chat.findIndex(m => isText(m) && m.content.includes('<thinkingProcess>'));
    // Only the real Lemona prompt is measured: another extension's raw request has no story to count
    if (thinkIdx !== -1) measurePrompt(chat);
    const ins = insightForPrompt();
    const profile = ins?.profile ?? null;

    // Already in this prompt (another extension resending an assembled one): never twice
    const inserted = chat.some(m => isText(m) && /<(?:character|world)_insight\b/.test(m.content));
    if (profile && !inserted) {
        const block = { role: 'system', content: safeSub(buildInsightPrompt(profile, mvuFor(profile), ins.opts)) };
        let placed = false;
        for (const anchor of block.content ? ANCHORS : []) {
            const idx = chat.findIndex(m => isText(m) && m.content.includes(anchor));
            if (idx !== -1) {
                chat.splice(idx + 1, 0, block);
                placed = true;
                break;
            }
        }
        if (!placed && block.content && thinkIdx !== -1) chat.splice(thinkIdx, 0, block);
    }

    const thinkAt = chat.findIndex(m => isText(m) && m.content.includes('<thinkingProcess>'));
    if (thinkAt === -1) return;
    let t = chat[thinkAt].content;
    if (profile && !inserted && s.insight_think_line && !(s.insight_think_carbon_off && carbonOn())) {
        const line = safeSub(thinkLineFor(profile));
        t = t.includes('\nNarration is in') ? t.replace('\nNarration is in', () => `${line}\nNarration is in`) : t.replace('</thinkingProcess>', () => `${line.trimStart()}\n</thinkingProcess>`);
    }
    // Any MVU card needs its update block, not only ours
    if (mvuActive()) {
        t = t.replace('Output only the story.', 'Output only the story, then the variable-update block at the very end of the reply.');
    }
    chat[thinkAt].content = t;
}
