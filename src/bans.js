// Ban-list checker: parses Lemona's 「🚫 금지단어」 entry, scans replies, highlights hits and fixes them via the side API.

import { sideGenerate } from './api.js';
import { ctx, esc, extractJson, getSettings, guarded, isInFlight, LOG, maskNonStory, toast } from './core.js';
import { DEFAULT_BAN_TEXT } from './bans-default.js';
import { OWN_RE, translatedBans } from './bans-translate.js';
import { enabledContentByName, isActive, languagePromptContent, presetLanguage, presetPromptContent } from './preset.js';
import {
    EN_COLD_RE,
    EN_HINGE_RE,
    EN_NEG_LEAD,
    enPosLead,
    JA_COLD_RE,
    JA_CONTRAST_RE2,
    JA_HINGE_RE,
    KO_PARTICLES,
    KO_CONTRAST_RE2,
    KO_FALSE_FRIENDS,
    SPECK_RE,
    ZH_COLD_RE,
    ZH_CONTRAST_RE2,
    ZH_HINGE_RE,
    kanaFold,
    scriptOf,
    koHearsayHits,
    koPredicateAnchors,
    koSpacingRegex,
    matchesAnchor,
    normaliseForScan,
    remapHits,
    scriptHits,
    toSimplified,
    wornPatterns,
} from './lang.js';

// Josa (lang.js), used to compare a token with a standalone banned word
const PARTICLES = KO_PARTICLES;
const EXACT_ONLY = new Set(['이기', '몰루']); // would collide with ordinary words when particles are stripped
const TOKEN_RE = /[\p{L}\p{N}]+/gu;
const RESTRAINED_CONT = /^(?:$|[하한히함해했스적이은는을를의에도만과와로으되된롭게])/;

// ---------------------------------------------------------------- parsing

function cleanItem(s) {
    return s
        .replace(/\([^)]*\)/g, '')
        .replace(/\s+about a person\.?$/i, '')
        .replace(/[.\s]+$/g, '')
        .trim();
}

function splitList(s) {
    return String(s ?? '')
        .split(/[,/]/)
        .map(cleanItem)
        .filter(Boolean);
}

function afterColon(line) {
    const i = line.indexOf(':');
    return i === -1 ? '' : line.slice(i + 1);
}

/**
 * The list part of an "A." … "D." line. Up to v8.6 a label ends in a colon ("B. Exact phrases: …");
 * from v8.7 the list follows the letter directly ("A. 서늘한, …", "C. (note) 음경, …").
 */
function listPart(line) {
    return line.includes(':') ? afterColon(line) : line.replace(/^[A-D]\.\s*/, '');
}

// Spellings a compact absolute ban only names as "in any spelling" (v8.7+): 눈곱 / 눈꼽, 만큼 / 만치
const SPELLING_SWAPS = [['곱', '꼽'], ['만큼', '만치']];

function spellingVariants(word) {
    let out = [word];
    for (const [a, b] of SPELLING_SWAPS) out = out.flatMap(w => (w.includes(a) ? [w, w.replace(a, b)] : [w]));
    return [...new Set(out)];
}

/** Root used for prefix matching: 서늘한 → 서늘, 맹렬하게 → 맹렬, 원초적인 → 원초적, 축적된 → 축적. */
export function stemOf(word) {
    const w = word.trim();
    const rules = [
        [/적인$/, '적'],
        [/스러워$/, ''],
        [/스러운$/, ''],
        [/스러$/, ''],
        [/하게$/, ''],
        [/하는$/, ''],
        [/리는$/, ''],
        [/한$/, ''],
        [/된$/, ''],
        [/해$/, ''],
        [/의$/, ''],
    ];
    for (const [re, rep] of rules) {
        if (re.test(w)) {
            const s = w.replace(re, rep);
            if (s.length >= 2) return s;
        }
    }
    return w;
}

/**
 * @returns {{ roots:string[], exact:string[], slang:string[], possessive:string[], restrained:string[], raw:string }}
 */
export function parseBanList(text) {
    const lines = String(text ?? '').split('\n').map(l => l.trim());
    const res = { roots: [], anchors: [], exact: [], slang: [], possessive: [], restrained: [], notes: {}, raw: String(text ?? '') };
    const rootWords = [];
    const absRoots = [];
    const absExact = [];
    let inRestrained = false;
    let inAbsolute = false;
    let absHead = '';
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/^#\s*RESTRAINED/i.test(l)) {
            inRestrained = true;
            continue;
        }
        // v8.0.2: "# ABSOLUTE BANS" with one "## word" block per ban
        if (/^#\s*ABSOLUTE/i.test(l)) {
            inAbsolute = true;
            inRestrained = false;
            continue;
        }
        if (inAbsolute && /^##\s+/.test(l)) {
            absHead = l.replace(/^##\s+/, '').trim();
            continue;
        }
        if (/^#(?!#)/.test(l)) {
            inRestrained = false;
            inAbsolute = false;
        }
        // v8.7+: one line per absolute ban, no "##" heading:
        //   - "서늘" never appears in any form (서늘한, 서늘하게, … and the rest), …
        //   - 눈곱만큼도 in any spelling never appears, and no other "…" phrase (티끌만큼도, …) replaces it.
        if (inAbsolute && !absHead && /^-\s*/.test(l)) {
            const head = l.match(/^-\s*["“']?([가-힣]+)["”']?\s+(?:never appears|in any)/)?.[1];
            if (!head) continue;
            const forms = l.match(/in any form\s*\(([^)]*)\)/i)?.[1];
            if (forms || /in any form/i.test(l)) {
                absRoots.push(head);
                for (const f of splitList(String(forms ?? '').replace(/\s*and the rest\s*$/i, ''))) {
                    absRoots.push(stemOf(f.replace(/(?<=..)다$/, '')));
                    rootWords.push(f); // v2.2: 서느런 → 서느렇게, 서느레 (ㅎ-irregular) through its predicate anchor
                }
            }
            if (/in any spelling/i.test(l)) for (const w of spellingVariants(head)) absExact.push([w, '절대 금지']);
            const swaps = l.match(/no other[^(]*\(([^)]*,[^)]*)\)/i)?.[1];
            if (swaps) for (const w of splitList(swaps).filter(x => /^[가-힣]+$/.test(x))) absExact.push([w, `「${head}」 대신 쓰는 말도 금지`]);
            continue;
        }
        if (inAbsolute && absHead) {
            const forms = l.match(/covers every form:\s*(.+)$/i)?.[1];
            const spellings = l.match(/^-\s*Never write\s+(.+?)(?:,?\s+or any other spelling|\s+in narration|$)/i)?.[1];
            const swaps = /do not swap in/i.test(l) ? l.match(/\(([^)]*,[^)]*)\)/)?.[1] : null;
            if (forms) {
                absRoots.push(absHead.includes(' ') ? stemOf(absHead) : absHead);
                for (const f of splitList(forms)) absRoots.push(stemOf(f.replace(/(?<=..)다$/, '')));
            }
            if (spellings) for (const w of splitList(spellings.replace(/\bor\s+/g, ''))) absExact.push([w, '절대 금지']);
            if (swaps) for (const w of splitList(swaps).filter(x => /^[가-힣]+$/.test(x))) absExact.push([w, `「${absHead}」 대신 쓰는 말도 금지`]);
            continue;
        }
        if (/^A\./.test(l)) {
            const tail = listPart(l);
            const listLine = tail.includes(',') ? tail : lines.slice(i + 1).find(x => x.includes(','));
            rootWords.push(...splitList(listLine));
            res.roots = [...new Set(splitList(listLine).map(stemOf))];
        } else if (/^B\./.test(l)) res.exact = splitList(listPart(l));
        else if (/^C\./.test(l)) res.slang = splitList(listPart(l));
        else if (/^D\./.test(l)) res.possessive = splitList(listPart(l));
        else if (inRestrained && l.includes(',') && !/^Only when/i.test(l)) {
            res.restrained = [...new Set(splitList(l).map(stemOf))];
            inRestrained = false;
        }
    }
    // A root that another root already covers (서늘 ⊃ 서늘하) adds nothing; 서느렇다 still adds 서느렇
    for (const r of absRoots) if (r && !res.roots.some(x => r.startsWith(x))) res.roots.push(r);
    // v2.0: predicate forms (찢어발긴, 옭아맸) also catch their other conjugations (찢어발겼다, 옭아매고)
    for (const w of rootWords) {
        for (const a of koPredicateAnchors(w)) {
            if (res.roots.some(r => a.prefix.startsWith(r))) continue; // a plain root already covers it
            if (!res.anchors.some(x => x.prefix === a.prefix && x.onset === a.onset)) res.anchors.push({ ...a, word: w });
        }
    }
    for (const [w, note] of absExact) {
        if (!res.exact.includes(w)) res.exact.push(w);
        res.notes[w] = note;
    }
    return res;
}

