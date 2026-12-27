// v2.7: the reading of a card, done properly. Three calls instead of one: collect what the card really
// says, write the reading from it, then have it edited by someone looking for clichés.
// Every line carries the words it rests on. They are looked up in the source here, so a quote the model
// made up does not count, and a line without one stays out of the prompt until the user ticks it.
// v2.8: casts and worlds (다인봇, 시뮬봇, RPG봇) are read the same way, with lines per person and for the world.
// Model-facing text is English.

import { sideGenerate } from './api.js';
import { CancelledError, chatIdentity, cleanText, ensureFullCharacter, extractJson, getSettings, LIMITS, LOG, normalizeQuote, safeSub, sideMaxTokens, toast } from './core.js';
import { languageLine, normalizeProfile, RECOMMEND_SHAPE, RECOMMEND_SPEC, readingText, storyExcerpt, storyLength } from './insight.js';
import { isCastKind, normalizeKind } from './cast.js';
import { collectLore } from './lore.js';
import { mvuActive } from './mvu.js';
import { CARD_LABEL_EN, cardParts } from './traits.js';

/**
 * `when`: the line is about a situation or a person, named in its own box. `label` goes into the prompt.
 * `each`: how many a member of a cast may have; eight people share the note one character has to themselves.
 */
export const PARTS = Object.freeze([
    { key: 'core', title: '핵심', help: '이 캐릭터를 움직이는 것', max: 2, each: 1, len: 200, label: 'Core' },
    { key: 'voice', title: '말투', help: '어떻게 말하는지', max: 3, each: 2, len: 160, label: 'Speech' },
    { key: 'never', title: '절대 안 할 행동', help: '하면 딴사람이 되는 것', max: 3, each: 1, len: 140, label: 'Line they do not cross' },
    { key: 'react', title: '상황별 반응', help: '이럴 때 이렇게 나와요', max: 6, each: 3, len: 140, when: '상황 (예: 거짓말을 들켰을 때)' },
    { key: 'people', title: '사람마다 다른 태도', help: '이 사람 앞에서만 다른 점', max: 4, each: 2, len: 140, when: '이름' },
]);
/** The world of a 시뮬봇 or RPG봇. */
export const WORLD_PARTS = Object.freeze([
    { key: 'stance', title: '세계가 사람을 대하는 방식', help: '무엇을 보상하고 벌하고 무시하는지', max: 2, len: 160, label: 'How the world treats people' },
    { key: 'npc', title: '이름 없는 사람들', help: '그때그때 나오는 인물의 공통점', max: 2, len: 160, label: 'People not listed here' },
    { key: 'tension', title: '세계의 긴장', help: '서로 당기는 세력이나 가치', max: 3, len: 160, when: '무엇과 무엇 (예: 길드와 왕실)' },
]);
/** Which lines a list may hold: one character's, a cast member's, or the world's. */
export const PART_GROUPS = Object.freeze({ single: PARTS, member: PARTS.map(p => ({ ...p, max: p.each })), world: WORLD_PARTS });
const WHEN_MAX = 40;
const QUOTE_MAX = 160;

// ---------------------------------------------------------------- data

/**
 * from: a card part's label or '채팅' (quote found there), 'canon' (known from the original work),
 * 'guess' (nothing found), 'mine' (the user wrote it).
 */
