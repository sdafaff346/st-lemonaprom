// v2.6: what a repeated wording may owe to the character rather than to a writing habit.
// The first check is here and free: the card (and the saved 캐해) is read as short labelled parts, so a
// repeat can be shown next to the line it seems to come from. The second check asks the side API (repeat.js).
// Either way the user decides; decisions are kept per character in this browser's extension settings,
// never in the card file, because a shared card would carry wordings from a private chat with it.

import { ctx, getSettings, safeSub, saveSettings, speakingCharacter } from './core.js';
import { loadProfile } from './insight.js';
import { isTechnicalEntry } from './lore.js';

/** Labels of cardParts() for text the model reads. */
export const CARD_LABEL_EN = Object.freeze({ 설명: 'Description', 성격: 'Personality', 시나리오: 'Scenario', '첫 인사말': 'First message', '다른 인사말': 'Another greeting', '대사 예시': 'Example dialogue', 캐해: 'Reading notes' });

const MAX_RECORDS = 80; // per character

/**
 * The parts of a card that say who the character is.
 * `about` marks a description of the character; the others are sample prose, where a stock gesture
 * (a smile in the greeting) says little about them.
 * @returns {{ label: string, text: string, about: boolean }[]}
 */
export function cardParts(cur = speakingCharacter()) {
    const char = cur?.char;
    if (!char) return [];
    const d = char.data ?? {};
    const out = [];
    const add = (label, text, about) => {
        // A card may keep its description in a code block or tags: the words count, the markup does not
        const t = safeSub(text).replace(/```\w*/g, ' ').replace(/<[^>\n]{1,200}>/g, ' ').trim();
        if (t) out.push({ label, text: t, about });
    };
    add('설명', d.description ?? char.description, true);
    add('성격', d.personality ?? char.personality, true);
    add('시나리오', d.scenario ?? char.scenario, false);
    add('첫 인사말', d.first_mes ?? char.first_mes, false);
    for (const g of Array.isArray(d.alternate_greetings) ? d.alternate_greetings : []) add('다른 인사말', g, false);
    add('대사 예시', d.mes_example ?? char.mes_example, false);
    for (const e of Array.isArray(d.character_book?.entries) ? d.character_book.entries : []) {
        if (e?.enabled === false || isTechnicalEntry({ comment: e?.comment || e?.name, key: e?.keys, content: e?.content })) continue;
        add('로어북', e?.content, true);
    }
    const p = loadProfile(cur);
    if (p) {
        // "절대 안 할 행동" is the one part that lists what the character does not do
        const shown = d => (d?.items ?? []).filter(i => i.use && i.part !== 'never').map(i => i.text);
        const deep = p.kind === 'single' ? shown(p.deep) : p.cast.flatMap(m => shown(m.deep));
        add('캐해', [...deep, p.layers.surface, ...p.pairs.map(x => x.behavior), ...p.relations.map(r => r.shows), ...p.cast.flatMap(m => [m.surface, m.voice])].filter(Boolean).join('\n'), true);
    }
    return out;
}

// ---------------------------------------------------------------- decisions, per character

function keyOf(cur) {
    return cur?.char ? String(cur.char.avatar || cur.char.name) : '';
}

/** @returns {{ kind:'text'|'move', key:string, label:string, pick:''|'avoid'|'keep', ai:''|'trait'|'habit', why:string }[]} */
export function traitRecords(cur = speakingCharacter()) {
    const list = getSettings().repeat_traits?.[keyOf(cur)];
    return Array.isArray(list) ? list : [];
}

function put(cur, list) {
    const s = getSettings();
    const all = { ...(s.repeat_traits ?? {}) };
    if (list.length) all[keyOf(cur)] = list;
    else delete all[keyOf(cur)];
    s.repeat_traits = all;
    saveSettings();
}

/** How much of the longer key the shorter one covers when it sits inside it (0 = not inside). */
function overlap(a, b) {
    if (a === b) return 1;
    const [long, short] = a.length >= b.length ? [a, b] : [b, a];
    if (!short) return 0;
    const spaced = long.includes(' ');
    if (!(spaced ? ` ${long} `.includes(` ${short} `) : long.includes(short))) return 0;
    const size = k => (spaced ? k.split(' ').length : k.length);
    return size(short) / size(long);
}

/** The record about this repeat. A wording grows and shrinks as the chat goes on, so half of it is enough. */
export function recordFor({ kind, key }, list = traitRecords()) {
    let best = null;
    let score = 0.49;
    for (const r of list) {
        if (r.kind !== kind) continue;
        const n = kind === 'move' ? Number(r.key === key) : overlap(r.key, key);
        if (n > score) {
            best = r;
            score = n;
        }
    }
    return best;
}

/** Saves a decision ('avoid' | 'keep') or an AI verdict for one repeat. */
export function writeRecord({ kind, key, label }, patch, cur = speakingCharacter()) {
    if (!keyOf(cur) || !key) return;
    const list = traitRecords(cur);
    const old = recordFor({ kind, key }, list);
    const next = { kind, key, label, pick: '', ai: '', why: '', ...(old ?? {}), ...patch };
    // What the user decided outlives an AI verdict nobody acted on
    const rest = list.filter(r => r !== old);
    while (rest.length >= MAX_RECORDS) rest.splice(Math.max(0, rest.findIndex(r => !r.pick)), 1);
    put(cur, [...rest, next]);
}

/** Takes a decision back. An AI verdict stays, so the repeat is asked about again rather than avoided. */
export function undecide(kind, key, cur = speakingCharacter()) {
    put(cur, traitRecords(cur).map(r => (r.kind === kind && r.key === key ? { ...r, pick: '' } : r)).filter(r => r.pick || r.ai));
}

/** Decisions follow a renamed character and leave with a deleted one. */
export function moveRecords(from, to) {
    const all = getSettings().repeat_traits;
    if (!from || !all?.[from]) return;
    const { [from]: list, ...rest } = all;
    getSettings().repeat_traits = to ? { ...rest, [to]: list } : rest;
    ctx().saveSettingsDebounced();
}
