// Repetition breaker: finds phrases recent replies keep leaning on and retires them for the next reply,
// in the same spirit as Lemona's 「🧹 반복 끊기」 entry but built from this chat.
//
// v2.3: one reinforcing loop starts with a single repeat (Xu et al., "Learning to Break the Loop", NeurIPS
// 2022), so the same move is caught across its surface forms:
//   Korean   — particles stripped, predicates reduced to their stem (올렸다 / 올리며 → 올리다)
//   English  — inflections folded (smirked / smirking → smirk)
//   Japanese / Chinese — no spaces, so character n-grams (as in character-level metrics for Japanese,
//              arXiv 2502.09316), katakana folded to hiragana and traditional to simplified
// Wordings the card itself gives (a catchphrase, a mannerism in the description) may be the character's
// voice rather than a habit: they are held back and the user picks (v2.6, traits.js). Openings and closings are compared as well as phrases, since a
// repeated sentence shape is a habit even when the words change (Shaib et al., EMNLP 2024).

import { sideGenerate } from './api.js';
import { chatIdentity, cleanText, ctx, currentCharacter, ensureFullCharacter, extractJson, getMeta, getSettings, guarded, maskNonStory, recentReplies, saveMeta, state, toast } from './core.js';
import { compose, decompose, isHangulSyllable, kanaFold, KO_PARTICLES, scriptOf, toSimplified } from './lang.js';
import { maskDialogue } from './bans.js';
import { collectLore } from './lore.js';
import { MOVES, showsMove } from './moves.js';
import { detectLemona, presetBreakerOn } from './preset.js';
import { cardParts, recordFor, traitRecords, writeRecord } from './traits.js';

// Josa that are also verb endings (보이며, 웃으나, 좋아) are left to the predicate rule
const PARTICLES = KO_PARTICLES.filter(p => !['이며', '이고', '이나', '나', '야', '아'].includes(p));
const STOP = new Set(
    (`그 그는 그가 그의 그를 그녀 그녀는 그녀가 그녀의 그녀를 그들 이 저 것 수 듯 때 더 좀 안 못 또 다시 다 잘 왜 뭐 네 응 아 어 음 그래 그냥 정말 너무 아주 조금 이미 아직 그리고 하지만 그런데 그러나 그래서 있었다 없었다 했다 했고 하는 하고 있는 있던 없는 같은 같았다 같이 위해 대해 통해 보다 보며 듯이 것이다 것이었다 거였다 말했다 물었다 대답했다 ` +
        // v2.3: the same grammar words after stem folding (했다 → 하다)
        `하다 있다 없다 같다 되다 않다 싶다 주다 지다 말다 말하다 묻다 대답하다 그러다 이다 아니다 ` +
        // English function words: grammar every reply needs ("could have", "had been", "did not") is never a habit
        `the a an and or but nor so yet for of to in on at by with from into onto upon about over under after before since until than as like off out up down through across against between without within around
        i me my mine myself you your yours yourself he him his himself she her hers herself it its itself we us our ours ourselves they them their theirs themselves one ones
        this that these those there here then now when where while what which who whom whose why how if because though although just only even still also too very really much more most less least such some any no not never nothing anything something everything all each every both either neither other another same own
        is am are was were be been being have has had having do does did doing done will would shall should can could may might must ought
        isn wasn weren aren don doesn didn hasn haven hadn won wouldn shouldn couldn can't don't didn't wasn't isn't won't wouldn't couldn't shouldn't i'm it's that's he's she's they're you're we're i'd he'd she'd i'll
        said says say asked ask told tell looked look went go got get made make let back again away once`).split(/\s+/).filter(Boolean),
);

// ---------------------------------------------------------------- folding words to a shared form

// Endings after a predicate stem (two syllables first, then one; a two-syllable word only takes the safe ones,
// so nouns such as 바다 or 모자 keep their last syllable)
const KO_END2 = ['면서', '지만', '는데', '도록', '려고', '다가', '더니', '듯이'];
const KO_END1 = new Set(['다', '며', '고', '서', '게', '는', '니', '면', '지', '던', '자', '듯', '채']);
const KO_END1_SHORT = new Set(['고', '며', '게', '지', '면', '서']);
// Vowels that only appear contracted with the past -었/-였: 렸 → 리, 봤 → 보, 줬 → 주, 했 → 하
const UNCONTRACT = { 6: 20, 9: 8, 14: 13, 1: 0 };
const JONG_SS = 20; // ㅆ
const LINK_VOWELS = new Set([0, 4, 6, 18]); // 아 어 여 으 (no final): 웃으며, 지어