export function normalizeDeep(raw, group = 'single') {
    const items = [];
    const seen = new Set();
    for (const r of Array.isArray(raw?.items) ? raw.items : []) {
        const part = PART_GROUPS[group].find(p => p.key === r?.part);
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

const itemSpec = cast => {
    const [core, voice, never, react, people] = PART_GROUPS[cast ? 'member' : 'single'];
    const upTo = (p, from) => (p.max === from ? String(from) : `${from}-${p.max}`);
    return [
        'Each item is {"part","when","text","basis","quote"}.',
        `- part "core" (${upTo(core, 1)}): what this person is after or cannot leave alone, and how that steers their choices.`,
        `- part "voice" (${upTo(voice, 1)}): how they talk. Sentence length, politeness level and when it slips, what they avoid saying, how they dodge, tease, order, or go quiet. Describe the pattern; do not list catchphrases.`,
        `- part "never" (${upTo(never, cast ? 0 : 1)}): something a careless writer would make them do that would turn them into someone else. Say it as a full sentence about what they do not do.`,
        `- part "react" (${upTo(react, cast ? 1 : 3)}): what they do in one kind of moment. "when" names it in a few words. Choose the moments that show most about this character, such as being angry, liking someone, being refused, being caught out, being praised, losing, being bored, someone else getting hurt.`,
        `- part "people" (0-${people.max}): how they differ around one ${cast ? 'other ' : ''}person from the card or lorebook. "when" is that person's name. Never {{user}}. None if the card ${cast ? 'shows no difference' : 'names nobody'}.`,
        BASIS_SPEC,
        `Length limits in characters: ${PARTS.map(p => `${p.key} ${p.len}`).join(', ')}, when ${WHEN_MAX}, quote ${QUOTE_MAX}.`,
    ].join('\n');
};

const BASIS_SPEC = [
    '- basis: "card" when words in the card or lorebook show it, "canon" when only the original work does, "guess" when you worked it out yourself. An honest guess is welcome; a guess passed off as "card" is not.',
    '- quote: for "card", the words it rests on, copied exactly from the source in the source\'s own language, 5-25 words, one continuous stretch. Otherwise "".',
].join('\n');

const WORLD_SPEC = [
    'world: items about the world itself, in the same {"part","when","text","basis","quote"} form. State what is so in this world, not how to write it. Only what is particular to it; leave out what any world of the genre has.',
    '- part "stance" (0-2): how this world treats people. What it rewards, punishes, or ignores.',
    '- part "npc" (0-2): what people the card does not name have in common here. What they worry about, want, or are wary of.',
    '- part "tension" (0-3): two sides or values that pull against each other. "when" names the two in a few words; the text says where things stand now and how it shows in daily life.',
    `Length limits in characters: ${WORLD_PARTS.map(p => `${p.key} ${p.len}`).join(', ')}.`,
].join('\n');

const castSpec = type => [
    type === 'multi'
        ? `cast: every main character of the group, up to ${LIMITS.max_cast}.`
        : `cast: the recurring people the card or lorebook names, most important first, up to ${LIMITS.max_cast}. Empty if it names nobody. {{char}} is the narrator or the world itself here, not a person to list.`,
    '- name: as the card writes it. aliases: other names, titles, or nicknames the story uses for them (0-4). role: who they are in the story, in a few words, under 80 characters.',
    '- items: this person\'s own lines. Give those who matter most to the story 5-9 items and the others 2-4; a short card gives fewer.',
    '- Read each person on their own first, then compare them. If a line could be moved to another member and still fit, it is not finished.',
    '- Never list {{user}}.',
    type === 'multi' ? '' : WORLD_SPEC,
].filter(Boolean).join('\n');

const ITEM_SHAPE = '{"part":"react","when":"...","text":"...","basis":"card","quote":"..."}';

const KIND_SPEC = 'kind: "single" if the card is one character, "multi" if it plays a fixed group of named characters, "sim" if {{char}} is a narrator, a world, or a setting where people come and go, "rpg" if it runs like a game with quests, stats, or a system window.';

const CAST_STORY = [
    'In the rules above, {{char}} stands for each person of the cast in turn.',
    '- Keep every member of the current reading. "changed": one line under 140 characters on how they now differ from the card and what caused it, or "". Someone who left or died stays, with "changed" saying so.',
    '- Add people who have become recurring in the story or matter to {{user}}, within the member limit.',
    '- "changes" is for the group or the world as a whole; what happened to one person goes into their "changed".',
].join('\n');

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

function shape({ decide, story, cast, mvu, recommend }) {
    const main = cast
        ? `${cast === 'multi' ? '' : '"world":[{"part":"stance","when":"","text":"...","basis":"card","quote":"..."}],'}"cast":[{"name":"...","aliases":[],"role":"..."${story ? ',"changed":""' : ''},"items":[${ITEM_SHAPE}]}]`
        : `"items":[${ITEM_SHAPE}]`;
    return `{${decide ? '"kind":"single",' : ''}${main}${story ? ',"changes":["..."]' : ''}${mvu ? ',"base_crack":20,"pairs":[{"a":"...","b":"...","lean":60,"behavior":"..."}]' : ''}${recommend ? `,"recommend":${RECOMMEND_SHAPE}` : ''}}`;
}

const storyRules = ({ story, cast }) => (!story ? '' : cast ? `${STORY_RULES}\n${CAST_STORY}` : STORY_RULES);

// decide: the card's kind is not known yet. recommend: neither are the preset switches that fit it.
// cast: 'multi' | 'sim' | 'rpg' for a card that is not one person, otherwise ''.
function collectPrompt({ story, decide, recommend, cast, lang }) {
    const many = cast || decide;
    return [
        `You prepare source notes for a character reading in interactive fiction. Do not interpret yet. Find the passages that show how ${cast ? 'the people of this card behave' : '{{char}} behaves'}, and copy them.`,
        '- quotes: 12-30 passages copied exactly, each one continuous stretch of 5-30 words, from every part of the source. Take what is particular to this person before what is typical of the type. Lines of dialogue and small actions in the greetings and examples are strong evidence, because they show how the person talks and moves.',
        many ? `- ${cast ? '' : 'If the card has several people in it: '}up to 60 quotes, spread over every main person and not only the first ones, with "who" naming the person each passage is about. Use "world" for passages about the setting: its rules, its sides, how it treats people.` : '',
        '- about: "drive", "speech", "reaction", "person", or "limit" (what they refuse or never do).',
        `- particular: ${cast ? 'one short observation per main person of what sets them apart from the others' : '2-4 short observations of what sets {{char}} apart from others of the same type'}, including anything in the card that goes against the type.`,
        story ? `- <story_so_far> is a source too. Also copy passages where ${cast ? 'someone' : '{{char}}'} acts differently from the card.` : '',
        decide ? `- ${KIND_SPEC}` : '',
        recommend ? RECOMMEND_SPEC : '',
        lang,
        JSON_ONLY,
        `{${decide ? '"kind":"single",' : ''}"quotes":[{${many ? '"who":"...",' : ''}"about":"speech","quote":"..."}],"particular":["..."]${recommend ? `,"recommend":${RECOMMEND_SHAPE}` : ''}}`,
    ].filter(Boolean).join('\n');
}

function writePrompt(opts) {
    const { decide, recommend, cast, mvu, quick, lang } = opts;
    return [
        `You write character readings for interactive fiction, so another writer can keep ${cast ? 'the people of this card' : '{{char}}'} recognisable in scenes the card never mentions.`,
        PRINCIPLES,
        storyRules(opts),
        cast ? castSpec(cast) : '',
        itemSpec(cast),
        mvuSpec(mvu),
        decide ? `- ${KIND_SPEC} If it is not "single", give "kind"${recommend ? ' and "recommend"' : ''} and an empty "items".` : '',
        recommend ? RECOMMEND_SPEC : '',
        quick ? '' : '<source_notes> holds passages already found in the source. Build on them, and go back to the source for anything they miss.',
        lang,
        JSON_ONLY,
        shape(opts),
    ].filter(Boolean).join('\n');
}

function editPrompt(opts) {
    const { cast, mvu, lang } = opts;
    return [
        `You are a strict editor. Someone else wrote <draft>, a reading of ${cast ? 'the people of this card' : '{{char}}'}. Check every line against the source and return the corrected ${cast ? 'reading, whole, with every member who belongs in it' : 'list'}.`,
        PRINCIPLES,
        storyRules(opts),
        'For each line:',
        '- Generic, or fits the type rather than the person: rewrite it from something particular in the source, or remove it.',
        '- The quote does not show what the line claims: find words that do, or change basis to "guess" and empty the quote.',
        '- Says more than the source does, softer than the source, or adds a wound or tenderness: cut it back.',
        '- Says the same as another line, or only repeats the card: remove the weaker one.',
        cast ? '- Would fit another member just as well, or belongs to another member: rewrite it, move it, or remove it.' : '',
        '- Already right: keep it word for word.',
        `Then add what is missing: ${cast ? 'a main person the draft forgot, or ' : ''}a side of ${cast ? 'someone' : 'the character'} the source clearly shows and the draft leaves out. Do not fill places for the sake of it.`,
        cast ? castSpec(cast) : '',
        itemSpec(cast),
        mvuSpec(mvu),
        lang,
        JSON_ONLY,
        shape(opts),
    ].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------- running it

const MOVED = '그사이 다른 채팅으로 옮겨서 분석을 멈췄어요. 그 채팅으로 돌아가서 다시 해 주세요.';

/** The card, its lorebook and (for this chat's version) the story, as sent and as searched for quotes. */
async function readSources(cur, { story = null } = {}) {
    // The people of a cast are often described one after another: a short cut would lose the last ones
    const CAP = { 설명: 20000, '대사 예시': 5000 };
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

const itemLine = (i, who = '') => JSON.stringify({ ...(who ? { who } : {}), part: i.part, ...(i.when ? { when: i.when } : {}), text: i.text });

const usable = items => (items ?? []).filter(i => i.use && i.text);
const isMine = i => i.from === 'mine';

/** Two members are the same person when one's name is the other's name or alias. */
function samePerson(a, b) {
    const names = m => [m.name, ...(m.aliases ?? [])].map(normalizeQuote).filter(Boolean);
    const [x, y] = [normalizeQuote(a.name), normalizeQuote(b.name)];
    return !!x && !!y && (names(b).includes(x) || names(a).includes(y));
}

/** The cast reading so far, without the user's own lines (those go in as author notes). */
function castReading(prev) {
    const own = items => usable(items).filter(i => !isMine(i)).map(({ part, when, text }) => ({ part, ...(when ? { when } : {}), text }));
    const world = prev.deep ? own(prev.deep.items) : { ...prev.world, tensions: prev.pairs.map(p => `${p.a} / ${p.b}: ${p.behavior}`) };
    return [
        ...(prev.kind === 'multi' ? [] : [`world: ${JSON.stringify(world)}`]),
        ...prev.cast.map(m => JSON.stringify({
            name: m.name,
            aliases: m.aliases,
            role: m.role,
            ...(m.deep ? { items: own(m.deep.items) } : { surface: m.surface, inner: m.inner, voice: m.voice }),
            ...(m.changed ? { changed: m.changed } : {}),
        })),
        ...prev.changes.map(c => `changed: ${c}`),
    ].join('\n');
}

/**
 * Reads the open character's card.
 * @param {{ chat?: boolean, kind?: string|null, prev?: any, onStep?: (text: string) => void }} [opts]
 *   chat: read this chat too and return this chat's version. kind: the card's kind if it is settled.
 *   prev: the reading so far; lines the user wrote are kept.
 */
export async function analyzeDeep({ chat = false, kind = null, prev = null, onStep } = {}) {
    const cur = await ensureFullCharacter();
    if (!cur) throw new Error('1:1 채팅에서 캐릭터를 연 상태여야 해요.');
    if (chat && storyLength() < 5) throw new Error('채팅이 아직 짧아요. AI 답변이 5개 넘게 쌓인 뒤에 해 주세요.');
    const s = getSettings();
    const quick = s.insight_passes === 'quick';
    const where = chatIdentity();
    const story = chat ? storyExcerpt(Math.max(4000, Number(s.chat_budget) || 24000)) : null;
    const src = await readSources(cur, { story });
    if (src.empty && !chat) throw new Error('카드에 적힌 내용이 없어서 분석할 수 없어요.');
    const read = chat ? '카드와 채팅' : src.lore.used ? `카드와 로어북 ${src.lore.used}개 항목` : '카드';
    const open = !chat || !prev;
    let type = kind ? normalizeKind(kind) : open ? null : normalizeKind(prev.kind);
    const cast = () => (isCastKind(type) ? type : '');
    const options = (more = {}) => ({
        story: chat,
        decide: !type,
        recommend: false,
        cast: cast(),
        mvu: !cast() && mvuActive(), // MVU follows one person
        quick,
        lang: `${languageLine(s)} Quotes stay in the source's own language.`,
        ...more,
    });
    const ask = async (system, extra, step) => {
        onStep?.(step);
        // Eight people with quotes take several times the room of one
        const reply = await sideGenerate(system, [src.text, ...extra, 'Output the JSON object only.'].filter(Boolean).join('\n\n'), { maxTokens: sideMaxTokens(cast() ? 16000 : 4000) });
        if (chatIdentity() !== where) throw new CancelledError(MOVED);
        return extractJson(reply) ?? {};
    };
    /** What is known already, in the form that fits the kind. */
    const context = () => {
        if (!prev || isCastKind(prev.kind) !== !!cast()) return [];
        // Switched off by the user: kept in the editor, but not passed on as true
        const told = [
            ...usable(prev.deep?.items).filter(isMine).map(i => itemLine(i, cast() && 'world')),
            ...prev.cast.flatMap(m => usable(m.deep?.items).filter(isMine).map(i => itemLine(i, m.name))),
        ];
        const reading = () => (cast() ? castReading(prev) : prev.deep ? [...usable(prev.deep.items).filter(i => !isMine(i)).map(i => itemLine(i)), ...prev.changes.map(c => `changed: ${c}`)].join('\n') : readingText(prev));
        return [
            chat ? `<current_reading>\n${reading()}\n</current_reading>` : '',
            told.length ? `<author_notes>\nWritten by the user and true. Do not contradict or repeat them.\n${told.join('\n')}\n</author_notes>` : '',
        ];
    };

    let recommend = open ? null : prev.recommend;
    let notes = '';
    if (!quick) {
        const first = await ask(collectPrompt(options({ recommend: open })), [], `1/3 ${read}에서 근거 문장을 모으는 중…`);
        type ??= normalizeKind(first.kind);
        if (open) recommend = first.recommend;
        const quotes = (Array.isArray(first.quotes) ? first.quotes : []).filter(q => findQuote(q?.quote, src.sources)).slice(0, cast() ? 70 : 40);
        const particular = (Array.isArray(first.particular) ? first.particular : []).map(p => cleanText(p, 300)).filter(Boolean).slice(0, cast() ? 10 : 5);
        const about = q => [cast() && cleanText(q.who, 40), cleanText(q.about, 20)].filter(Boolean).join(', ');
        notes = `<source_notes>\n${quotes.map(q => `- (${about(q)}) "${cleanText(q.quote, 300)}"`).join('\n')}\n${particular.map(p => `- What sets them apart: ${p}`).join('\n')}\n</source_notes>`;
    }
    const writing = quick ? `${read} 읽고 쓰는 중…` : cast() ? '2/3 근거를 바탕으로 인물마다 캐해를 쓰는 중…' : '2/3 근거를 바탕으로 캐해를 쓰는 중…';
    let result = await ask(writePrompt(options({ recommend: quick && open })), [...context(), notes], writing);
    if (quick && open) recommend = result.recommend;
    if (!type) {
        type = normalizeKind(result.kind);
        // The quick call turned out to be about a cast or a world, which is written in another shape
        if (cast()) result = await ask(writePrompt(options()), context(), '인물마다 캐해를 쓰는 중…');
    }
    const lines = v => (Array.isArray(v) ? v : []);
    const filled = r => (cast() ? lines(r.cast).length + lines(r.world).length : lines(r.items).length) > 0;
    if (!filled(result)) throw new Error('분석 결과가 비어 있어요. 다시 시도해 주세요.');
    if (!quick) {
        try {
            const { recommend: _, kind: __, ...draft } = result;
            const edited = await ask(editPrompt(options()), [...context(), notes, `<draft>\n${JSON.stringify(draft)}\n</draft>`], '3/3 뻔하거나 지어낸 부분을 거르는 중…');
            if (!filled(edited) || (lines(result.cast).length && !lines(edited.cast).length)) throw new Error('empty edit');
            result = { ...result, ...edited };
        } catch (err) {
            if (err?.name === 'CancelledError') throw err;
            // The draft is a finished reading; losing it over the last step would waste two calls
            console.warn(LOG, 'insight edit step failed', err);
            toast('warning', '마지막 거르기 단계가 실패해서 거르기 전 결과를 보여 드려요. 뻔한 줄이 섞였을 수 있어요.', '레모나', { timeOut: 9000 });
        }
    }

    /** New lines checked against the source, behind the ones the user wrote. */
    const settle = (raw, old = []) => ({
        items: [...old.filter(isMine), ...lines(raw).map(r => {
            // A line carried over from the reading so far keeps what the user decided about it
            const same = old.find(o => o.part === r?.part && o.text === cleanText(r?.text, 400));
            return same ? { ...same } : toItem(r, src.sources);
        })],
    });
    const alike = !!prev && isCastKind(prev.kind) === !!cast();
    const profile = normalizeProfile({
        kind: type,
        deep: settle(cast() ? result.world : result.items, alike ? prev.deep?.items : []),
        cast: cast() ? joinCast(lines(result.cast), alike ? prev.cast : [], { settle, chat }) : [],
        changes: chat ? result.changes : [],
        pairs: options().mvu ? result.pairs : [],
        base_crack: options().mvu ? result.base_crack : prev?.base_crack,
        recommend,
        based_on: story ? { messages: story.used, total: story.total } : null,
        lore: src.lore.used ? { books: src.lore.books, used: src.lore.used } : null,
    });
    // A fixed group of characters is exactly what Lemona's 「👥 다인봇 시장통 방지」 is for
    if (type === 'multi' && profile.recommend) profile.recommend.multi_cast = true;
    if (!profile.deep && !profile.cast.length) throw new Error('분석 결과가 비어 있어요. 다시 시도해 주세요.');
    return profile;
}

/** The new cast, with what the user wrote about each member and the members the answer left out. */
function joinCast(fresh, before, { settle, chat }) {
    const left = [...before];
    const members = fresh.map(m => {
        const at = left.findIndex(o => samePerson(o, m ?? {}));
        const old = at === -1 ? null : left.splice(at, 1)[0];
        return { ...m, aliases: [].concat(m?.aliases ?? [], old?.aliases ?? []), changed: chat ? m?.changed : '', deep: settle(m?.items, old?.deep?.items) };
    });
    // In a chat nobody is dropped by silence; from the card, only a member the user wrote about stays
    const kept = left
        .map(m => (chat ? m : { ...m, changed: '', deep: { items: (m.deep?.items ?? []).filter(isMine) } }))
        .filter(m => chat || m.deep.items.length);
    return [...members.slice(0, Math.max(0, LIMITS.max_cast - kept.length)), ...kept];
}

/**
 * Rewrites one line the way the user asks. Their word is the evidence, so the result counts as theirs.
 * about: the cast member the line belongs to. group: which kind of list this is (PART_GROUPS).
 */
export async function redoItem(items, index, hint, { chat = false, group = 'single', about = '' } = {}) {
    const cur = await ensureFullCharacter();
    const item = items[index];
    if (!cur || !item) return null;
    const where = chatIdentity();
    const story = chat ? storyExcerpt(8000) : null;
    const src = await readSources(cur, { story });
    const wish = cleanText(hint, 300);
    const system = [
        `You rewrite one line of a ${group === 'world' ? 'reading of the world a roleplay card sets up' : 'character reading for interactive fiction'}.`,
        about ? `The line is about ${about}, one of the people of this card. Where the rules or the wish mean the character, they mean ${about}.` : '',
        group === 'world' ? `${WORLD_SPEC}\n${BASIS_SPEC}` : `${PRINCIPLES}\n${itemSpec(group === 'member')}`,
        wish
            ? "<user_wish> is how the user sees it. It is true, even where the card says otherwise. Work out what it means for this line, in its own particular way, and do not simply restate it."
            : 'The user did not like this line. Find a different, more particular angle on the same part.',
        'Keep the same "part"; keep "when" unless the wish changes it. Do not repeat the other lines.',
        `${languageLine(getSettings())} Quotes stay in the source's own language.`,
        JSON_ONLY,
        ITEM_SHAPE,
    ].filter(Boolean).join('\n');
    const reply = await sideGenerate(system, [
        src.text,
        `<other_lines>\n${items.filter((x, i) => i !== index && x.text).map(itemLine).join('\n')}\n</other_lines>`,
        `<line>\n${itemLine(item)}\n</line>`,
        wish && `<user_wish>\n${wish}\n</user_wish>`,
        'Output the JSON object only.',
    ].filter(Boolean).join('\n\n'), { maxTokens: sideMaxTokens(1500) });
    if (chatIdentity() !== where) throw new CancelledError(MOVED);
    const got = extractJson(reply) ?? {};
    const next = normalizeDeep({ items: [toItem({ ...got, part: item.part, when: got.when || item.when }, src.sources)] }, group)?.items[0];
    if (!next) throw new Error('AI의 답이 비어 있어요. 다시 눌러 주세요.');
    return wish ? { ...next, from: 'mine', use: true } : next;
}

// ---------------------------------------------------------------- prompt text

/**
 * The lines that go into <character_insight>. Facts only, no instructions, and never the quotes:
 * a quoted line of dialogue would come back as a catchphrase.
 * soft: card version in a long chat, where reactions to people and moments may have moved on.
 * away: names of people who are not in the scene; how someone acts around them does not matter now.
 */
export function deepLines(deep, { soft = false, group = 'single', away = [] } = {}) {
    const out = [];
    for (const p of PART_GROUPS[group]) {
        if (soft && p.when) continue;
        for (const i of deep.items) {
            if (i.part !== p.key || !i.use || (p.key === 'people' && away.includes(i.when))) continue;
            out.push(`- ${p.label ?? (p.key === 'people' ? `With ${i.when}` : `${p.key === 'tension' ? 'Tension' : 'Moment'} (${i.when})`)}: ${i.text}`);
        }
    }
    return out;
}
