// v2.7: the reading of a single character, done properly. Three calls instead of one: collect what the
// card really says, write the reading from it, then have it edited by someone looking for clichés.
// Every line carries the words it rests on. They are looked up in the source here, so a quote the model
// made up does not count, and a line without one stays out of the prompt until the user ticks it.
// Model-facing text is English.

import { sideGenerate } from './api.js';
import { CancelledError, chatIdentity, cleanText, ensureFullCharacter, extractJson, getSettings, LOG, normalizeQuote, safeSub, sideMaxTokens, toast } from './core.js';
import { analyzeChatEvolution, analyzeCurrentCharacter, languageLine, normalizeProfile, RECOMMEND_SHAPE, RECOMMEND_SPEC, readingText, storyExcerpt, storyLength } from './insight.js';
import { normalizeKind } from './cast.js';
import { collectLore } from './lore.js';
import { mvuActive } from './mvu.js';
import { CARD_LABEL_EN, cardParts } from './traits.js';

/** `when`: the line is about a situation or a person, named in its own box. `label` goes into the prompt. */
export const PARTS = Object.freeze([
    { key: 'core', title: '핵심', help: '이 캐릭터를 움직이는 것', max: 2, len: 200, label: 'Core' },
    { key: 'voice', title: '말투', help: '어떻게 말하는지', max: 3, len: 160, label: 'Speech' },
    { key: 'never', title: '절대 안 할 행동', help: '하면 딴사람이 되는 것', max: 3, len: 140, label: 'Would not' },
    { key: 'react', title: '상황별 반응', help: '이럴 때 이렇게 나와요', max: 6, len: 140, when: '상황 (예: 거짓말을 들켰을 때)' },
    { key: 'people', title: '사람마다 다른 태도', help: '이 사람 앞에서만 다른 점', max: 4, len: 140, when: '이름' },
]);
const PART = Object.fromEntries(PARTS.map(p => [p.key, p]));
const WHEN_MAX = 40;
const QUOTE_MAX = 160;

// ---------------------------------------------------------------- data

/**
 * from: a card part's label or '채팅' (quote found there), 'canon' (known from the original work),
 * 'guess' (nothing found), 'mine' (the user wrote it).
 */
export function normalizeDeep(raw) {
    const items = [];
    const seen = new Set();
    for (const r of Array.isArray(raw?.items) ? raw.items : []) {
        const part = PART[r?.part];
        const text = cleanText(r?.text, part?.len);
        if (!part || !text || seen.has(text) || items.filter(i => i.part === part.key).length >= part.max) continue;
        const when = part.when ? cleanText(r.when, WHEN_MAX) : '';
        if (part.when && !when) continue;
        seen.add(text);
        items.push({ part: part.key, when, text, from: cleanText(r.from, 12) || 'guess', quote: cleanText(r.quote, QUOTE_MAX), use: !!r.use });
    }
    return items.length ? { items } : null;
}

/** Where a quote really stands: the label of the part that holds it, or ''. */
export function findQuote(quote, sources) {
    // "…" joins two pieces of the same text
    const bits = String(quote ?? '').split(/…|\.{3,}/).map(normalizeQuote).filter(Boolean);
    if (!bits.length || bits.join('').length < 4 || bits.some(b => b.length < 2)) return '';
    return sources.find(s => bits.every(b => s.norm.includes(b)))?.label ?? '';
}

function toItem(raw, sources) {
    const from = findQuote(raw?.quote, sources);
    return { ...raw, from: from || (raw?.basis === 'canon' ? 'canon' : 'guess'), quote: from ? raw.quote : '', use: !!from };
}

// ---------------------------------------------------------------- prompts

const PRINCIPLES = [
    'The reading is for a writer who already has the card open. A line earns its place only when it tells them something they would otherwise miss or get wrong.',
    '- The test for every line: would it also fit another character with the same tags? If so it is not finished. Find what is particular to this one, or leave the line out.',
    '- No formula. Do not assume a mask with something softer behind it. Many people are what they look like. If the card shows no gap between outside and inside, there is none; never add loneliness, a wound, a hidden kindness, or a fear of being abandoned that the card does not give.',
    '- Contempt, greed, laziness, vanity, cheerfulness, or cruelty can be the whole reason. Keep them at the strength the card writes; do not soften or excuse them.',
    '- Write what can be seen or heard: what they do, say, refuse, pay attention to. No personality types, no archetype names, no lone adjectives, no literary phrasing.',
    '- Do not repeat looks, age, job, or backstory the writer can read in the card. Use them to work out behaviour.',
    '- A character from an existing work is the canon character as the card sets them. Where the card is short, use what canon actually shows, if you know it well, and mark it "canon". The card wins where it rewrites canon.',
    '- A <lorebook> is part of the card. Never describe {{user}} or decide what {{user}} does.',
].join('\n');