/** A Korean word folded to its noun or predicate stem (입꼬리를 → 입꼬리, 올렸다 → 올리다). */
export function koFold(tok) {
    const syl = [...tok];
    if (!syl.length || !syl.every(isHangulSyllable)) return tok;
    for (const p of PARTICLES) if (tok.length > p.length + 1 && tok.endsWith(p)) return tok.slice(0, -p.length);
    let stem;
    if (syl.length >= 3 && KO_END2.some(e => tok.endsWith(e))) stem = syl.slice(0, -2);
    else if (syl.length >= 3 && KO_END1.has(syl.at(-1))) stem = syl.slice(0, -1);
    else if (syl.length === 2 && KO_END1_SHORT.has(syl[1])) stem = syl.slice(0, -1);
    else if (syl.length === 2 && syl[1] === '다' && decompose(syl[0]).jong === JONG_SS) stem = syl.slice(0, -1); // 봤다, 했다 (바다 has no past ㅆ)
    else return tok;
    const d = decompose(stem.at(-1));
    if (d.jong === JONG_SS) {
        if (stem.length >= 2 && d.cho === 11 && [0, 4, 6].includes(d.jung)) stem = stem.slice(0, -1); // 웃었 → 웃
        else stem[stem.length - 1] = compose({ cho: d.cho, jung: UNCONTRACT[d.jung] ?? d.jung, jong: 0 }); // 올렸 → 올리, 갔 → 가
    } else if (stem.length >= 2 && d.cho === 11 && d.jong === 0 && LINK_VOWELS.has(d.jung)) {
        stem = stem.slice(0, -1); // 웃으 → 웃
    }
    return `${stem.join('')}다`;
}

/** An English word folded to a rough stem (smiled / smiling / smiles → smil, tugged → tug). */
export function enFold(word) {
    const w = word.toLowerCase();
    let s = w;
    if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
    else if (s.length > 4 && s.endsWith('ied')) s = `${s.slice(0, -3)}y`;
    else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
    else if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
    else if (s.length > 3 && s.endsWith('s') && !/(?:ss|us|is)$/.test(s)) s = s.slice(0, -1);
    if (s !== w && /([bdgklmnprt])\1$/.test(s)) s = s.slice(0, -1);
    if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
    return s;
}

// Characters that are grammar, not content, in Chinese and Japanese (pronouns, particles, aspect markers)
const ZH_FUNC = new Set([...'的了是在着地得一不他她它我你们这那就也都和与把被说道过个上下来去有没很还又么吗呢吧啊里自己']);
const JA_PRON = /彼女|彼ら|彼|私|俺|僕|あなた|君/g;
const SENT_END = /[.!?…。！？\n]/;

function isCjkText(text) {
    let cjk = 0;
    let letters = 0;
    for (const ch of text) {
        const s = scriptOf(ch);
        if (!s) continue;
        letters++;
        if (s === 'han' || s === 'kana') cjk++;
    }
    return letters > 0 && cjk * 2 > letters;
}

/**
 * The units a reply is compared in: words (Korean, English, …) or characters (Chinese, Japanese).
 * Each unit: { raw, norm, content, cut } where `cut` marks a sentence break before it.
 */