/** 'ko' | 'ja' | 'zh' | 'en' | '' from the preset's 🌐 언어 택1 label. */
export function langCode(label) {
    const l = String(label ?? '');
    if (/한국|korean/i.test(l)) return 'ko';
    if (/日本|japan/i.test(l)) return 'ja';
    if (/中文|chinese/i.test(l)) return 'zh';
    if (/english/i.test(l)) return 'en';
    return '';
}

// 🇺🇸 / 🇯🇵 / 🇨🇳 cliché toggles: which language's worn list is switched on
const WORN_TOGGLES = [
    ['en', /🇺🇸.*클리셰|영챗\s*클리셰/],
    ['ja', /🇯🇵.*클리셰|일챗\s*클리셰/],
    ['zh', /🇨🇳.*클리셰|중챗\s*클리셰/],
];

/**
 * What the active preset asks for beyond the 🚫 list, read live so the checker follows the preset:
 * the reply language, the cliché toggles that are on, and language rules (hearsay, "Wait." hinges).
 */
function presetContext() {
    try {
        const lang = langCode(presetLanguage());
        const worn = WORN_TOGGLES.filter(([, re]) => enabledContentByName(re).length).map(([code]) => code);
        const langText = languagePromptContent();
        return {
            lang,
            worn,
            // v9.1 words these as directives: "direct endings" (no -단다) and "shows it straight away" (no "Wait.")
            hearsay: lang === 'ko' && /hearsay|-단다|전언|direct endings/i.test(langText),
            enHinge: lang === 'en' && /double take|"Wait\."|say "wait" aloud/i.test(langText),
            // v2.2: the same rule in the Japanese and Chinese language entries ("may still say 待って / 等等 aloud")
            jaHinge: lang === 'ja' && /待って aloud|straight away/i.test(langText),
            zhHinge: lang === 'zh' && /等等 aloud|straight away/i.test(langText),
            // 🔍 v9.0+: every word in the output language's own script
            script: /writing system|alphabet|stray characters|own script/i.test(presetPromptContent('lm_think')),
        };
    } catch {
        return { lang: '', worn: [], hearsay: false, enHinge: false, jaHinge: false, zhHinge: false, script: false };
    }
}

/** The language a text is mostly written in, for a preset whose 🌐 toggle does not say. */
function guessLang(text) {
    const n = { hangul: 0, han: 0, kana: 0, latin: 0 };
    for (const ch of text) {
        const s = scriptOf(ch);
        if (s in n) n[s]++;
    }
    if (n.kana && (n.kana + n.han) * 2 > n.hangul + n.latin) return 'ja';
    if (n.han * 2 > n.hangul + n.latin) return 'zh';
    return n.latin > n.hangul * 2 ? 'en' : '';
}

/** The preset's Korean words in the reply's language, built once per language and rule set. */
function translationsFor(rules, lang) {
    if (!lang || lang === 'ko' || !rules.present) return [];
    rules.translated ??= {};
    rules.translated[lang] ??= translatedBans(lang, rules.present);
    return rules.translated[lang];
}

let cache = { key: null, rules: null };
export function getRules() {
    const live = presetPromptContent('lm_bans', '금지단어');
    const text = live && /BANNED WORDS/i.test(live) ? live : DEFAULT_BAN_TEXT;
    const pc = presetContext();
    const key = `${text}\u0000${JSON.stringify(pc)}`;
    if (cache.key !== key) {
        const rules = parseBanList(text);
        rules.lang = pc.lang;
        rules.hearsay = pc.hearsay;
        rules.enHinge = pc.enHinge;
        rules.jaHinge = pc.jaHinge;
        rules.zhHinge = pc.zhHinge;
        rules.script = pc.script;
        // v2.5: the Korean words this list really holds; their translations are checked too
        rules.present = new Set([...rules.roots, ...rules.anchors.map(a => a.word), ...rules.exact, ...rules.slang, ...rules.restrained]);
        // 서늘 in English (cool/chill for a voice or a look) — the ABSOLUTE ban names its translations
        rules.enCold = /cool,\s*chill/i.test(text);
        // v2.2: …and the "not even a speck" family of 눈곱만큼도, in the reply's language
        rules.speck = /눈곱만큼도/.test(text);
        // Japanese patterns are matched on hiragana-folded text, so ノウズイ = のうずい
        rules.worn = pc.worn.flatMap(code => wornPatterns(code).map(p => ({ ...p, lang: code, re: code === 'ja' ? new RegExp(kanaFold(p.re.source), p.re.flags) : p.re })));
        cache = { key, rules };
    }
    // v2.4: words the user told the checker to leave alone (never changes what the preset sends)
    const skip = getSettings().bans_skip;
    cache.rules.skip = new Set(Array.isArray(skip) ? skip : []);
    return cache.rules;
}

// ---------------------------------------------------------------- scanning

function stripParticle(tok) {
    for (const p of PARTICLES) if (tok.length > p.length && tok.endsWith(p)) return tok.slice(0, -p.length);
    return tok;
}

/**
 * Word-level hits in a plain string.
 * @returns {{type:'root'|'exact'|'slang'|'possessive'|'restrained', word:string, index:number, length:number}[]}
 */