const ITEM_SPEC = [
    'Each item is {"part","when","text","basis","quote"}.',
    `- part "core" (1-${PART.core.max}): what this person is after or cannot leave alone, and how that steers their choices.`,
    `- part "voice" (1-${PART.voice.max}): how they talk. Sentence length, politeness level and when it slips, what they avoid saying, how they dodge, tease, order, or go quiet. Describe the pattern; do not list catchphrases.`,
    `- part "never" (1-${PART.never.max}): something a careless writer would make them do that would turn them into someone else.`,
    `- part "react" (3-${PART.react.max}): what they do in one kind of moment. "when" names it in a few words. Choose the moments that show most about this character, such as being angry, liking someone, being refused, being caught out, being praised, losing, being bored, someone else getting hurt.`,
    `- part "people" (0-${PART.people.max}): how they differ around one person from the card or lorebook. "when" is that person's name. Never {{user}}. None if the card names nobody.`,
    '- basis: "card" when words in the card or lorebook show it, "canon" when only the original work does, "guess" when you worked it out yourself. An honest guess is welcome; a guess passed off as "card" is not.',
    '- quote: for "card", the words it rests on, copied exactly from the source in the source\'s own language, 5-25 words, one continuous stretch. Otherwise "".',
    `Length limits in characters: ${PARTS.map(p => `${p.key} ${p.len}`).join(', ')}, when ${WHEN_MAX}, quote ${QUOTE_MAX}.`,
].join('\n');

const ITEM_SHAPE = '{"part":"react","when":"...","text":"...","basis":"card","quote":"..."}';

const KIND_SPEC = 'kind: "single" if the card is one character, "multi" if it plays a fixed group of named characters, "sim" if {{char}} is a narrator, a world, or a setting where people come and go, "rpg" if it runs like a game with quests, stats, or a system window.';

const STORY_RULES = [
    'This character is deep into a roleplay. <story_so_far> holds its latest part and <current_reading> the reading used until now. Describe {{char}} as they are NOW.',
    '- Where the story has visibly changed them, the story wins over the card. Such lines use basis "chat" with a quote copied from the story. A change stays made; never walk them back toward the card.',
    '- Keep lines of the current reading that still hold, word for word. Growth adds to a person; it does not erase the old habit.',
    '- Judge {{char}} by what {{char}} did and said. {{user}}\'s lines are context only. The way recent replies are written is not evidence of character: a gesture the writer keeps repeating is a writing habit.',
    '- What {{char}} believes about someone comes only from what {{char}} saw or heard, even when it is wrong.',
    '- "changes": 0-3 lines, each how {{char}} now acts differently from the card and what in the story caused it. Under 160 characters each. Empty when nothing has changed.',
].join('\n');

const JSON_ONLY = 'Output ONLY one JSON object, no commentary, no code fence, in this shape:';

function mvuSpec(on) {
    return on ? '- base_crack: 0-100, how much of what they keep to themselves normally shows. pairs: 0-2 pairs of their own values that collide in the card, each {"a","b","lean","behavior"} (a and b 1-4 words; lean 0-100 toward a; behavior: what they visibly do when the two collide).' : '';
}

function shape({ kind, story, mvu, recommend }) {
    return `{${kind ? '"kind":"single",' : ''}"items":[${ITEM_SHAPE}]${story ? ',"changes":["..."]' : ''}${mvu ? ',"base_crack":20,"pairs":[{"a":"...","b":"...","lean":60,"behavior":"..."}]' : ''}${recommend ? `,"recommend":${RECOMMEND_SHAPE}` : ''}}`;
}