function unitsOf(text, names = new Set(), { card = false } = {}) {
    const t = card ? text : maskNonStory(text, { blocks: true });
    if (isCjkText(t)) {
        const out = [];
        let cut = false;
        for (const ch of t.replace(JA_PRON, m => '\u3000'.repeat(m.length))) {
            const s = scriptOf(ch);
            if (!s && !/\p{N}/u.test(ch)) {
                if (SENT_END.test(ch) || /[、，,；;：:「」『』"“”]/.test(ch)) cut = true;
                continue;
            }
            const norm = toSimplified(kanaFold(ch));
            const content = (s === 'han' && !ZH_FUNC.has(norm)) || /[ァ-ヺー]/.test(ch);
            out.push({ raw: ch, norm, content, cut });
            cut = false;
        }
        return { cjk: true, units: out };
    }
    let end = 0;
    const units = [...t.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)].map(m => {
        const raw = m[0];
        const cut = SENT_END.test(t.slice(end, m.index)); // a sentence is one wording: the next one is judged on its own
        end = m.index + raw.length;
        const low = raw.toLowerCase();
        const norm = /[가-힣]/.test(raw) ? koFold(raw) : /[a-z]/i.test(raw) ? enFold(raw) : low;
        const content = norm.length >= 2 && !STOP.has(low) && !STOP.has(norm) && !names.has(low) && !names.has(norm);
        return { raw, norm, content, cut };
    });
    return { cjk: false, units };
}

const RANGE = { false: [2, 4], true: [4, 6] }; // words, characters
const joinKey = (win, cjk) => win.map(u => u.norm).join(cjk ? '' : ' ');
/** Only the words that carry meaning, so "그는 혀를 찼다" and "혀를 찼다" are the same wording. */
const contentKey = ({ units, cjk }) => joinKey(units.filter(u => u.content), cjk);
const joinRaw = (win, cjk) => win.map(u => u.raw).join(cjk ? '' : ' ');

/** n-gram windows worth counting: at least two content units, a content unit at one end, no sentence break inside. */
function* windows({ cjk, units }) {
    const [lo, hi] = RANGE[cjk];
    for (let n = lo; n <= hi; n++) {
        for (let i = 0; i + n <= units.length; i++) {
            const win = units.slice(i, i + n);
            if (win.slice(1).some(u => u.cut)) continue;
            if (win.filter(u => u.content).length < 2) continue;
            if (!win[0].content && !win[n - 1].content) continue;
            yield { i, n, win, key: joinKey(win, cjk) };
        }
    }
}

function nameSet() {
    const c = ctx();
    return new Set([c.name1, c.name2].filter(Boolean).flatMap(n => String(n).split(/\s+/)).map(n => toSimplified(kanaFold(n)).toLowerCase()));
}

// Card text the phrases are checked against, cached until the card, the 캐해 or a name changes
let cardCache = { sig: null, keys: new Set(), lines: [], moves: new Map() };
function cardVoice(names) {
    const parts = cardParts();
    const sig = JSON.stringify([parts, [...names]]);
    if (cardCache.sig !== sig) {
        const keys = new Set();
        const lines = [];
        const moves = new Map();
        for (const { label, text, about } of parts) {
            for (const part of text.split(/\n{2,}/)) for (const w of windows(unitsOf(part, names, { card: true }))) keys.add(w.key);
            for (const raw of text.split(/(?<=[.!?…。！？])\s*|\n+/)) {
                const line = raw.trim();
                if (!/[\p{L}\p{N}]/u.test(line)) continue;
                lines.push({ label, about, text: line, ...unitsOf(line, names, { card: true }) });
                // A line that describes the character wins over a greeting that happens to show the move
                for (const m of MOVES) if ((!moves.has(m) || (about && !moves.get(m).about)) && showsMove(m, line)) moves.set(m, { source: label, quote: line, about });
            }
        }
        cardCache = { sig, keys, lines, moves };
    }
    return cardCache;
}

/** A Korean predicate's stem (차다 → 차), or '' for anything else. */
const stemOf = u => (u.norm !== u.raw && u.norm.endsWith('다') && isHangulSyllable(u.norm[0]) ? u.norm.slice(0, -1) : '');

/** The same word in another form. The card describes ("혀를 차는 버릇"), the story tells ("혀를 찼다"). */
function sameWord(a, b) {
    if (a.norm === b.norm) return true;
    const x = stemOf(a);
    const y = stemOf(b);
    return (!!x && b.raw.startsWith(x)) || (!!y && a.raw.startsWith(y));
}

/** Longest run of characters two Chinese / Japanese texts share, counted in content characters. */
function sharedRun(a, b) {
    let best = 0;
    for (let i = 0; i < a.length; i++) {
        for (let j = 0; j < b.length; j++) {
            let n = 0;
            let content = 0;
            while (i + n < a.length && j + n < b.length && a[i + n].norm === b[j + n].norm) content += Number(a[i + n++].content);
            if (n >= 2 && content >= 2) best = Math.max(best, content);
        }
    }
    return best;
}

/** The card line that gives this wording: at least two content words, and half of them. */
function cardLineFor({ cjk, units }, lines) {
    const mine = units.filter(u => u.content);
    if (mine.length < 2) return null;
    let best = null;
    let score = 0;
    for (const line of lines) {
        if (line.cjk !== cjk) continue;
        const hit = cjk ? sharedRun(units, line.units) : mine.filter(u => line.units.some(v => v.content && sameWord(u, v))).length;
        if (hit < 2 || hit / mine.length < 0.5) continue;
        const n = hit + (line.about ? 0.5 : 0);
        if (n > score) {
            best = line;
            score = n;
        }
    }
    return best && { source: best.label, quote: best.text };
}

/** A wording that shows a move the card describes (비웃음을 띤다 → 입꼬리를 올렸다). */
function cardMoveFor(text, moves) {
    for (const [m, from] of moves) if (from.about && showsMove(m, text)) return { source: from.source, quote: from.quote };
    return null;
}

/** Sentences of a reply as unit lists (for openings and closings). */
function sentencesOf(text, names) {
    const t = maskNonStory(text, { blocks: true }).trim();
    return t.split(/(?<=[.!?…。！？])\s*|\n+/).map(s => s.trim()).filter(s => /[\p{L}\p{N}]/u.test(s)).map(s => ({ text: s, ...unitsOf(s, names) }));
}

function edgeKey(sentence) {
    if (!sentence) return '';
    const content = sentence.units.filter(u => u.content);
    if (sentence.cjk) return content.length >= 3 ? content.slice(0, 3).map(u => u.norm).join('') : '';
    return content.length >= 2 ? content.slice(0, 2).map(u => u.norm).join(' ') : '';
}

function closingKey(sentence) {
    if (!sentence) return '';
    const content = sentence.units.filter(u => u.content);
    if (sentence.cjk) return content.length >= 3 ? content.slice(-3).map(u => u.norm).join('') : '';
    return content.length >= 2 ? content.slice(-2).map(u => u.norm).join(' ') : '';
}

/**
 * v2.5: stock moves most of the recent replies make, whatever the wording. A smile now and then is
 * normal, so this asks for more replies than a repeated phrase does.
 */
function detectMoves(replies, minCount, cardMoves) {
    const need = Math.min(replies.length, Math.max(minCount + 1, Math.ceil(replies.length * 0.6)));
    const told = replies.map(r => maskDialogue(maskNonStory(r.text, { blocks: true })));
    return MOVES
        .map(m => ({ move: m, phrase: m.label, note: m.note, kind: 'move', key: m.label, trait: cardMoves.get(m) ?? null, count: told.filter(t => showsMove(m, t)).length }))
        .filter(e => e.count >= need)
        .sort((a, b) => b.count - a.count);
}

/**
 * Every repeat in the last N replies, with the card line it may come from (`trait`).
 * Local and free.
 */
function findRepeats() {
    const s = getSettings();
    const replies = recentReplies(Number(s.repeat_window) || 6);
    if (replies.length < 3) return [];
    const minCount = Math.min(Number(s.repeat_min_count) || 3, replies.length);
    const names = nameSet();
    const { keys: fromCard, lines, moves: cardMoves } = cardVoice(names);
    const touchesName = key => [...names].some(n => n.length >= 2 && (key.includes(n) || n.includes(key)));

    const parsed = replies.map(r => unitsOf(r.text, names));
    const df = new Map(); // key -> replies containing it
    for (const p of parsed) {
        const seen = new Set();
        for (const w of windows(p)) {
            if (seen.has(w.key)) continue;
            seen.add(w.key);
            df.set(w.key, (df.get(w.key) ?? 0) + 1);
        }
    }
    const frequent = [...df.entries()].filter(([k, n]) => n >= minCount && !touchesName(k)).map(([k]) => k);

    // merge overlapping frequent n-grams into maximal runs, so one repeated sentence is reported once
    const runsOf = keys => {
        const runs = new Map(); // normalized run -> { sample, cjk, units, replies:Set }
        parsed.forEach((p, ri) => {
            const { units, cjk } = p;
            const covered = new Array(units.length).fill(false);
            for (const w of windows(p)) if (keys.has(w.key)) covered.fill(true, w.i, w.i + w.n);
            const cap = cjk ? 12 : 8;
            for (let i = 0; i < units.length; ) {
                if (!covered[i]) {
                    i++;
                    continue;
                }
                let j = i + 1;
                while (j < units.length && covered[j] && !units[j].cut) j++;
                const span = units.slice(i, Math.min(j, i + cap));
                const key = joinKey(span, cjk);
                const e = runs.get(key) ?? { sample: joinRaw(span, cjk) + (j - i > cap ? ' …' : ''), cjk, units: span, replies: new Set() };
                e.replies.add(ri);
                runs.set(key, e);
                i = j;
            }
        });
        const found = [...runs.entries()].map(([key, e]) => ({ key, sample: e.sample, cjk: e.cjk, units: e.units, count: e.replies.size })).filter(e => e.count >= minCount);
        return found.filter(a => !found.some(b => b !== a && b.key.length > a.key.length && b.count >= a.count && b.key.includes(a.key)));
    };
    // The card's own wordings are run on their own, so they never drag a real habit next to them along
    const own = new Set(frequent.filter(k => fromCard.has(k)));
    let found = runsOf(new Set(frequent.filter(k => !own.has(k)))).map(e => ({ ...e, trait: cardLineFor(e, lines) ?? cardMoveFor(e.sample, cardMoves) }));
    if (own.size) {
        for (const e of runsOf(own)) {
            if (found.some(f => f.trait && f.key.includes(e.key))) continue;
            found.push({ ...e, trait: cardLineFor(e, lines) ?? cardMoveFor(e.sample, cardMoves) ?? { source: '카드', quote: '' } });
        }
    }
    found.sort((a, b) => b.count - a.count || b.key.length - a.key.length);

    // One habit, one line: the wider move replaces its own wording, unless the wording is all there is.
    // A move only the greeting shows says little about the character, so it does not hide a wording.
    const moves = detectMoves(replies, minCount, cardMoves).filter(m => !found.some(e => e.count >= m.count && showsMove(m.move, e.sample)));
    found = found.filter(e => !moves.some(m => (!m.trait || m.trait.about) && showsMove(m.move, e.sample)));
    const out = [
        ...moves.filter(m => !m.trait).slice(0, 2),
        ...moves.filter(m => m.trait).slice(0, 2),
        ...found.map(e => ({ phrase: e.sample, count: e.count, kind: 'phrase', key: contentKey(e), trait: e.trait })),
    ];

    // repeated openings and closings: the same first / last content words
    const edges = replies.map(r => sentencesOf(r.text, names));
    const tally = (pick, kind) => {
        const m = new Map();
        for (const sents of edges) {
            const sent = pick(sents);
            const key = kind === 'opening' ? edgeKey(sent) : closingKey(sent);
            if (!key) continue;
            const e = m.get(key) ?? { count: 0, sample: sent.text.slice(kind === 'opening' ? 0 : -40).slice(0, 40), sent };
            e.count++;
            m.set(key, e);
        }
        return [...m.entries()].filter(([, e]) => e.count >= minCount).map(([key, e]) => {
            const content = e.sent.units.filter(u => u.content);
            const n = e.sent.cjk ? 3 : 2;
            const units = kind === 'opening' ? content.slice(0, n) : content.slice(-n);
            return { phrase: e.sample, count: e.count, kind, key, trait: cardLineFor({ cjk: e.sent.cjk, units }, lines) ?? cardMoveFor(units.map(u => u.raw).join(e.sent.cjk ? '' : ' '), cardMoves) };
        });
    };
    const closings = tally(sents => sents.at(-1), 'closing');
    // every one of the latest replies ends on a question (to {{user}}, usually)
    const asks = edges.slice(-minCount).every(sents => /[?？]["'”’」』)\]]*$/.test(sents.at(-1)?.text ?? ''));
    if (asks) closings.push({ phrase: '매번 질문으로 끝나요', count: minCount, kind: 'question', key: '', trait: null });
    const ends = [...tally(sents => sents[0], 'opening'), ...closings];
    // An opening or closing cut out of a phrase the card gives is that phrase
    for (const e of ends) if (e.key && !e.trait) e.trait = out.find(r => r.kind === 'phrase' && r.trait && r.key.includes(e.key))?.trait ?? null;
    return [...ends, ...out];
}

/** What a decision is stored under: a stock move by its name, any wording by its folded content words. */
const recordKey = r => ({ kind: r.kind === 'move' ? 'move' : 'text', key: r.key, label: r.phrase });

/**
 * v2.6: the repeats sorted by what to do with them. One that the card (or the AI check) ties to the
 * character is only avoided once the user says so.
 * @returns {{ avoid: object[], ask: object[] }}
 */
export function reviewRepeats() {
    const records = traitRecords();
    const avoid = [];
    const ask = [];
    for (const r of findRepeats()) {
        const rec = r.key ? recordFor(recordKey(r), records) : null;
        const item = { ...r, ai: rec?.ai ?? '', why: rec?.why ?? '', picked: rec?.pick === 'avoid' };
        if (rec?.pick === 'keep') continue;
        if (!item.picked && (item.trait || item.ai === 'trait')) ask.push(item);
        else avoid.push(item);
    }
    // The same words as an opening and as a phrase are one question
    const once = ask.filter((r, i) => !ask.some((o, j) => j !== i && o.kind !== 'move' && r.kind !== 'move' && (o.key === r.key ? j < i : o.key.includes(r.key))));
    return { avoid: avoid.slice(0, Number(getSettings().repeat_max_items) || 5), ask: once.slice(0, 6) };
}

/**
 * What the next reply is asked to avoid.
 * @returns {{ phrase:string, count:number, kind:'phrase'|'opening'|'closing'|'question'|'move', note?:string }[]}
 */
export function detectRepeats() {
    return reviewRepeats().avoid;
}

/** The user's decision about a repeat or an AI-found habit: 'avoid' (it is a habit) or 'keep' (it is the character). */
export function decideRepeat(item, pick) {
    writeRecord(recordKey(item), { pick, label: item.phrase });
}

// ---------------------------------------------------------------- AI habits (stored per chat)

export function getHabits() {
    const h = getMeta().habits;
    return Array.isArray(h) ? h : [];
}

export function setHabits(list) {
    getMeta().habits = list.slice(0, 5);
    saveMeta();
    document.dispatchEvent(new CustomEvent('lemona:habits'));
}

/** AI-found habits in the shape decisions use. The card check runs on the example the AI quoted. */
export function reviewHabits() {
    const list = getHabits();
    if (!list.length) return { send: [], ask: [] };
    const names = nameSet();
    const { lines, moves } = cardVoice(names);
    const records = traitRecords();
    const send = [];
    const ask = [];
    list.forEach((h, index) => {
        const ex = unitsOf(h.example || h.habit, names);
        const item = { ...h, index, kind: 'habit', phrase: h.example || h.habit, key: contentKey(ex) || joinKey(ex.units, ex.cjk) };
        const pick = recordFor(recordKey(item), records)?.pick;
        if (pick === 'keep') return;
        item.trait = h.example ? cardLineFor(ex, lines) ?? cardMoveFor(h.example, moves) : null;
        if (pick !== 'avoid' && (item.trait || h.ai === 'trait')) ask.push(item);
        else send.push({ ...item, picked: pick === 'avoid' });
    });
    return { send, ask };
}

/** True when a reply still shows the habit's example (half of its word pairs or character runs). */
function exampleSeen(example, replies, names) {
    const ex = unitsOf(example, names);
    const keys = new Set([...windows(ex)].filter(w => w.n === RANGE[ex.cjk][0]).map(w => w.key));
    if (!keys.size) for (const u of ex.units) if (u.content) keys.add(u.norm);
    if (!keys.size) return true; // nothing to look for: keep it
    const need = Math.max(1, Math.ceil(keys.size / 2));
    return replies.some(r => {
        const p = unitsOf(r.text, names);
        const have = new Set([...windows(p)].map(w => w.key));
        for (const u of p.units) have.add(u.norm);
        let hit = 0;
        for (const k of keys) if (have.has(k)) hit++;
        return hit >= need;
    });
}

/**
 * v2.3: a habit found long ago stops being sent once recent replies no longer show it, so an old
 * habit does not keep narrowing the writing. Habits get a grace period of one window after they are found.
 * @returns {number} how many were dropped
 */
export function pruneHabits() {
    const list = getHabits();
    if (!list.length) return 0;
    const now = ctx().chat?.length ?? 0;
    const win = Math.max(6, Number(getSettings().repeat_window) || 6);
    let changed = false;
    const replies = recentReplies(win);
    const names = nameSet();
    const keep = list.filter(h => {
        if (typeof h.at !== 'number') {
            h.at = now; // saved before v2.3: start counting from here
            changed = true;
            return true;
        }
        if (now - h.at < win * 2) return true;
        return !!h.example && exampleSeen(h.example, replies, names);
    });
    const dropped = list.length - keep.length;
    if (dropped) {
        state.habitsDropped = (state.habitsDropped ?? 0) + dropped;
        setHabits(keep);
    } else if (changed) {
        saveMeta();
    }
    return dropped;
}

const CARD_RULE = [
    'A <character_card> is given when there is one. Say for each item where it comes from, in "from":',
    '"trait" = the card calls for it: a catchphrase, verbal tic, mannerism, job, body, object, or a temperament that plainly shows itself this way.',
    '"habit" = the writer\'s own stock wording. A loose fit is not enough: a cold character need not narrow their eyes in every reply.',
    'In "why", give the reason in one short Korean sentence (under 60 characters), naming the card trait when there is one.',
].join(' ');

/** The open character's card (and lorebook) for the side API, or ''. */
async function cardForAi() {
    const cur = await ensureFullCharacter();
    if (!cur) return '';
    const text = cardParts(cur).filter(p => p.label !== '로어북').map(p => `## ${CARD_LABEL_EN[p.label] ?? p.label}\n${p.text.slice(0, 8000)}`).join('\n\n').slice(0, 16000);
    const lore = await collectLore(cur.char, { ...getSettings(), lore_budget: 6000 });
    return text || lore.text ? `<character_card>\n${text}\n</character_card>${lore.text ? `\n\n${lore.text}` : ''}\n\n` : '';
}
const CARD_LABEL_EN = { 설명: 'Description', 성격: 'Personality', 시나리오: 'Scenario', '첫 인사말': 'First message', '다른 인사말': 'Another greeting', '대사 예시': 'Example dialogue', 캐해: 'Reading notes' };

/** Why the list is not being sent right now, or '' when it is. */
export function breakerIdle() {
    if (!getSettings().repeat_enabled) return 'off';
    return detectLemona() && presetBreakerOn() ? 'preset' : '';
}

const HABIT_SYSTEM = [
    'You review a long roleplay written by a novelist and find the habits that recent replies keep leaning on.',
    'A habit is a recurring move, not a single word: a gesture or reaction that keeps coming back (a smirk, a sigh, a hand through the hair), a sentence shape, the way replies open or end, a stock line, a running comparison, the same kind of inner thought.',
    'Only report habits that appear in at least three of the replies. Ignore names, the setting, and facts of the story.',
    CARD_RULE,
    'For each habit give: habit (one short English sentence describing the move in general terms, so a writer can avoid it and its nearest variants) and example (a short quote from the replies, in the original language), then from and why as described above.',
    'Report at most 3, most noticeable first. If there is no clear habit, return an empty list.',
    'Output ONLY one JSON object, no commentary, no code fence: {"habits":[{"habit":"...","example":"...","from":"habit","why":"..."}]}',
].join('\n');

export async function analyzeHabits() {
    return guarded('habits', async () => {
        if (ctx().groupId) {
            toast('info', '그룹 채팅에서는 AI로 버릇 찾기를 쓸 수 없어요. 반복 끊기를 켜 두면 멤버마다 따로 찾아서 피해요.');
            return [];
        }
        const replies = recentReplies(Math.max(6, Number(getSettings().repeat_window) || 6));
        if (replies.length < 3) {
            toast('info', 'AI 답변이 3개 이상 쌓이면 분석할 수 있어요.');
            return [];
        }
        const body = replies.map((r, i) => `<reply n="${i + 1}">\n${maskNonStory(r.text, { blocks: true }).trim().slice(0, 3000)}\n</reply>`).join('\n\n');
        const pending = toast('info', '최근 답변의 버릇을 찾는 중…', '레모나', { timeOut: 0, extendedTimeOut: 0 });
        const where = chatIdentity();
        try {
            const card = await cardForAi();
            const reply = await sideGenerate(HABIT_SYSTEM, `${card}${body}\n\nOutput the JSON object only.`);
            // Habits are stored per chat: after a switch they would describe the wrong one
            if (chatIdentity() !== where) {
                toast('warning', '그사이 다른 채팅으로 옮겨서 결과를 버렸어요. 그 채팅으로 돌아가서 다시 눌러 주세요.', '레모나', { timeOut: 9000 });
                return [];
            }
            const parsed = extractJson(reply);
            const habits = (Array.isArray(parsed?.habits) ? parsed.habits : [])
                .map(h => ({ habit: cleanText(h?.habit, 200), example: cleanText(h?.example, 80), at: ctx().chat?.length ?? 0, ai: h?.from === 'trait' ? 'trait' : 'habit', why: cleanText(h?.why, 120) }))
                .filter(h => h.habit);
            state.habitsDropped = 0;
            setHabits(habits);
            if (!habits.length) {
                toast('info', '뚜렷한 버릇이 없어요.');
                return habits;
            }
            const { send, ask } = reviewHabits();
            const idle = breakerIdle();
            toast('success', [
                `버릇 ${habits.length}개를 찾았어요.`,
                ask.length ? `${ask.length}개는 캐릭터 특성 같아서, 피할지 골라 주세요 (서랍 🔁 반복 끊기).` : '',
                !send.length ? '' : idle === 'off' ? '「반복 표현 피하게 하기」가 꺼져 있어서 아직 AI에게 알리지 않아요. 켜면 피하게 할게요.' : idle === 'preset' ? '프리셋의 「🧹 반복 끊기」가 켜져 있는 동안은 확장 쪽을 쉬어요.' : `${ask.length ? '나머지는 ' : ''}다음 답변부터 피하게 할게요.`,
            ].filter(Boolean).join(' '), '레모나', { timeOut: 9000 });
            return habits;
        } finally {
            toastr.clear(pending);
        }
    });
}

// ---------------------------------------------------------------- second check: habit or character?

const TRAIT_SYSTEM = [
    'You review a long roleplay. A program found wordings and gestures that recent replies keep reusing. Decide for each one whether the character card is the reason.',
    CARD_RULE,
    'The "seen in the card" line is a rough word match by the program and can be wrong; judge by meaning.',
    'Keep the numbers. Output ONLY one JSON object, no commentary, no code fence: {"items":[{"i":1,"from":"trait","why":"..."}]}',
].join('\n');

/** Asks the side API about every undecided repeat. The verdict is shown and sorts the list; the user still picks. */
export async function checkTraits() {
    return guarded('traits', async () => {
        const cur = currentCharacter();
        if (!cur) {
            toast('info', '1:1 채팅에서만 확인할 수 있어요.');
            return 0;
        }
        const { avoid, ask } = reviewRepeats();
        const items = [...ask, ...avoid.filter(r => r.key && !r.picked)];
        if (!items.length) {
            toast('info', '확인할 반복이 없어요.');
            return 0;
        }
        const pending = toast('info', `반복 ${items.length}개를 카드와 맞춰 보는 중…`, '레모나', { timeOut: 0, extendedTimeOut: 0 });
        const where = chatIdentity();
        try {
            const card = await cardForAi();
            if (!card) {
                toast('info', '카드에 적힌 내용이 없어서 맞춰 볼 수 없어요.');
                return 0;
            }
            const list = items.map((r, i) => `${i + 1}. ${r.kind === 'move' ? r.note : `"${r.phrase}"`} (in ${r.count} recent replies)${r.trait?.quote ? `\n   seen in the card: "${r.trait.quote.slice(0, 200)}"` : ''}`).join('\n');
            const reply = await sideGenerate(TRAIT_SYSTEM, `${card}<repeats>\n${list}\n</repeats>\n\nOutput the JSON object only.`);
            if (chatIdentity() !== where) {
                toast('warning', '그사이 다른 채팅으로 옮겨서 결과를 버렸어요. 그 채팅으로 돌아가서 다시 눌러 주세요.', '레모나', { timeOut: 9000 });
                return 0;
            }
            const parsed = extractJson(reply);
            const got = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
            let traits = 0;
            let read = 0;
            for (const g of got) {
                const item = items[Number(g?.i) - 1];
                if (!item || !['trait', 'habit'].includes(g?.from)) continue;
                writeRecord(recordKey(item), { ai: g.from, why: cleanText(g.why, 120) });
                read++;
                if (g.from === 'trait') traits++;
            }
            if (!read) throw new Error('AI의 답에서 판단을 읽지 못했어요. 다시 눌러 보거나, 보조 API를 다른 모델로 바꿔 보세요.');
            toast('success', `${read}개를 확인했어요. 캐릭터 특성 ${traits}개, 글버릇 ${read - traits}개로 봤어요. 목록에서 골라 주세요.`);
            return read;
        } finally {
            toastr.clear(pending);
        }
    });
}

// ---------------------------------------------------------------- prompt

export function buildBreakerNote(repeats, habits) {
    if (!repeats.length && !habits.length) return '';
    // v2.0: a list and one line. Voice, overcorrection and the rest are already the preset's rules
    // (🎲, 🚫, 🧹), and Carbon over-weighs whatever is said twice.
    // v2.3: a habit is sent as its description only. Quoting the example puts the very words back in
    // front of the model (Castricato et al., "Suppressing Pink Elephants", 2024).
    const lines = ['[This reply only: recent replies keep reusing these. Use other wording or another beat for them, and never mention this.'];
    let n = 1;
    for (const h of habits) lines.push(`${n++}. ${h.habit}`);
    for (const r of repeats) if (r.kind === 'move') lines.push(`${n++}. ${r.note}`);
    const phrases = repeats.filter(r => r.kind === 'phrase').map(r => `"${r.phrase}"`);
    if (phrases.length) lines.push(`${n++}. Wordings: ${phrases.join(', ')}`);
    const opening = repeats.find(r => r.kind === 'opening');
    if (opening) lines.push(`${n++}. The same opening as before (e.g. "${opening.phrase}")`);
    const closing = repeats.find(r => r.kind === 'closing');
    if (closing) lines.push(`${n++}. The same closing as before (e.g. "${closing.phrase}")`);
    if (repeats.some(r => r.kind === 'question')) lines.push(`${n++}. Ending the reply on a question again`);
    lines[lines.length - 1] += ']';
    return lines.join('\n');
}