// A possessive is only worth flagging when it claims a person: "넌 내 거야", "그녀는 나의 것이다", "You're mine".
// "내 거실", "그건 내 거야" (an object) and "a friend of mine" are left alone.
const KO_PERSON = /(?:^|[^가-힣])(?:너|넌|널|네가|니가|너는|너를|당신|당신은|당신을|그대|그녀|그녀는|그녀를|그는|그를|이 여자|이 남자|그 여자|그 남자|이 사람|그 사람)(?![가-힣]{2})/;
const KO_THING = /(?:^|[^가-힣])(?:그건|그거|이건|이거|저건|저거|그것|이것|저것)(?:은|도|만|까지)?(?![가-힣])/;
// What may follow the phrase: nothing, or an ending (야, 다, 이야, 이다, 라고, 잖아, 지, 니까, 예요, 이에요, 요, 란, 인데, 로, 으로, 이니까, 이었, 였…)
const KO_AFTER = /^(?:$|[^가-힣]|(?:이)?(?:야|다|라|란|잖|지|니|예|에요|요|었|였|고|든|던|면|인|일|로|으로|라는|란다|거든|구나)|이)/;
const EN_PERSON = /\b(?:you|you're|youre|she|she's|he|he's|her|him)\b/i;

function sentenceAround(text, i, len) {
    const stop = /[.!?…\n"“”「」『』]/;
    let a = i;
    while (a > 0 && !stop.test(text[a - 1])) a--;
    let b = i + len;
    while (b < text.length && !stop.test(text[b])) b++;
    return { before: text.slice(a, i), after: text.slice(i + len, b) };
}

function possessiveHits(text, list) {
    const out = [];
    let userName = '';
    try {
        userName = String(ctx().name1 ?? '').trim();
    } catch { /* no context outside SillyTavern */ }
    for (const w of list ?? []) {
        const english = /^[a-z ]+$/i.test(w);
        const parts = w.trim().split(/\s+/).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const re = new RegExp(english ? `\\b${parts.join('\\s+')}\\b` : parts.join('\\s*'), english ? 'gi' : 'g');
        for (const m of text.matchAll(re)) {
            const at = m.index;
            const { before, after } = sentenceAround(text, at, m[0].length);
            const prev = text[at - 1] ?? '';
            if (english) {
                // "mine" claims someone only at the end of its clause with a person in it; "of mine" is ordinary
                if (/\bof\s+$/i.test(before) || !/^\s*(?:[,.!?…"”]|$|\s+(?:now|forever|alone|and)\b)/i.test(after)) continue;
                if (!EN_PERSON.test(before) && !(userName && before.includes(userName))) continue;
            } else {
                if (/[가-힣]/.test(prev)) continue; // 내내 거실: the phrase starts inside another word
                if (!KO_AFTER.test(after)) continue; // 내 거실, 내 것들
                const near = before.slice(-24);
                if (KO_THING.test(near)) continue;
                if (!KO_PERSON.test(near) && !(userName && near.includes(userName))) continue;
            }
            out.push({ type: 'possessive', word: w, index: at, length: m[0].length });
        }
    }
    return out;
}

function nextWordAfter(text, end) {
    return text.slice(end).match(/^\s*([\p{L}\p{N}]*)/u)?.[1] ?? '';
}

/** A token that starts with a banned root but is a different word (적의 수장, 가중치, 고조부). */
function falseFriend(root, tok, next) {
    const f = KO_FALSE_FRIENDS[root];
    return !!f && f(tok, next);
}

/**
 * Banned words in `text`. v2.2: the text is normalised first (full-width letters, half-width kana,
 * zero-width characters, decomposed Hangul, curly apostrophes) and the hits are mapped back, so a
 * banned word written with a stray width or invisible character is still caught.
 */
export function findWords(text, rules = getRules()) {
    const norm = normaliseForScan(text);
    const hits = remapHits(findWordsIn(norm ? norm.text : text, rules), norm);
    return rules.skip?.size ? hits.filter(h => !rules.skip.has(h.word)) : hits;
}

function findWordsIn(text, rules) {
    const hits = [];
    const lower = text.toLowerCase();
    const anchors = rules.anchors ?? [];
    // token-based: roots, restrained (prefix at token start), slang (whole token)
    for (const m of text.matchAll(TOKEN_RE)) {
        const tok = m[0];
        const at = m.index;
        const next = () => nextWordAfter(text, at + tok.length);
        const root = rules.roots.find(r => tok.startsWith(r) && !falseFriend(r, tok, next()));
        if (root) {
            hits.push({ type: 'root', word: root, index: at, length: tok.length });
            continue;
        }
        const anchor = anchors.find(a => matchesAnchor(tok, a));
        if (anchor) {
            hits.push({ type: 'root', word: anchor.word, index: at, length: tok.length });
            continue;
        }
        const slang = rules.slang.find(w => /^[\p{L}\p{N}]+$/u.test(w) && (tok === w || (!EXACT_ONLY.has(w) && stripParticle(tok) === w)));
        if (slang) {
            hits.push({ type: 'slang', word: slang, index: at, length: tok.length });
            continue;
        }
        // restrained words are ordinary vocabulary, so the stem must be followed by an ending, not another noun (고등 ≠ 고등학교)
        const res = rules.restrained.find(r => tok.startsWith(r) && !falseFriend(r, tok, next()) && (r.length >= 2 ? RESTRAINED_CONT.test(tok.slice(r.length)) : tok === r || stripParticle(tok) === r));
        if (res) hits.push({ type: 'restrained', word: res, index: at, length: tok.length });
    }
    // substring-based: exact phrases, multi-word / symbol slang and possessives
    const substr = (list, type, filter) => {
        for (const w of list) {
            if (!filter(w)) continue;
            const needle = w.toLowerCase();
            let i = lower.indexOf(needle);
            while (i !== -1) {
                if (!hits.some(h => i >= h.index && i < h.index + h.length)) hits.push({ type, word: w, index: i, length: w.length });
                i = lower.indexOf(needle, i + needle.length);
            }
        }
    };
    // Hangul phrases tolerate any spacing (눈곱 만큼도) and must start a word (녹음성이 ≠ 음성이)
    const free = (i, len) => !hits.some(h => i < h.index + h.length && h.index < i + len);
    for (const w of rules.exact) {
        if (!/^[가-힣\s]+$/.test(w)) continue;
        for (const m of text.matchAll(koSpacingRegex(w))) if (free(m.index, m[0].length)) hits.push({ type: 'exact', word: w, index: m.index, length: m[0].length });
    }
    substr(rules.exact, 'exact', w => !/^[가-힣\s]+$/.test(w));
    substr(rules.slang, 'slang', w => !/^[\p{L}\p{N}]+$/u.test(w));
    // 서늘 rendered in English: cool / chill for a voice, a look, a mood
    if (rules.enCold && /[A-Za-z]/.test(text)) {
        for (const m of text.matchAll(EN_COLD_RE)) if (free(m.index, m[0].length)) hits.push({ type: 'exact', word: '서늘 → cool/chill', index: m.index, length: m[0].length });
    }
    // v2.2: 서늘 and 눈곱만큼도 in a Japanese or Chinese reply (the ABSOLUTE ban covers their translations)
    const lang = rules.lang;
    const simp = lang === 'zh' || rules.worn?.some(p => p.lang === 'zh') ? toSimplified(text) : text;
    const absolute = (re, word, hay = text) => {
        for (const m of hay.matchAll(re)) if (free(m.index, m[0].length)) hits.push({ type: 'exact', word, index: m.index, length: m[0].length });
    };
    if (rules.enCold && lang === 'ja') absolute(JA_COLD_RE, '서늘 → 冷ややか/冷たい');
    if (rules.enCold && lang === 'zh') absolute(ZH_COLD_RE, '서늘 → 冰冷/冷冷', simp);
    if (rules.speck && SPECK_RE[lang]) absolute(SPECK_RE[lang], '눈곱만큼도 → 같은 뜻', lang === 'zh' ? simp : text);
    // Worn wordings from the 🇺🇸 / 🇯🇵 / 🇨🇳 cliché toggles that are on
    if (rules.worn?.length) {
        const folded = rules.worn.some(p => p.lang === 'ja') ? kanaFold(text) : text;
        for (const p of rules.worn) {
            const hay = p.lang === 'zh' ? simp : p.lang === 'ja' ? folded : text;
            for (const m of hay.matchAll(p.re)) if (free(m.index, m[0].length)) hits.push({ type: 'worn', word: p.word, index: m.index, length: m[0].length });
        }
    }
    // v2.5: the Korean list's words in an English, Japanese or Chinese reply
    const code = lang || guessLang(text);
    const translated = translationsFor(rules, code);
    if (translated.length) {
        const hans = code === 'zh' ? toSimplified(text) : text;
        const hay = code === 'ja' ? kanaFold(text) : hans;
        for (const p of translated) {
            for (const m of hay.matchAll(p.re)) if (free(m.index, m[0].length)) hits.push({ type: p.type, word: p.word, note: p.note, index: m.index, length: m[0].length });
        }
        if (rules.possessive.length && OWN_RE[code]) {
            for (const m of hans.matchAll(OWN_RE[code])) if (free(m.index, m[0].length)) hits.push({ type: 'possessive', word: code === 'ja' ? '俺のもの' : '我的', index: m.index, length: m[0].length });
        }
    }
    for (const h of possessiveHits(text, rules.possessive)) {
        if (!hits.some(x => h.index < x.index + x.length && x.index < h.index + h.length)) hits.push(h);
    }
    return hits.sort((a, b) => a.index - b.index);
}

/** Sentence ranges over a (masked) text: [{start, end}] */
export function sentenceRanges(text) {
    const out = [];
    const re = /[^\n.!?…。！？]+(?:[.!?…。！？]+["'”’」』)\]]*)?/g;
    for (const m of text.matchAll(re)) {
        const raw = m[0];
        const lead = raw.length - raw.trimStart().length;
        const body = raw.trim();
        if (!body) continue;
        out.push({ start: m.index + lead, end: m.index + lead + body.length });
    }
    return out;
}

const EXCLAIM_FREE = 2; // more than this many -라니/-다니 endings in one reply counts as overuse
const EXCLAIM_RE = /(?:라니|다니|하고는)[.!?…]*["'”’]?$/;
const NOT_BUT_RE = /(?<!\b(?:do|does|did|could|would|should|will|can|may|might|must|shall)\s)\bnot\s+(?:just\s+|only\s+|merely\s+|simply\s+)?(?:[\w'-]+\s+){0,4}?[\w'-]+,?\s+but\s+(?!(?:i|you|he|she|it|we|they|there|then|the|this|that|his|her|their|my|your|our)\b)/i;
const NEGATED_RE = /\b(?:did|was|were|is|are|am|had|has|have|do|does|could|would|should|will|wo|ca|can)n[o']t\b|\b(?:did|was|were|is|are|am|had|has|have|could|would|should|will|can|does|do)\s+not\b|\bnever\s+\w/i;

/**
 * Full scan of one reply.
 * @param {string} mes raw message text
 * @param {string} [prevMes] previous assistant reply (for the "not in consecutive replies" rules)
 * @param {string} [userMes] the user's message this reply answers (for the echo check)
 */
export function scanReply(mes, prevMes = '', userMes = '') {
    const rules = getRules();
    const masked = maskNonStory(mes);
    const words = findWords(masked, rules);
    const sentences = sentenceRanges(masked);
    const issues = [];

    const prevWords = prevMes ? findWords(maskNonStory(prevMes), rules) : [];
    const prevRestrained = new Set(prevWords.filter(h => h.type === 'restrained').map(h => h.word));
    const prevWorn = new Set(prevWords.filter(h => h.type === 'worn').map(h => h.word));
    const seenRestrained = new Set();
    const seenWorn = new Set();
    for (const h of words) {
        // 🇺🇸/🇯🇵/🇨🇳 cliché toggles: one worn wording per reply, never the same one in consecutive replies
        if (h.type === 'worn') {
            const over = seenWorn.size >= 1 && !seenWorn.has(h.word);
            const repeat = seenWorn.has(h.word);
            const consecutive = prevWorn.has(h.word);
            seenWorn.add(h.word);
            if (!(over || repeat || consecutive)) continue;
            h.note = consecutive ? '직전 답변에도 씀' : '한 답변에 1개까지';
        }
        if (h.type === 'restrained') {
            const over = seenRestrained.size >= 1 && !seenRestrained.has(h.word);
            const repeat = seenRestrained.has(h.word);
            const consecutive = prevRestrained.has(h.word);
            seenRestrained.add(h.word);
            if (!(over || repeat || consecutive)) continue;
            h.note = [h.note, consecutive ? '직전 답변에도 씀' : '한 답변에 1개까지'].filter(Boolean).join(' · ');
        }
        if (!h.note && rules.notes?.[h.word]) h.note = rules.notes[h.word];
        issues.push({ ...h, text: mes.slice(h.index, h.index + h.length) });
    }

    // structure checks, per sentence
    const exclaims = [];
    let negRun = []; // consecutive English negated sentences sharing an opening word
    const flushNegRun = () => {
        if (negRun.length >= 2) {
            const first = negRun[0];
            const last = negRun[negRun.length - 1];
            issues.push({
                type: 'structure',
                word: 'He did not A. He did not B.',
                note: `부정문 ${negRun.length}문장 연속 (교정 대비 구조)`,
                index: first.start,
                length: last.end - first.start,
                text: mes.slice(first.start, last.end),
            });
        }
        negRun = [];
    };
    const narration = maskDialogue(masked);
    const contrast = (r, word) => {
        if (!issues.some(i => i.type === 'structure' && i.index === r.start && i.note === '교정 대비 구조')) issues.push({ type: 'structure', word, note: '교정 대비 구조', index: r.start, length: r.end - r.start, text: mes.slice(r.start, r.end) });
    };
    const hinge = (r, word, said, s) => {
        if (said.trim() === s.trim()) issues.push({ type: 'structure', word, note: '서술 속 되묻기 (대사는 괜찮아요)', index: r.start, length: r.end - r.start, text: mes.slice(r.start, r.end) });
    };
    let prevNeg = null; // "It wasn't X." waiting for "It was Y."
    for (const r of sentences) {
        const s = masked.slice(r.start, r.end);
        const said = narration.slice(r.start, r.end);
        // v2.3: corrective contrast is checked in the narration only; a character may say "그게 아니라" in speech
        // v2.2: 并非/不只是…更是 and comma-less 不是…而是 too (the 🚫 corrective-contrast ban covers every language)
        if (ZH_CONTRAST_RE2.test(toSimplified(said))) contrast(r, '不是A而是B');
        if (JA_CONTRAST_RE2.test(said)) contrast(r, 'AではなくB');
        // v8.3+ English toggle: the narration never stages a double take ("Wait." "Hold on.")
        if (rules.enHinge && EN_HINGE_RE.test(said.trim())) hinge(r, 'Wait.', said, s);
        // v2.2: the same rule in the Japanese and Chinese language entries
        if (rules.jaHinge && JA_HINGE_RE.test(said.trim())) hinge(r, '待って。', said, s);
        if (rules.zhHinge && ZH_HINGE_RE.test(toSimplified(said.trim()))) hinge(r, '等等。', said, s);
        // v2.2: 게/건 아니라 and -(이)라기보다 as well as 것이 아니라
        if (KO_CONTRAST_RE2.test(said)) contrast(r, 'A가 아니라 B');
        if (NOT_BUT_RE.test(said)) contrast(r, 'not A but B');
        // v2.3: the 🚫 "no A-or-B questions" rule, shown only (a real choice in the story can be fine)
        if (abQuestion(s)) issues.push({ type: 'structure', word: 'A야, B야?', note: '양자택일 질문 (표시만)', showOnly: true, index: r.start, length: r.end - r.start, text: mes.slice(r.start, r.end) });
        // v2.2: "It wasn't X. It was Y." spread over two sentences
        const lead = said.trim();
        const neg = lead.match(EN_NEG_LEAD);
        if (prevNeg && !neg && enPosLead(prevNeg.subj, prevNeg.verb).test(lead)) {
            const span = { start: prevNeg.start, end: r.end };
            contrast(span, "It wasn't A. It was B.");
        }
        prevNeg = neg ? { subj: neg[1], verb: neg[2], start: r.start } : null;
        // "He did not A. He did not B. He C." — the ban list names this shape explicitly
        const opener = lead.match(/^["'“”‘’(]*([A-Za-z]+)/)?.[1]?.toLowerCase();
        if (opener && NEGATED_RE.test(lead)) {
            if (negRun.length && negRun[negRun.length - 1].opener !== opener) flushNegRun();
            negRun.push({ start: r.start, end: r.end, opener });
        } else {
            flushNegRun();
        }
        if (EXCLAIM_RE.test(s)) {
            exclaims.push(r);
        }
    }
    // v8.6 🌐 한국어: no hearsay endings in the narration (-단다, -댄다, -란다…); dialogue may use them.
    // (v2.2: this ran once per sentence inside the loop before; once is enough)
    if (rules.hearsay) {
        for (const h of koHearsayHits(narration)) {
            if (issues.some(i => i.type === 'structure' && h.index >= i.index && h.index < i.index + i.length && i.word === '전언체')) continue;
            const r = sentences.find(x => h.index >= x.start && h.index < x.end) ?? { start: h.index, end: h.index + h.length };
            issues.push({ type: 'structure', word: '전언체', note: `서술 속 ${h.word} (대사는 괜찮아요)`, index: r.start, length: r.end - r.start, text: mes.slice(r.start, r.end) });
        }
    }
    // v2.2 (🔍 v9.0+): a word in another writing system. Glued mixes anywhere, foreign words in narration only.
    if (rules.script && rules.lang) {
        const norm = normaliseForScan(masked);
        const story = norm ? norm.text : masked;
        const hits = remapHits(scriptHits(story, maskDialogue(story), rules.lang), norm);
        for (const h of hits) {
            if (rules.skip?.has(h.word)) continue;
            if (issues.some(i => h.index < i.index + i.length && i.index < h.index + h.length && i.type !== 'structure')) continue;
            issues.push({ type: 'script', word: h.word, note: h.glued ? '한 단어에 다른 문자가 섞임' : '서술에 다른 언어 글자', index: h.index, length: h.length, text: mes.slice(h.index, h.index + h.length) });
        }
    }
    flushNegRun();
    // v2.3: the 🚫 "no echoing {{user}}'s last line by reflex" rule, shown only (a deliberate tease is fine)
    for (const r of echoSentences(masked, sentences, userMes)) {
        issues.push({ type: 'structure', word: '유저 말 되받기', note: '유저의 마지막 말을 그대로 받음 (표시만)', showOnly: true, index: r.start, length: r.end - r.start, text: mes.slice(r.start, r.end) });
    }
    // -라니 / -다니 is a normal Korean exclamation; only flag it when a reply leans on it.
    // The first EXCLAIM_FREE stay, the rest are rewritten.
    if (exclaims.length > EXCLAIM_FREE) {
        for (const r of exclaims.slice(EXCLAIM_FREE)) {
            issues.push({ type: 'structure', word: '-라니/-다니/-하고는', note: `한 답변에 ${exclaims.length}번 (남발)`, index: r.start, length: r.end - r.start, text: mes.slice(r.start, r.end) });
        }
    }
    issues.sort((a, b) => a.index - b.index);
    return { issues, sentences };
}

export const TYPE_LABEL = {
    root: '금지어',
    exact: '금지 구문',
    slang: '비속어',
    possessive: '소유 표현',
    restrained: '제한어',
    worn: '뻔한 표현',
    structure: '구조',
    script: '다른 문자',
};

/** Blanks quoted dialogue ("…", “…”, 「…」, 『…』) so narration-only rules skip it; keeps every index. */
export function maskDialogue(text) {
    const blank = m => m.replace(/[^\n]/g, ' ');
    return String(text ?? '')
        .replace(/"[^"\n]*"/g, blank)
        .replace(/“[^”\n]*”/g, blank)
        .replace(/「[^」]*」/g, blank)
        .replace(/『[^』]*』/g, blank);
}

/** Issues the fixer should rewrite (possessive hits are often about objects, so they are only shown). */
export function fixableIssues(issues) {
    return issues.filter(i => i.type !== 'possessive' && !i.showOnly);
}

/** Issues about one word, which the user can tell the checker to leave alone (structures are not words). */
export function skippable(issue) {
    return issue.type !== 'structure';
}

export function skipWord(word) {
    const s = getSettings();
    s.bans_skip = [...new Set([...(Array.isArray(s.bans_skip) ? s.bans_skip : []), String(word)])];
}

export function unskipWord(word) {
    const s = getSettings();
    s.bans_skip = (Array.isArray(s.bans_skip) ? s.bans_skip : []).filter(w => w !== word);
}

// ---------------------------------------------------------------- v2.3: A-or-B questions, echoes

const QUESTION_END = /[?？]["'”’」』)\]]*$/;
const AB_RES = [
    /(?:^|[\s,"“'‘])아니면\s/, // 먹을래, 아니면 잘래?
    /[가-힣](래|까)[,，]?\s+(?:\S+\s+){0,3}?\S*?\1[?？]/, // 먹을래 잘래? / 갈까, 말까?
    /\bor\s+(?!something\b|anything\b|else\b|what\b|not\b|so\b|two\b)\w+/i, // tea or coffee?
    /それとも|[^、。]か[、，][^。？?]{1,24}か[？?]/, // 行く？それとも / 行くか、帰るか？
];

/** A question that hands {{user}} two options (Korean, English, Japanese; Chinese 还是 without 吗). */
export function abQuestion(sentence) {
    const s = String(sentence ?? '').trim();
    if (!QUESTION_END.test(s)) return false;
    if (AB_RES.some(re => re.test(s))) return true;
    const z = toSimplified(s);
    return /还是/.test(z) && !/吗/.test(z);
}

const letters = t => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Sentences among the first three of a reply that repeat a run of the user's last message: 6 letters in
 * Hangul, Chinese or Japanese (about a short clause), 14 in Latin script (about three words).
 */
export function echoSentences(masked, sentences, userMes) {
    const user = letters(maskNonStory(userMes)).slice(-1500);
    if (!user) return [];
    const latin = (user.match(/[a-z]/g) ?? []).length * 2 > user.length;
    const k = latin ? 14 : 6;
    if (user.length < k) return [];
    const grams = new Set();
    for (let i = 0; i + k <= user.length; i++) grams.add(user.slice(i, i + k));
    return sentences.slice(0, 3).filter(r => {
        const s = letters(masked.slice(r.start, r.end));
        for (let i = 0; i + k <= s.length; i++) if (grams.has(s.slice(i, i + k))) return true;
        return false;
    });
}

// ---------------------------------------------------------------- per-message helpers

function previousReplyText(mesId) {
    const { chat } = ctx();
    for (let i = mesId - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && !m.is_user && !m.is_system && m.mes) return m.mes;
    }
    return '';
}

/** The user's message this reply answers ('' when another reply comes first). */
function previousUserText(mesId) {
    const { chat } = ctx();
    for (let i = mesId - 1; i >= 0; i--) {
        const m = chat[i];
        if (!m || m.is_system) continue;
        return m.is_user ? String(m.mes ?? '') : '';
    }
    return '';
}

export function scanMessage(mesId) {
    const m = ctx().chat?.[mesId];
    if (!m || m.is_user || m.is_system || !m.mes) return null;
    return scanReply(m.mes, previousReplyText(mesId), previousUserText(mesId));
}

/**
 * True when extra.display_text holds something other than the raw message, i.e. another
 * extension (a translator, for instance) decides what the reader sees. ST renders
 * `extra.display_text ?? mes`, so our edits to `mes` would not show up on their own.
 */
/**
 * True while another extension marks this message as still being produced (a background-reply
 * job, say). Rewriting it then would fight whoever is filling it in.
 */
export function stillGenerating(message) {
    return isInFlight(message);
}

export function displayOwnedByOther(mesId) {
    const m = ctx().chat?.[mesId];
    const d = m?.extra?.display_text;
    return typeof d === 'string' && d.length > 0 && d !== m.mes;
}

// ---------------------------------------------------------------- DOM: highlight + badge

function mesElement(mesId) {
    return document.querySelector(`#chat .mes[mesid="${mesId}"]`);
}

function highlightTextNodes(root, rules, issues) {
    // Restrained and worn wordings are allowed once; mark only the ones the badge reports
    const reported = new Set(issues.map(i => `${i.type}:${i.word}`));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('code, pre, details, .lmc-ban, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    for (const node of nodes) {
        const text = node.nodeValue;
        const hits = findWords(text, rules).filter(h => !['restrained', 'worn'].includes(h.type) || reported.has(`${h.type}:${h.word}`));
        if (!hits.length) continue;
        const frag = document.createDocumentFragment();
        let pos = 0;
        for (const h of hits) {
            if (h.index < pos) continue;
            frag.append(text.slice(pos, h.index));
            const mark = document.createElement('mark');
            mark.className = `lmc-ban lmc-ban-${h.type}`;
            mark.title = `${TYPE_LABEL[h.type]}: ${h.word}`;
            mark.textContent = text.slice(h.index, h.index + h.length);
            frag.append(mark);
            pos = h.index + h.length;
        }
        frag.append(text.slice(pos));
        node.replaceWith(frag);
    }
}

/** Puts the text back the way ST rendered it: removes our marks (merging the split text nodes). */
function unhighlight(root) {
    const marks = root?.querySelectorAll('mark.lmc-ban') ?? [];
    for (const m of marks) {
        const parent = m.parentNode;
        m.replaceWith(document.createTextNode(m.textContent));
        parent?.normalize();
    }
}

export function decorateMessage(mesId, onOpen) {
    const el = mesElement(mesId);
    if (!el) return;
    el.querySelectorAll('.lmc-ban-badge').forEach(b => b.remove());
    const textEl = el.querySelector('.mes_text');
    const s = getSettings();
    const scan = isActive() && s.bans_enabled ? scanMessage(mesId) : null;
    // Another extension (a translator, say) may own what is on screen via extra.display_text.
    // Highlighting that text would mark the wrong words, so only the badge is shown.
    const wantMarks = !!scan && s.bans_highlight && !displayOwnedByOther(mesId);
    unhighlight(textEl); // the rules, the toggles or the reply before it may have changed since
    if (wantMarks && textEl) highlightTextNodes(textEl, getRules(), scan.issues);
    if (!scan?.issues.length) return;

    const counts = {};
    for (const i of scan.issues) counts[i.type] = (counts[i.type] ?? 0) + 1;
    const badge = document.createElement('div');
    badge.className = 'lmc-ban-badge interactable';
    badge.tabIndex = 0;
    badge.setAttribute('role', 'button');
    badge.title = '눌러서 자세히 보기 · 고치기';
    badge.innerHTML =
        '<span class="lmc-ban-badge-dot"></span>' +
        Object.entries(counts)
            .map(([t, n]) => `<span class="lmc-ban-badge-part lmc-ban-${t}">${esc(TYPE_LABEL[t])} <b>${n}</b></span>`)
            .join('');
    // Message numbers shift when an earlier message is deleted or moved, so read it when pressed
    const open = () => onOpen?.(Number(el.getAttribute('mesid')));
    badge.addEventListener('click', open);
    badge.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
        }
    });
    (textEl ?? el).after(badge);
}

export function decorateRecent(onOpen, limit = 30) {
    const { chat } = ctx();
    const n = chat?.length ?? 0;
    for (let i = Math.max(0, n - limit); i < n; i++) decorateMessage(i, onOpen);
}

// ---------------------------------------------------------------- fixing

/** Short mark of the text a fix wrote: "length:hash". */
function textMark(text) {
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return `${text.length}:${h}`;
}

/**
 * What "고치기 전으로" would put back, or '' when it does not belong to the text on screen.
 * SillyTavern copies message.extra onto a newly generated swipe, and Continue or a manual edit changes
 * the text after the fix, so the saved original is only used while the fixed text is still there.
 */
export function undoText(m) {
    const orig = m?.extra?.lemona_original;
    if (!orig) return '';
    const mark = m.extra.lemona_fixed;
    if (!mark) {
        // Fixed before v2.3.1: of several swipes carrying the same original, only the first is the real one
        const owner = (Array.isArray(m.swipe_info) ? m.swipe_info : []).findIndex(x => x?.extra?.lemona_original === orig);
        return owner === -1 || owner === (m.swipe_id ?? 0) ? orig : '';
    }
    const len = parseInt(mark, 10);
    // Text added after the fix (Continue) is kept
    return textMark(m.mes.slice(0, len)) === mark ? orig + m.mes.slice(len) : '';
}

/** Language the reply is written in, from the preset (or a guess from the text itself). */
function replyLanguage(text) {
    const lang = presetLanguage();
    if (lang) return lang;
    const guess = { ja: '日本語', zh: '中文 (简体)' }[guessLang(text)];
    if (guess) return guess;
    const hangul = (text.match(/[가-힣]/g) ?? []).length;
    const latin = (text.match(/[A-Za-z]/g) ?? []).length;
    return hangul >= latin ? '한국어' : 'English';
}

function fixSystemPrompt(rulesText, lang) {
    const korean = /한국|korean/i.test(lang);
    const local = {
        en: `- Keep the spelling and vocabulary of ${/UK/i.test(lang) ? 'British English' : /US/i.test(lang) ? 'American English' : 'the reply (American or British)'}.`,
        ja: '- Write natural Japanese in standard Japanese characters, never simplified Chinese ones.',
        zh: '- Write in Simplified Chinese characters (简体中文) only.',
    }[langCode(lang)];
    return [
        `You are a copy editor for a web novel written in ${korean ? 'Korean' : lang}, by an author with strict style rules.`,
        'You will get the whole reply for context and a numbered list of sentences that break the rules, each with what is wrong.',
        `Rewrite ONLY those sentences so they break none of the rules below. Write the rewritten sentences in ${korean ? 'Korean' : lang}, the language of the reply; never translate.`,
        `- Keep the meaning, the speaker, the point of view, the tense, the tone and register${korean ? ' (존댓말/반말)' : ''}, the narrator's voice, quotation marks and line breaks exactly as they are.`,
        '- Change as little as possible. Do not add or remove story content, and do not touch words that are not part of the problem.',
        '- Use plain, natural words. Never swap in a rare, odd, or wrong word just to avoid a banned one, and never use one fixed substitute.',
        '- A banned root covers all its derived forms, so the replacement must not reuse the root.',
        ...(korean ? [] : ['- A Korean word in the rules is banned in the language of the reply too. The problems line names the wording to remove; a close synonym of it is no better.']),
        ...(local ? [local] : []),
        '- A word in another writing system (a foreign letter glued into a word, or a foreign-language word in the narration) is written in the reply\'s own language and script.',
        '- A corrective contrast is rewritten as a direct statement of what is true: "A가 아니라 B" becomes B, "not A but B" becomes B, and a run of negated sentences ("He did not A. He did not B. He C.") becomes the affirmative action or one plain sentence. Keep any joke or attitude the original carried.',
        '',
        'Rules:',
        rulesText,
        '',
        'Output ONLY one JSON object, no commentary, no code fence: {"fixes":[{"i":1,"text":"rewritten sentence"}]}',
    ].join('\n');
}

/** Groups issues by sentence: [{ start, end, text, problems: string[] }] */
function problemSentences(mes, scan) {
    const targets = fixableIssues(scan.issues);
    const out = [];
    for (const r of scan.sentences) {
        const inside = targets.filter(i => i.index < r.end && i.index + i.length > r.start);
        if (!inside.length) continue;
        out.push({
            start: r.start,
            end: r.end,
            text: mes.slice(r.start, r.end),
            problems: [...new Set(inside.map(i => `${TYPE_LABEL[i.type]} "${i.type === 'structure' ? i.word : i.text}"${i.note ? ` (${i.note})` : ''}`))],
        });
    }
    return out;
}

/** Accepts the shapes models actually send: {fixes:[…]}, a bare array, i as a string, text under another key. */
function readFixes(parsed) {
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.fixes) ? parsed.fixes : Array.isArray(parsed?.sentences) ? parsed.sentences : [];
    const out = new Map();
    list.forEach((f, k) => {
        const i = Number(f?.i ?? f?.index ?? f?.id ?? k + 1) - 1;
        const text = String(f?.text ?? f?.fixed ?? f?.rewrite ?? f?.sentence ?? '').trim();
        if (Number.isInteger(i) && i >= 0 && text) out.set(i, text);
    });
    return out;
}

/**
 * A reply as pieces { orig, text, why }: untouched text has orig === text, a rewritten sentence keeps what
 * it replaced, so each rewrite can be shown next to its original and taken or left on its own.
 */
function replaceIn(pieces, start, end, next, why) {
    const out = [];
    let merged = null;
    let at = 0;
    for (const p of pieces) {
        const a = Math.max(start - at, 0);
        const b = Math.min(end - at, p.text.length);
        at += p.text.length;
        if (b <= a) {
            out.push(p);
            continue;
        }
        if (!merged) merged = { orig: '', text: '', why: [] };
        if (p.orig === p.text) {
            // Untouched: only the sentence itself is taken out of it
            if (a > 0) out.push({ orig: p.text.slice(0, a), text: p.text.slice(0, a), why: [] });
            merged.orig += p.text.slice(a, b);
        } else {
            // Rewritten in an earlier round: whatever is left of it stays with its original
            merged.orig += p.orig;
            merged.text += p.text.slice(0, a);
        }
        if (!merged.placed) {
            merged.text += next;
            merged.placed = true;
            out.push(merged);
        }
        merged.why = [...new Set([...merged.why, ...p.why, ...why])];
        if (b < p.text.length) {
            if (p.orig === p.text) out.push({ orig: p.text.slice(b), text: p.text.slice(b), why: [] });
            else merged.text += p.text.slice(b);
        }
    }
    return out;
}

const joined = pieces => pieces.map(p => p.text).join('');

/** One rewrite round; returns the new pieces and how many sentences changed. */
async function fixRound(pieces, prev, retry) {
    const text = joined(pieces);
    const scan = scanReply(text, prev);
    const targets = problemSentences(text, scan);
    if (!targets.length) return { pieces, applied: 0, targets: 0 };
    const story = maskNonStory(text).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 8000);
    const list = targets.map((t, i) => `${i + 1}. ${t.text}\n   problems: ${t.problems.join('; ')}`).join('\n');
    const again = retry ? '\n\nThese sentences were already rewritten once and still break the rules. Change the flagged words to different, plain words this time; a derived form of a banned root is still banned.' : '';
    const reply = await sideGenerate(fixSystemPrompt(getRules().raw, replyLanguage(story)), `<reply>\n${story}\n</reply>\n\n<sentences_to_fix>\n${list}\n</sentences_to_fix>${again}\n\nOutput the JSON object only.`);
    const byIndex = readFixes(extractJson(reply));
    let out = pieces;
    let applied = 0;
    for (let k = targets.length - 1; k >= 0; k--) {
        const t = targets[k];
        const next = byIndex.get(k);
        // From the last sentence back, so the ranges before it stay valid
        if (!next || next === t.text) continue;
        out = replaceIn(out, t.start, t.end, next, t.problems);
        applied++;
    }
    return { pieces: out, applied, targets: targets.length };
}

/**
 * Rewrites the sentences that break the rules.
 * @param {number} mesId
 * @param {{ review?: (edits: { before: string, after: string, why: string[] }[]) => Promise<Set<number>|null> }} [opts]
 *   `review` shows the rewrites first and returns the ones to use (null = none). Without it they go straight in.
 */
export async function fixMessage(mesId, { review } = {}) {
    return guarded(`fix:${mesId}`, async () => {
        const c = ctx();
        const m = c.chat?.[mesId];
        if (!m) return 0;
        if (stillGenerating(m)) {
            toast('info', '이 답변은 아직 생성 중이에요. 끝난 뒤에 고쳐 주세요.');
            return 0;
        }
        const scan = scanMessage(mesId);
        const first = scan ? problemSentences(m.mes, scan).length : 0;
        if (!first) {
            toast('info', scan?.issues.length ? '고칠 문장이 없어요. 소유 표현 · 양자택일 질문 · 유저 말 되받기는 표시만 해요.' : '고칠 문장이 없어요.');
            return 0;
        }
        // The side call takes seconds, and the user may switch chats meanwhile (background-reply
        // extensions make that normal). Writing then would render and save into the wrong chat.
        const chatAtStart = c.getCurrentChatId?.();
        const mesAtStart = m.mes;
        const prev = previousReplyText(mesId);
        // False (with a notice) when the chat or the message is no longer the one the rewrite was made for
        const stillHere = () => {
            if (chatAtStart !== undefined && c.getCurrentChatId?.() !== chatAtStart) {
                toast('warning', '고치는 동안 다른 채팅으로 옮겨서 적용하지 않았어요. 그 채팅으로 돌아가서 다시 눌러 주세요.', '레모나', { timeOut: 10000 });
                return false;
            }
            if (c.chat?.[mesId] !== m || m.mes !== mesAtStart || stillGenerating(m)) {
                toast('warning', '고치는 동안 메시지가 바뀌어서 적용하지 않았어요. 다시 눌러 주세요.', '레모나', { timeOut: 10000 });
                return false;
            }
            return true;
        };
        const pending = toast('info', `문장 ${first}개 고치는 중…`, '레모나', { timeOut: 0, extendedTimeOut: 0 });
        try {
            // A rewrite sometimes keeps the banned root in another form; one more round on just those
            let pieces = [{ orig: m.mes, text: m.mes, why: [] }];
            let applied = 0;
            for (let round = 0; round < 2; round++) {
                let r;
                try {
                    r = await fixRound(pieces, prev, round > 0);
                } catch (e) {
                    // The retry is a bonus: keep what the first round fixed
                    if (round === 0 || e?.name === 'CancelledError') throw e;
                    console.warn(LOG, 'second fix round failed', e);
                    break;
                }
                pieces = r.pieces;
                applied += r.applied;
                if (!r.targets) break;
                if (c.getCurrentChatId?.() !== chatAtStart || m.mes !== mesAtStart) break;
            }
            if (!stillHere()) return 0;
            const edits = pieces.filter(p => p.orig !== p.text);
            if (!applied || !edits.length) {
                toast('warning', 'AI가 문장을 그대로 돌려줬어요. 다시 눌러 보거나, 보조 API를 다른 모델로 바꿔 보세요.', '레모나', { timeOut: 10000 });
                return 0;
            }
            let used = edits.length;
            if (review) {
                toastr.clear(pending);
                const take = await review(edits.map(p => ({ before: p.orig, after: p.text, why: p.why })));
                if (!take?.size) {
                    toast('info', '바꾸지 않았어요.');
                    return 0;
                }
                if (!stillHere()) return 0;
                edits.forEach((p, i) => {
                    if (!take.has(i)) p.text = p.orig;
                });
                used = edits.filter((_, i) => take.has(i)).length;
            }
            const mes = joined(pieces);
            const owned = displayOwnedByOther(mesId);
            m.extra ??= {};
            // A second fix keeps the first original, so undo goes all the way back
            const undo = { lemona_original: undoText(m) || m.mes, lemona_fixed: textMark(mes) };
            Object.assign(m.extra, undo);
            // SillyTavern swaps m.extra with the swipe's own copy when swiping; keep the undo there too
            const info = Array.isArray(m.swipe_info) ? m.swipe_info[m.swipe_id ?? 0] : null;
            if (info) {
                info.extra ??= {};
                Object.assign(info.extra, undo);
            }
            m.mes = mes;
            if (Array.isArray(m.swipes) && m.swipes[m.swipe_id ?? 0] !== undefined) m.swipes[m.swipe_id ?? 0] = mes;
            // A display_text that was a plain copy of the message is ours to keep in sync;
            // one another extension transformed is left alone and reported instead.
            if (typeof m.extra.display_text === 'string' && !owned) m.extra.display_text = mes;
            c.updateMessageBlock(mesId, m);
            await c.saveChat();
            await c.eventSource.emit(c.event_types.MESSAGE_EDITED, mesId);
            const left = fixableIssues(scanMessage(mesId)?.issues ?? []).length;
            toast(left ? 'warning' : 'success', left ? `${used}문장을 고쳤어요. 아직 ${left}개가 남았어요. 한 번 더 누르면 남은 것만 고쳐요.` : `${used}문장을 고쳤어요.`);
            if (owned) toast('info', '다른 확장이 이 메시지의 화면 표시를 맡고 있어요(번역 등). 고친 내용은 저장됐지만, 화면에 보이려면 그 확장을 다시 실행해 주세요.', '레모나', { timeOut: 12000 });
            return used;
        } finally {
            toastr.clear(pending);
        }
    });
}

export async function undoFix(mesId) {
    const c = ctx();
    const m = c.chat?.[mesId];
    const orig = undoText(m);
    if (!orig) return false;
    const owned = displayOwnedByOther(mesId);
    m.mes = orig;
    if (Array.isArray(m.swipes) && m.swipes[m.swipe_id ?? 0] !== undefined) m.swipes[m.swipe_id ?? 0] = orig;
    if (typeof m.extra.display_text === 'string' && !owned) m.extra.display_text = orig;
    delete m.extra.lemona_original;
    delete m.extra.lemona_fixed;
    const info = Array.isArray(m.swipe_info) ? m.swipe_info[m.swipe_id ?? 0] : null;
    if (info?.extra) {
        delete info.extra.lemona_original;
        delete info.extra.lemona_fixed;
    }
    c.updateMessageBlock(mesId, m);
    await c.saveChat();
    await c.eventSource.emit(c.event_types.MESSAGE_EDITED, mesId);
    console.info(LOG, 'fix undone', mesId);
    return true;
}