// open: nothing is known about this card yet, so its kind and the preset switches are asked for too
function collectPrompt({ story, open, lang }) {
    return [
        'You prepare source notes for a character reading in interactive fiction. Do not interpret yet. Find the passages that show how {{char}} behaves, and copy them.',
        '- quotes: 12-30 passages copied exactly, each one continuous stretch of 5-30 words, from every part of the source. Take what is particular to this person before what is typical of the type. Lines of dialogue and small actions in the greetings and examples are strong evidence, because they show how the person talks and moves.',
        '- about: "drive", "speech", "reaction", "person", or "limit" (what they refuse or never do).',
        '- particular: 2-4 short observations of what sets {{char}} apart from others of the same type, including anything in the card that goes against the type.',
        story ? '- <story_so_far> is a source too. Also copy passages where {{char}} acts differently from the card.' : '',
        open ? `- ${KIND_SPEC}\n${RECOMMEND_SPEC}` : '',
        lang,
        JSON_ONLY,
        `{${open ? '"kind":"single",' : ''}"quotes":[{"about":"speech","quote":"..."}],"particular":["..."]${open ? `,"recommend":${RECOMMEND_SHAPE}` : ''}}`,
    ].filter(Boolean).join('\n');
}

function writePrompt({ story, open, mvu, quick, lang }) {
    return [
        'You write character readings for interactive fiction, so another writer can keep {{char}} recognisable in scenes the card never mentions.',
        PRINCIPLES,
        story ? STORY_RULES : '',
        ITEM_SPEC,
        mvuSpec(mvu),
        quick && open ? `- ${KIND_SPEC} If it is not "single", give "kind" and an empty "items".\n${RECOMMEND_SPEC}` : '',
        quick ? '' : '<source_notes> holds passages already found in the source. Build on them, and go back to the source for anything they miss.',
        lang,
        JSON_ONLY,
        shape({ kind: quick && open, story, mvu, recommend: quick && open }),
    ].filter(Boolean).join('\n');
}

function editPrompt({ story, mvu, lang }) {
    return [
        "You are a strict editor. Someone else wrote <draft>, a reading of {{char}}. Check every line against the source and return the corrected list.",
        PRINCIPLES,
        story ? STORY_RULES : '',
        'For each line:',
        '- Generic, or fits the type rather than the person: rewrite it from something particular in the source, or remove it.',
        '- The quote does not show what the line claims: find words that do, or change basis to "guess" and empty the quote.',
        '- Says more than the source does, softer than the source, or adds a wound or tenderness: cut it back.',
        '- Says the same as another line, or only repeats the card: remove the weaker one.',
        '- Already right: keep it word for word.',
        'Then add what is missing: a side of the character the source clearly shows and the draft leaves out. Do not fill places for the sake of it.',
        ITEM_SPEC,
        mvuSpec(mvu),
        lang,
        JSON_ONLY,
        shape({ story, mvu }),
    ].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------- running it

const MOVED = '그사이 다른 채팅으로 옮겨서 분석을 멈췄어요. 그 채팅으로 돌아가서 다시 해 주세요.';

/** The card, its lorebook and (for this chat's version) the story, as sent and as searched for quotes. */
async function readSources(cur, { story = null } = {}) {
    const CAP = { 설명: 12000, '대사 예시': 5000 };
    const parts = cardParts(cur).filter(p => p.label !== '캐해' && p.label !== '로어북').map(p => ({ ...p, text: p.text.slice(0, CAP[p.label] ?? 3000) }));
    // Many alternate greetings would crowd out the description
    const kept = parts.filter((p, i) => p.label !== '다른 인사말' || parts.slice(0, i).filter(x => x.label === p.label).length < 3);
    const lore = await collectLore(cur.char, story ? { ...getSettings(), lore_budget: Math.min(Number(getSettings().lore_budget) || 12000, 6000) } : getSettings());
    const text = [
        `<character_card>\n## Name\n${cur.char.name}\n\n${kept.map(p => `## ${CARD_LABEL_EN[p.label] ?? p.label}\n${p.text}`).join('\n\n')}\n</character_card>`,
        lore.text,
        story && `<story_so_far messages="${story.used} of ${story.total}, most recent">\n${story.text}\n</story_so_far>`,
    ].filter(Boolean).join('\n\n');
    const sources = [...kept, { label: '로어북', text: lore.text }, { label: '채팅', text: story?.text }]
        .filter(s => s.text)
        .map(s => ({ label: s.label, norm: normalizeQuote(safeSub(s.text)) }));
    return { text, sources, lore, empty: !kept.length && !lore.text };
}

const itemLine = i => JSON.stringify({ part: i.part, ...(i.when ? { when: i.when } : {}), text: i.text });

/**
 * Reads a single character. A card that turns out to be a cast or a world goes to the older analysis.
 * @param {{ chat?: boolean, kind?: string|null, prev?: any, onStep?: (text: string) => void }} [opts]
 *   chat: read this chat too and return this chat's version. prev: the reading so far; lines the user wrote are kept.
 */
export async function analyzeDeep({ chat = false, kind = null, prev = null, onStep } = {}) {
    const asCast = k => (chat ? analyzeChatEvolution() : analyzeCurrentCharacter({ kind: k }));
    if (kind && normalizeKind(kind) !== 'single') return asCast(kind);
    const cur = await ensureFullCharacter();
    if (!cur) throw new Error('1:1 채팅에서 캐릭터를 연 상태여야 해요.');
    if (chat && storyLength() < 5) throw new Error('채팅이 아직 짧아요. AI 답변이 5개 넘게 쌓인 뒤에 해 주세요.');
    const s = getSettings();
    const quick = s.insight_passes === 'quick';
    const where = chatIdentity();
    const mvu = mvuActive();
    const story = chat ? storyExcerpt(Math.max(4000, Number(s.chat_budget) || 24000)) : null;
    const src = await readSources(cur, { story });
    if (src.empty && !chat) throw new Error('카드에 적힌 내용이 없어서 분석할 수 없어요.');
    const read = src.lore.used ? `카드와 로어북 ${src.lore.used}개 항목` : '카드';
    const open = !chat || !prev;
    const isCast = r => open && !kind && normalizeKind(r.kind) !== 'single';
    const opts = { story: chat, open, mvu, quick, lang: `${languageLine(s)} Quotes stay in the source's own language.` };
    const ask = async (system, extra, step) => {
        onStep?.(step);
        const reply = await sideGenerate(system, [src.text, ...extra, 'Output the JSON object only.'].filter(Boolean).join('\n\n'), { maxTokens: sideMaxTokens(4000) });
        if (chatIdentity() !== where) throw new CancelledError(MOVED);
        return extractJson(reply) ?? {};
    };

    const old = prev?.deep?.items ?? [];
    const mine = old.filter(i => i.from === 'mine');
    // Switched off by the user: kept in the editor, but not passed on as true
    const told = mine.filter(i => i.use);
    const context = [
        chat && prev ? `<current_reading>\n${prev.deep ? [...old.filter(i => i.use && i.from !== 'mine').map(itemLine), ...prev.changes.map(c => `changed: ${c}`)].join('\n') : readingText(prev)}\n</current_reading>` : '',
        told.length ? `<author_notes>\nWritten by the user and true. Do not contradict or repeat them.\n${told.map(itemLine).join('\n')}\n</author_notes>` : '',
    ];

    let first = {};
    let notes = '';
    if (!quick) {
        first = await ask(collectPrompt(opts), [], `1/3 ${chat ? '카드와 채팅' : read}에서 근거 문장을 모으는 중…`);
        if (isCast(first)) return asCast(first.kind);
        const quotes = (Array.isArray(first.quotes) ? first.quotes : []).filter(q => findQuote(q?.quote, src.sources)).slice(0, 40);
        const particular = (Array.isArray(first.particular) ? first.particular : []).map(p => cleanText(p, 300)).filter(Boolean).slice(0, 5);
        notes = `<source_notes>\n${quotes.map(q => `- (${cleanText(q.about, 20)}) "${cleanText(q.quote, 300)}"`).join('\n')}\n${particular.map(p => `- What sets them apart: ${p}`).join('\n')}\n</source_notes>`;
    }
    let result = await ask(writePrompt(opts), [...context, notes], quick ? `${chat ? '카드와 채팅' : read}을 읽고 쓰는 중…` : '2/3 근거를 바탕으로 캐해를 쓰는 중…');
    if (quick && isCast(result)) return asCast(result.kind);
    if (!Array.isArray(result.items) || !result.items.length) throw new Error('분석 결과가 비어 있어요. 다시 시도해 주세요.');
    if (!quick) {
        try {
            const draft = JSON.stringify({ items: result.items, ...(chat ? { changes: result.changes } : {}), ...(mvu ? { base_crack: result.base_crack, pairs: result.pairs } : {}) });
            const edited = await ask(editPrompt(opts), [...context, notes, `<draft>\n${draft}\n</draft>`], '3/3 뻔하거나 지어낸 부분을 거르는 중…');
            if (Array.isArray(edited.items) && edited.items.length) result = { ...result, ...edited };
            else throw new Error('empty edit');
        } catch (err) {
            if (err?.name === 'CancelledError') throw err;
            // The draft is a finished reading; losing it over the last step would waste two calls
            console.warn(LOG, 'insight edit step failed', err);
            toast('warning', '마지막 거르기 단계가 실패해서 거르기 전 결과를 보여 드려요. 뻔한 줄이 섞였을 수 있어요.', '레모나', { timeOut: 9000 });
        }
    }

    const items = result.items.map(r => {
        const item = toItem(r, src.sources);
        // A line carried over from the reading so far keeps what the user decided about it
        const same = old.find(o => o.part === item.part && o.text === cleanText(r?.text, 400));
        return same ? { ...same } : item;
    });
    const profile = normalizeProfile({
        kind: 'single',
        deep: { items: [...mine, ...items] },
        changes: chat ? result.changes : [],
        pairs: mvu ? result.pairs : [],
        base_crack: mvu ? result.base_crack : prev?.base_crack,
        recommend: open ? (quick ? result : first).recommend : prev.recommend,
        based_on: story ? { messages: story.used, total: story.total } : null,
        lore: src.lore.used ? { books: src.lore.books, used: src.lore.used } : null,
    });
    if (!profile.deep) throw new Error('분석 결과가 비어 있어요. 다시 시도해 주세요.');
    return profile;
}

/** Rewrites one line the way the user asks. Their word is the evidence, so the result counts as theirs. */
export async function redoItem(items, index, hint, { chat = false } = {}) {
    const cur = await ensureFullCharacter();
    const item = items[index];
    if (!cur || !item) return null;
    const where = chatIdentity();
    const story = chat ? storyExcerpt(8000) : null;
    const src = await readSources(cur, { story });
    const wish = cleanText(hint, 300);
    const system = [
        'You rewrite one line of a character reading for interactive fiction.',
        PRINCIPLES,
        ITEM_SPEC,
        wish
            ? "<user_wish> is how the user sees {{char}}. It is true, even where the card says otherwise. Work out what it means for this line, in this character's own way, and do not simply restate it."
            : 'The user did not like this line. Find a different, more particular angle on the same part.',
        'Keep the same "part"; keep "when" unless the wish changes it. Do not repeat the other lines.',
        `${languageLine(getSettings())} Quotes stay in the source's own language.`,
        JSON_ONLY,
        ITEM_SHAPE,
    ].join('\n');
    const reply = await sideGenerate(system, [
        src.text,
        `<other_lines>\n${items.filter((x, i) => i !== index && x.text).map(itemLine).join('\n')}\n</other_lines>`,
        `<line>\n${itemLine(item)}\n</line>`,
        wish && `<user_wish>\n${wish}\n</user_wish>`,
        'Output the JSON object only.',
    ].filter(Boolean).join('\n\n'), { maxTokens: sideMaxTokens(1500) });
    if (chatIdentity() !== where) throw new CancelledError(MOVED);
    const got = extractJson(reply) ?? {};
    const next = normalizeDeep({ items: [toItem({ ...got, part: item.part, when: got.when || item.when }, src.sources)] })?.items[0];
    if (!next) throw new Error('AI의 답이 비어 있어요. 다시 눌러 주세요.');
    return wish ? { ...next, from: 'mine', use: true } : next;
}

// ---------------------------------------------------------------- prompt text

/**
 * The lines that go into <character_insight>. Facts only, no instructions, and never the quotes:
 * a quoted line of dialogue would come back as a catchphrase.
 * soft: card version in a long chat, where reactions to people and moments may have moved on.
 */
export function deepLines(deep, { soft = false } = {}) {
    const out = [];
    for (const p of PARTS) {
        if (soft && p.when) continue;
        for (const i of deep.items) {
            if (i.part !== p.key || !i.use) continue;
            out.push(`- ${p.label ?? (p.key === 'people' ? `With ${i.when}` : `Moment (${i.when})`)}: ${i.text}`);
        }
    }
    return out;
}
