// Language helpers for the ban checker (v2.0).
//
// Detection only: nothing here is sent to the model. Each helper follows a known property of the
// language so that one banned item catches its inflected and spelled-differently forms, while words
// that only look alike are left alone.
//
// Korean  — agglutinative predicates: stem + endings, with vowel contraction and irregular stems
//           (르/ㄷ/ㅂ/ㅅ/ㅎ, 하+여→해). A banned predicate is matched by its stem and the first consonant
//           of the syllable that carries the ending, because that consonant survives contraction
//           (찢어발기+어 → 찢어발겨, 매+었 → 맸). Irregularity is lexical, not predictable from the
//           shape alone (Oh, Lim & Park, "Lexically conditioned realization ambiguity in Korean
//           predicate morphology"), so only the 르-irregular is generated and the rest are listed.
//           Spacing (띄어쓰기) varies in real text, so multi-syllable phrases allow a space anywhere.
// Japanese — 五段 verbs change the last kana across the a/i/u/e/o rows and take 音便 (っ/ん/い) before
//           て/た; 一段 verbs keep their stem. Okurigana and kanji/kana spelling vary (刻み込む/刻みこむ).
// English  — inflection by WordNet Morphy's detachment rules run in reverse (+s/+es/+ed/+ing, e-drop,
//           consonant doubling, y→i) plus a short exception list for irregular verbs.
// Chinese  — no spaces, so phrases are matched as character strings; traditional characters are
//           mapped one-to-one to simplified first (the OpenCC idea, a small table, length-preserving
//           so highlight positions stay right).

// ---------------------------------------------------------------- Korean (Hangul jamo arithmetic)

const SBASE = 0xac00;
const NJUNG = 21;
const NJONG = 28;
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

export function isHangulSyllable(ch) {
    const c = ch?.charCodeAt(0) ?? 0;
    return c >= SBASE && c <= 0xd7a3;
}

export function decompose(ch) {
    if (!isHangulSyllable(ch)) return null;
    const i = ch.charCodeAt(0) - SBASE;
    return { cho: Math.floor(i / (NJUNG * NJONG)), jung: Math.floor(i / NJONG) % NJUNG, jong: i % NJONG };
}

export function compose({ cho, jung, jong }) {
    return String.fromCharCode(SBASE + (cho * NJUNG + jung) * NJONG + jong);
}

/** Initial consonant of a syllable as a jamo letter ('' for non-Hangul). */
export function onsetOf(ch) {
    const d = decompose(ch);
    return d ? CHO[d.cho] : '';
}

// Josa, longest first so 에서 is tried before 에 (the ban checker and the repeat breaker strip these)
export const KO_PARTICLES = ['으로서', '으로써', '이라도', '에게서', '한테서', '께서', '에서', '으로', '이나', '이랑', '처럼', '에게', '한테', '까지', '부터', '보다', '마저', '조차', '이며', '이고', '은', '는', '이', '가', '을', '를', '도', '만', '의', '에', '과', '와', '로', '나', '랑', '야', '아'];

// Endings that can follow a stem inside a listed word (찢어발기는, 전가시키려); stripped to reach the stem.
const KO_TAIL_ENDINGS = new Set(['는', '고', '며', '려', '게', '니', '면', '지', '던', '다']);
// Final consonants that are endings, not part of the stem: adnominal -ㄴ/-ㄹ, past -ㅆ, nominal -ㅁ
// (ㄹ and ㅁ are left out: too many nouns end in them, 두개골, 임계점.)
const ENDING_JONG = new Set([JONG.indexOf('ㄴ'), JONG.indexOf('ㅆ')]);
const AUX_LINK = new Set(['아', '어', '여']); // 긁어대, 헤집어놓: stem + 아/어 + auxiliary verb

/**
 * For a banned predicate written in one inflected form, the anchors that catch every other form:
 * [{ prefix, onset }] where a token matches when it starts with `prefix` and the next syllable
 * starts with `onset`. Returns [] when the word is not a predicate form or the stem is too short to be safe.
 *   찢어발긴 → 찢어발 + ㄱ   (찢어발기다, 찢어발겨, 찢어발겼다, 찢어발길)
 *   옭아맸   → 옭아 + ㅁ     (옭아매다, 옭아맨, 옭아매고)
 *   저당잡힌 → 저당잡 + ㅎ   (저당잡혀, 저당잡혔다)
 *   흐르는   → 흐 + ㄹ, 흘 + ㄹ (르-irregular: 흘러, 흘렀다) — only when the prefix is long enough
 */
export function koPredicateAnchors(word) {
    let syl = [...String(word ?? '').trim()];
    if (syl.length < 3 || !syl.every(isHangulSyllable)) return [];
    if (syl.length >= 4 && KO_TAIL_ENDINGS.has(syl[syl.length - 1])) syl = syl.slice(0, -1);
    const last = decompose(syl[syl.length - 1]);
    const inflected = ENDING_JONG.has(last.jong) || syl.length < [...word].length;
    // vowels that only show up contracted with an ending (ㅕ ㅘ ㅝ ㅙ ㅒ)
    const contracted = [6, 9, 14, 10, 3].includes(last.jung);
    const auxiliary = syl.length >= 3 && AUX_LINK.has(syl[syl.length - 2]);
    // A plain noun (자극제, 진원지) is not a predicate: prefix + onset would catch 자극적
    if (!inflected && !contracted && !auxiliary) return [];
    const prefix = syl.slice(0, -1).join('');
    if ([...prefix].length < 2) return [];
    const out = [{ prefix, onset: CHO[last.cho] }];
    // ㅂ-irregular: 눈물겨운/눈물겨워 come from 눈물겹다, whose stem shows before consonant endings
    if (CHO[last.cho] === 'ㅇ' && (last.jung === 13 || last.jung === 14 || last.jung === 9)) {
        const p = decompose(syl[syl.length - 2]);
        if (p && p.jong === 0 && syl.length >= 3) out.push({ prefix: syl.slice(0, -2).join('') + compose({ ...p, jong: JONG.indexOf('ㅂ') }), onset: '' });
    }
    // 르-irregular: 흐르 + 어 → 흘러 — the ㄹ moves onto the previous syllable
    if (syl[syl.length - 1].startsWith('르') || (CHO[last.cho] === 'ㄹ' && last.jung === 18)) {
        const p = decompose(syl[syl.length - 2]);
        if (p && p.jong === 0) out.push({ prefix: syl.slice(0, -2).join('') + compose({ ...p, jong: JONG.indexOf('ㄹ') }), onset: 'ㄹ' });
    }
    return out.filter(a => [...a.prefix].length >= 2);
}

export function matchesAnchor(token, { prefix, onset }) {
    if (!token.startsWith(prefix)) return false;
    if (!onset) return true;
    return token.length > prefix.length && onsetOf(token[prefix.length]) === onset;
}

/** A Hangul phrase as a regex that tolerates any spacing between syllables (눈곱 만큼도 = 눈곱만큼도). */
export function koSpacingRegex(phrase) {
    const chars = [...String(phrase).replace(/\s+/g, '')].map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`(?<![가-힣])${chars.join('[ \\t]?')}`, 'g');
}

/**
 * Words that start with a banned root but are a different word (homographs and lexicalised compounds).
 * Each entry: root → test(token, nextWord) returning true when the token is NOT the banned word.
 */
export const KO_FALSE_FRIENDS = {
    // 적의(敵意, hostility) vs 적의(敵 + 의, "the enemy's"): hostility comes with its own verbs
    적의: (tok, next) => tok === '적의' && !/^(?:어린|서린|가득|섞|담|품|띤|드러|번뜩|이글|품은)/.test(next),
    미세: tok => tok.startsWith('미세먼지'),
    가중: tok => tok.startsWith('가중치'),
    구축: tok => tok.startsWith('구축함'),
    전가: (tok, next) => tok.startsWith('전가의') && next.startsWith('보도'), // 전가의 보도 (傳家寶刀)
    고조: tok => /^고조(?:부|모|할)/.test(tok), // 고조부 (great-great-grandfather)
};

// Hearsay endings (-다고 한다 contracted). v8.6's Korean toggle bans them in narration.
// Each needs the stem in front to look like a reported clause, so that ordinary verbs ending the same
// way are left alone: 자란다/바란다/모자란다 (라다 verbs), 달랜다 (달래다), 들이댄다/갖다 댄다 (대다).
const HEARSAY_RE = /(?:[가-힣]*?)([가-힣])(단다|댄다|란다|랜다|다나|라나|다더니)(?=[.!?…,\s"'”’]|$)/g;
const HEARSAY_NOT = /(?:^|[^가-힣])(?:자란다|바란다|모자란다|달랜다|들이댄다|댄다|갖다\s?댄다|다란다)$/;

export function koHearsayHits(narration) {
    const out = [];
    for (const m of narration.matchAll(HEARSAY_RE)) {
        const whole = m[0];
        const before = m[1];
        const ending = m[2];
        const d = decompose(before);
        if (!d) continue;
        if (HEARSAY_NOT.test(narration.slice(Math.max(0, m.index - 4), m.index + whole.length))) continue;
        // 했단다 / 간단다 / 먹는단다 / 이란다 / 아니란다 / 하랜다: past ㅆ, present ㄴ, 는, 이, 니, 하, 거
        const ok =
            JONG[d.jong] === 'ㅆ' ||
            (/^(?:단다|댄다)$/.test(ending) && JONG[d.jong] === 'ㄴ') ||
            /[는이니하거]/.test(before) ||
            /^(?:다나|다더니)$/.test(ending) && (JONG[d.jong] === 'ㅆ' || JONG[d.jong] === 'ㄴ' || /[렇는]/.test(before));
        if (!ok) continue;
        out.push({ index: m.index, length: whole.length, word: `-${ending}` });
    }
    return out;
}

// ---------------------------------------------------------------- English (Morphy in reverse)

const EN_IRREGULAR = {
    catch: ['caught'], hold: ['held'], bite: ['bit', 'bitten'], tighten: [], clench: [], hitch: [],
    flare: [], dilate: [], turn: [], drop: [], flip: [], file: [], make: ['made'], chill: [], cool: [],
};

/** Inflected forms of an English word: base, -s, -ed, -ing (+ irregulars). */
export function enForms(base) {
    const w = String(base).toLowerCase();
    const forms = new Set([w, ...(EN_IRREGULAR[w] ?? [])]);
    const cvc = /[^aeiou][aeiou][bdgklmnprt]$/.test(w) && !/(?:en|er|on|el)$/.test(w);
    if (/(?:s|x|z|ch|sh)$/.test(w)) forms.add(`${w}es`);
    else if (/[^aeiou]y$/.test(w)) forms.add(`${w.slice(0, -1)}ies`);
    else forms.add(`${w}s`);
    if (w.endsWith('e')) {
        forms.add(`${w}d`);
        forms.add(`${w.slice(0, -1)}ing`);
    } else if (/[^aeiou]y$/.test(w)) {
        forms.add(`${w.slice(0, -1)}ied`);
        forms.add(`${w}ing`);
    } else if (cvc && w.length <= 5) {
        forms.add(`${w}${w.at(-1)}ed`); // drop → dropped
        forms.add(`${w}${w.at(-1)}ing`);
    } else {
        if (!EN_IRREGULAR[w]?.length) forms.add(`${w}ed`); // catch → caught, not *catched
        forms.add(`${w}ing`);
    }
    return [...forms];
}

export function enFormsRe(base) {
    return `(?:${enForms(base).sort((a, b) => b.length - a.length).join('|')})`;
}

// ---------------------------------------------------------------- Japanese (五段 / 一段)

const GODAN_ROWS = {
    う: 'わいうえおっ', く: 'かきくけこい', ぐ: 'がぎぐげごい', す: 'さしすせそ', つ: 'たちつてとっ',
    ぬ: 'なにぬねのん', ぶ: 'ばびぶべぼん', む: 'まみむめもん', る: 'らりるれろっ',
};
const E_I_ROW = /[いきぎしじちぢにひびぴみりえけげせぜてでねへべぺめれ]$/;

/**
 * Regex source for every conjugated form of a dictionary-form verb.
 * 一段 (…iる/…eる, written with kana before る): stem + anything. 五段: stem + one kana of its row.
 * `ichidan` forces the 一段 reading (見る/着る style verbs whose kana is in the kanji).
 */
export function jaVerbRe(dict, { ichidan } = {}) {
    const d = String(dict);
    const last = d.at(-1);
    const stem = d.slice(0, -1);
    if (last === 'る' && (ichidan ?? E_I_ROW.test(stem))) return `${stem}(?:る|れ|ろ|よ|た|て|な|ま|ず|させ|られ)?`;
    const row = GODAN_ROWS[last];
    return row ? `${stem}[${row}]` : d;
}

// ---------------------------------------------------------------- Chinese (traditional → simplified)

const T2S_PAIRS =
    '這这來来對对極极鮮鲜說说與与種种謂谓為为們们讓让勸劝麼么個个時时會会裡里裏里樣样現现發发實实過过還还嗎吗點点後后聽听開开關关見见長长東东麗丽戰战經经從从愛爱頭头臉脸聲声氣气學学問问間间覺觉認认識识視视號号樂乐處处應应當当歡欢隻只邊边驚惊變变隱隐張张輕轻歲岁熱热錯错傳传帶带將将進进書书員员華华紀纪則则陣阵緊紧親亲類类誰谁說说話话裝装難难無无麼么鬆松魚鱼鬥斗彷仿彿佛黃黄寫写顯显';
const T2S = new Map();
for (let i = 0; i + 1 < T2S_PAIRS.length; i += 2) T2S.set(T2S_PAIRS[i], T2S_PAIRS[i + 1]);

/** Length-preserving traditional → simplified for the characters the checks use. */
export function toSimplified(text) {
    let out = '';
    for (const ch of String(text ?? '')) out += T2S.get(ch) ?? ch;
    return out;
}

// ---------------------------------------------------------------- per-language pattern sets

/**
 * "Worn" items from the preset's 🇺🇸 / 🇯🇵 / 🇨🇳 cliché toggles. The toggles allow one per reply
 * and not the same one in consecutive replies, so they are treated like restrained words.
 * Only used while the matching toggle is on.
 */
export function wornPatterns(lang) {
    const P = (word, src, flags = 'gi') => ({ word, re: new RegExp(src, flags) });
    if (lang === 'en') {
        const POSS = '(?:his|her|their|my|your|its)';
        return [
            P('breath hitching/catching', `\\b(?:${POSS}\\s+)?breath\\s+(?:${enFormsRe('hitch')}|${enFormsRe('catch')})\\b`),
            P('caught in the throat', `\\b${enFormsRe('catch')}\\s+in\\s+${POSS}\\s+throat\\b`),
            P('pupils dilating', `\\bpupils\\s+(?:${enFormsRe('dilate')}|${enFormsRe('blow')}|blown)\\b`),
            P('nostrils flaring', `\\bnostrils\\s+${enFormsRe('flare')}\\b`),
            P('jaw clenching', `\\bjaw\\s+(?:${enFormsRe('clench')}|${enFormsRe('tighten')}|${enFormsRe('tick')})\\b|\\b(?:${enFormsRe('clench')}|${enFormsRe('tighten')})\\s+${POSS}\\s+jaw\\b`),
            P('stomach turning/dropping', `\\bstomach\\s+(?:${enFormsRe('turn')}|${enFormsRe('drop')}|${enFormsRe('flip')}|${enFormsRe('twist')})\\b`),
            P('barely above a whisper', `\\bbarely\\s+above\\s+a\\s+whisper\\b`),
            P('watery laugh', `\\bwatery\\s+laugh\\b`),
            P('mental note', `\\b${enFormsRe('make')}\\s+a\\s+mental\\s+note\\b|\\b${enFormsRe('file')}\\s+(?:it|that|this|the\\s+\\w+)\\s+away\\b`),
            P('the hollow of', `\\bthe\\s+(?:hollow|dip)\\s+of\\b`),
            P('Look at you', `["“]\\s*look at (?:you|him|her)\\b`),
            // v2.2: the rest of the 🇺🇸 toggle's list that a pattern can find without reading the scene
            P('biting lip/nails', `\\b${enFormsRe('bite')}\\s+(?:down\\s+on\\s+)?${POSS}\\s+(?:lower\\s+|bottom\\s+)?(?:lip|lips|nails?|thumbnail)\\b`),
            P('hugging knees', `\\b${enFormsRe('hug')}\\s+${POSS}\\s+knees\\b`),
            P('hair out of face', `\\b(?:${enFormsRe('blow')}|blew|blown|${enFormsRe('spit')}|spat)\\s+(?:a\\s+(?:strand|lock)\\s+of\\s+)?(?:${POSS}\\s+)?hair\\s+(?:out\\s+of|from)\\s+${POSS}\\s+(?:face|eyes)\\b`),
            P('callused hands', `\\bcallo?used\\s+(?:hands?|fingers?|palms?|thumbs?)\\b`),
            P('structural/clinical…', `\\b(?:structural|tactical|clinical|mechanical)(?:ly)?\\b`),
            P('catalogued/logged', `\\b(?:catalogu?(?:e|ed|es|ing)|logged|stored\\s+the\\s+information|${enFormsRe('note')}\\s+(?:it|that|this|the\\s+way|how))\\b`),
            P('stacked intensifier', `\\b(?:extremely|utterly|impossibly|incredibly)\\b`),
            P('Victorian comparison', `\\b(?:like|as)\\s+(?:a\\s+|some\\s+)?victorian\\b`),
            P('probably cost more than', `\\bprobably\\s+(?:cost|costs|worth)\\s+more\\s+than\\b`),
            P('Tell me…', `["“]\\s*tell me\\b`),
            P('cushion dips', `\\b(?:cushion|mattress|couch|sofa|bed)\\s+(?:${enFormsRe('dip')}|${enFormsRe('sink')}|sank|sunk)\\b`),
        ];
    }
    if (lang === 'ja') {
        return [
            P('巨躯・巨体', '巨躯|巨体|大きな体躯', 'g'),
            P('万力のような', '(?:万力|まんりき)(?:の|で)', 'g'),
            P('鋼・鉄の腕', '(?:鋼|鉄)のような腕|鉄の枷', 'g'),
            P('心のメモ', '心のメモ|脳内メモ|頭の中のメモ', 'g'),
            P('記憶に刻み込む', `記憶に(?:刻|きざ)み(?:込|こ)[まみむめもん]`, 'g'),
            P('脳髄', `脳髄|のうずい|脳が${jaVerbRe('焼き切れる', { ichidan: true })}|脳が焼け`, 'g'),
            P('思考が白く染まる', `思考が(?:白|しろ)く(?:染|そ)ま`, 'g'),
            // v2.2: the rest of the 🇯🇵 toggle's list (kana spellings are folded before matching)
            P('大柄な体', '大柄な(?:体|身体|からだ)', 'g'),
            P('しっかりと覚えておこう', 'しっかり(?:と)?覚えておこう', 'g'),
            P('脳髄が痺れる', '脳髄が(?:痺|しび)れ|限界まで膨張', 'g'),
            P('待って', '待って(?:、待ってってば|ってば|ぇ)?|まってぇ', 'g'),
        ];
    }
    if (lang === 'zh') {
        return [
            P('这就是……', '原来这就是|这就是所谓的|这就是|这便是|这是一种', 'g'),
            P('反差', '极致的反差|强烈的反差感|反差感', 'g'),
            P('鲜明的对比', '形成了?鲜明的对比|与[^，。！？]{1,12}形成(?:了)?对比', 'g'),
        ];
    }
    return [];
}

/** Corrective-contrast shapes in Chinese and Japanese (the 🚫 FORMAT BAN covers every language). */
export const ZH_CONTRAST_RE = /不是[^，。！？；\n]{1,20}[，,]?\s*而是|与其说[^。！？\n]{1,24}不如说/;
export const JA_CONTRAST_RE = /(?:ではなく|じゃなく)(?:て)?[、，]/;

/** English narration staging a double take (v8.3+ English toggle): "Wait." "Hold on." "Not quite." */
export const EN_HINGE_RE = /^(?:wait|hold on|not quite|no\.\s*not quite|except)[.…—-]*$/i;

/** 서늘 in English: cool/chill/chilly used for a voice, a look, or a mood (🚫 ABSOLUTE BANS). */
const EN_COLD = `(?:${enFormsRe('chill')}|chilly|chillier|${enFormsRe('cool')}|cooler|coolly)`;
const EN_COLD_TARGET = '(?:voice|tone|gaze|look|eyes|stare|glance|smile|expression|words|mood|silence|edge|reply|answer)s?';
export const EN_COLD_RE = new RegExp(
    `\\b${EN_COLD}\\s+(?:\\w+\\s+)?${EN_COLD_TARGET}\\b|\\b${EN_COLD_TARGET}\\s+(?:was|were|went|grew|turned|stayed|sounded|felt)?\\s*(?:\\w+\\s+)?${EN_COLD}\\b`,
    'gi',
);

// ================================================================ v2.2: multilingual matching
//
// Grounding (papers read for this release):
// - Antislop (Paech et al., ICLR 2026): over-used strings are profiled per model against human text and
//   suppressed as strings. A string check only works if every spelling of the string reaches it, so the
//   text is normalised first (width, zero-width characters, decomposed Hangul, curly apostrophes).
// - Understanding and Mitigating Language Confusion in LLMs (Marchisio et al., EMNLP 2024): Korean,
//   Japanese and Chinese are the languages LLMs most often slip out of, at the word level (an English
//   or foreign-script word inside the line) and the line level. Their word-level check is script-based
//   for non-Latin targets and skips capitalised words; the script check below follows it.
// - KatFishNet (Park et al., ACL 2025) and the morphology-aware Korean excess-vocabulary study (2026):
//   Korean has to be read at the morpheme/lemma level (stem + 하다/되다/적/스럽다 fused, endings and
//   particles stripped), not by surface eojeol; the predicate anchors cover irregular stems for that.
// - "Not X, but When" (2026) on Mandarin 不是X\uFF0C而是Y: the tic has an optional 并 and variants; the
//   contrast checks for zh/ja/ko/en take the common surface variants.
// - Do LLMs have an English accent? (2024) and the 34-language AI-lexis study (2026): the same over-used
//   concept surfaces as each language's own word, so a ban stated once (서늘 → cool, chill) is matched
//   by its counterpart in the reply's language.

// ---------------------------------------------------------------- normalisation with an index map

const ZERO_WIDTH = /[\u00AD\u200B-\u200D\u2060\uFEFF]/;
const NEEDS_NORMALISE = /[\u00AD\u200B-\u200D\u2060\uFEFF\uFF01-\uFF5E｡-ﾟ\u1100-\u11FF\u2018\u2019\u201B\u2032]/;

// Half-width katakana → full-width (one to one; a following ﾞ/ﾟ is folded in below)
const HALF_KANA = 'ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ';
const FULL_KANA = 'ヲァィゥェォャュョッーアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン';

/**
 * Text the ban checks can match against, plus where each of its characters came from in the original:
 * full-width ASCII → ASCII, half-width katakana → full-width (with dakuten folded in), zero-width
 * characters and soft hyphens dropped, conjoining Hangul jamo composed into syllables, curly
 * apostrophes → '. Returns null when nothing needs changing (the common case).
 */
export function normaliseForScan(text) {
    const src = String(text ?? '');
    if (!NEEDS_NORMALISE.test(src)) return null;
    let out = '';
    const from = []; // original start of each output char
    const to = []; // original end (exclusive)
    const push = (ch, a, b) => {
        out += ch;
        from.push(a);
        to.push(b);
    };
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        const c = ch.charCodeAt(0);
        if (ZERO_WIDTH.test(ch)) continue;
        // conjoining jamo: L V (T) → one syllable
        if (c >= 0x1100 && c <= 0x1112) {
            const v = src.charCodeAt(i + 1);
            if (v >= 0x1161 && v <= 0x1175) {
                const t = src.charCodeAt(i + 2);
                const jong = t >= 0x11a8 && t <= 0x11c2 ? t - 0x11a7 : 0;
                push(String.fromCharCode(SBASE + ((c - 0x1100) * NJUNG + (v - 0x1161)) * NJONG + jong), i, i + (jong ? 3 : 2));
                i += jong ? 2 : 1;
                continue;
            }
        }
        if (c >= 0xff01 && c <= 0xff5e) {
            push(String.fromCharCode(c - 0xfee0), i, i + 1);
            continue;
        }
        const k = HALF_KANA.indexOf(ch);
        if (k !== -1) {
            let full = FULL_KANA[k];
            const mark = src[i + 1];
            if (mark === 'ﾞ' || mark === 'ﾟ') {
                const voiced = String.fromCharCode(full.charCodeAt(0) + (mark === 'ﾞ' ? 1 : 2));
                if (/[カ-トハ-ホ]/.test(full) && (mark === 'ﾞ' || /[ハ-ホ]/.test(full))) {
                    push(voiced, i, i + 2);
                    i++;
                    continue;
                }
                if (full === 'ウ' && mark === 'ﾞ') {
                    push('ヴ', i, i + 2);
                    i++;
                    continue;
                }
            }
            push(full, i, i + 1);
            continue;
        }
        if (ch === '｡') {
            push('。', i, i + 1);
            continue;
        }
        if (ch === '､') {
            push('、', i, i + 1);
            continue;
        }
        if (ch === '\u2018' || ch === '\u2019' || ch === '\u201B' || ch === '\u2032') {
            push("'", i, i + 1);
            continue;
        }
        push(ch, i, i + 1);
    }
    return { text: out, from, to };
}

/** Maps hits found in normalised text back onto the original text. */
export function remapHits(hits, norm) {
    if (!norm) return hits;
    return hits.map(h => {
        const a = norm.from[h.index] ?? h.index;
        const last = h.index + Math.max(1, h.length) - 1;
        const b = norm.to[last] ?? a + h.length;
        return { ...h, index: a, length: b - a };
    });
}

/** Katakana → hiragana, one to one, so ノウズイ and のうずい match the same pattern. */
export function kanaFold(text) {
    return String(text ?? '').replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

// ---------------------------------------------------------------- Chinese: more traditional forms

// Characters the zh checks below use (contrast frames, "not even a speck", cold voice/look), one to one
const T2S_MORE =
    '並并僅仅絲丝毫毫語语線线氣气涼凉陰阴颼飕寒寒冷冷聲声調调眼眼氛氛絕绝對对態态們们這这個个說说還还嗎吗讓让須须於于產产當当歸归總总滿满廣广雖虽則则陽阳隨随質质據据壓压帶带鐵铁鋼钢槍枪劍剑殺杀臟脏腦脑髮发鬆松際际實实驗验層层義义彈弹靜静專专貓猫讀读邊边體体劇剧' +
    // v2.5: the words in bans-translate.js and moves.js
    '執执悶闷響响鈍钝細细幾几見见聞闻極极詭诡誕诞龐庞壯壮碩硕膩腻脹胀腫肿顱颅頜颌筆笔獵猎獸兽軌轨跡迹盤盘繞绕敵敌臨临衝冲龜龟縫缝動动漣涟餘余斷断續续間间貧贫單单乾干劑剂興兴奮奋淚泪輕轻價价錢钱慘惨擊击積积縛缚錮锢纏缠飢饥饑饥渴渴轉转詔诏悅悦織织構构築筑糞粪淺浅遲迟異异膚肤顯显諷讽漲涨點点頭头臉脸紅红熱热燙烫聳耸搖摇頓顿嘆叹歎叹開开視视撥拨撓挠撫抚嚥咽喚唤審审懸悬';
for (let i = 0; i + 1 < T2S_MORE.length; i += 2) if (!T2S.has(T2S_MORE[i])) T2S.set(T2S_MORE[i], T2S_MORE[i + 1]);

// ---------------------------------------------------------------- 서늘 / 눈곱만큼도 in the reply's language

/**
 * The 🚫 ABSOLUTE BANS name 서늘 "and its translations for a voice, look, or mood" and 눈곱만큼도 "and any
 * other not-even-a-speck phrase". These are the counterparts in Japanese and Chinese replies (English 서늘
 * is EN_COLD_RE). Each needs its target nearby so ordinary cold weather or a cold drink stays allowed.
 */
export const JA_COLD_RE = /(?:冷ややか|ひややか|ひんやり|冷え冷え|ひえびえ|冷たい|冷たく|つめたい|つめたく|冷えきった|冷え切った|底冷え)[なとしたのする]{0,3}(?:[^\s。、\uFF01\uFF1F「」]{0,4})(?:声|こえ|声音|口調|視線|目|眼|瞳|まなざし|眼差し|笑み|微笑|表情|空気|沈黙|響き|一瞥|言葉)/g;
export const ZH_COLD_RE = /(?:冷冷|冰冷|阴冷|森冷|清冷|凉凉|冰凉|寒凉|冷飕飕|发凉|凉意|寒意|冷意)(?:的|地)?(?:[^\s\uFF0C。\uFF01\uFF1F“”]{0,3})(?:声音|嗓音|语气|语调|声线|目光|眼神|视线|眼睛|笑|笑意|笑容|表情|气氛|空气|沉默|话)/g;
/** Not-even-a-speck phrases (the 눈곱만큼도 family) in each language. */
export const SPECK_RE = {
    en: /\b(?:not|nor|without|never)\s+(?:even\s+)?(?:a|one|an)\s+(?:speck|shred|iota|jot|smidgen|smidge|whit|scintilla|mote|crumb)\s+of\b|\bnot\s+(?:one|a)\s+(?:speck|shred|iota|jot|whit)\b/gi,
    ja: /微塵も|みじんも|毛ほども|爪の先ほども|爪の垢ほども|これっぽっちも|一ミリも|1ミリも|欠片も|かけらも/g,
    zh: /一丝一毫|丝毫|分毫|半分半毫|一星半点|半点|一点点也/g,
};

// ---------------------------------------------------------------- contrast frames (🚫 "No corrective contrast")

// zh: 不是X\uFF0C而是Y with optional 并, 并非/并不是, "not only X but Y" (不仅仅是/不只是 … 更是/而是), 与其说…不如说
export const ZH_CONTRAST_RE2 = /(?:并)?(?:不是|并非|不只是|不仅仅是|不仅是)[^\uFF0C。\uFF01\uFF1F\uFF1B\n]{1,24}[\uFF0C,]?\s*(?:而是|更是|反而是)|与其说[^。\uFF01\uFF1F\n]{1,24}不如说/;
// ja: AではなくB (with or without a comma; not ではなくなる "stops being"), AというよりB, AどころかB as correction
export const JA_CONTRAST_RE2 = /(?:ではなく|じゃなく|でなく)(?!な[るりっ]|て?も|ちゃ|ては)(?:て)?[、\uFF0C]?|というより(?:も|は)?[、\uFF0C]|と言うより(?:も|は)?[、\uFF0C]/;
// ko: 것이/게/건 아니라, (이)라기보다(는)
export const KO_CONTRAST_RE2 = /(?:[가-힣]+(?:이|가)|게|건|거)\s?아니라[,\s]|[가-힣](?:이)?라기보다(?:는)?[,\s]/;
// en across two sentences: "It wasn't X. It was Y." / "He didn't X. He Y-ed."
export const EN_NEG_LEAD = /^["'“(]*\s*(it|this|that|he|she|they|i|you|we)\s+(wasn't|was not|isn't|is not|weren't|were not|didn't|did not|doesn't|does not)\b/i;
/** The affirmative that answers an EN_NEG_LEAD sentence: "It wasn't X." → "It was Y.", "He didn't X." → "He Y-ed." */
export function enPosLead(subj, neg) {
    const n = String(neg).toLowerCase();
    const verb = /^was/.test(n) ? 'was' : /^is/.test(n) ? 'is' : /^were/.test(n) ? 'were' : /^did/.test(n) ? '(?:did|[a-z]+ed)' : '(?:does|[a-z]+s)';
    return new RegExp(`^["'“(]*\\s*${subj}\\s+${verb}\\b(?!\\s+not\\b)(?!n't)`, 'i');
}

// ---------------------------------------------------------------- staged double takes in ja / zh narration

/** Narration that stops to say "wait" (v9.1+: "shows it straight away"; 待って / 等等 only aloud). */
export const JA_HINGE_RE = /^(?:待て|待って|ちょっと待て|いや、?待て|いや|違う)[。…、\uFF01!―ー-]*$/;
export const ZH_HINGE_RE = /^(?:等等|等一下|等一等|不对|不\uFF0C不对|慢着)[。…\uFF0C\uFF01!—-]*$/;

// ---------------------------------------------------------------- scripts (language confusion)

/** Which writing system a letter belongs to: 'hangul' | 'han' | 'kana' | 'latin' | 'other' | '' (not a letter). */
export function scriptOf(ch) {
    if (/[가-힣\u1100-\u11FF㄰-㆏]/.test(ch)) return 'hangul';
    if (/[\u3041-\u309F\u30A0-\u30FA\u30FC-\u30FF\u31F0-\u31FF\uFF70]/.test(ch)) return 'kana';
    if (/\p{Script=Han}/u.test(ch)) return 'han';
    if (/\p{Script=Latin}/u.test(ch)) return 'latin';
    if (/\p{L}/u.test(ch)) return 'other';
    return '';
}

// Lowercase Latin words a Korean / Japanese / Chinese narration may carry: units and net shorthand
const LATIN_OK = new Set(['cm', 'mm', 'km', 'kg', 'mg', 'ml', 'kcal', 'lol', 'ok', 'www', 'vs', 'etc', 'http', 'https', 'com']);
// Scripts a reply in each language is written in. Hanja in Korean narration and kana in Chinese count as stray.
const HOME = { ko: ['hangul'], ja: ['han', 'kana'], zh: ['han'], en: ['latin'] };

function latinOk(word, before) {
    // Capitalised words, acronyms and brand names are names, not slips (Marchisio et al. skip them too)
    if (/[A-Z]/.test(word)) return true;
    if (word.length < 3) return true;
    if (LATIN_OK.has(word)) return true;
    return /\d\s?$/.test(before); // 30cm, 5 kg
}

/**
 * Words in the wrong writing system for the reply's language (🔍 v9.0+: "a letter from another writing
 * system appears only when someone in the story is speaking that language").
 *   - glued mixes inside one word, anywhere (冰-blue, 차가운冰, 그녀의smile): never what a speaker says
 *   - a foreign-script word in the narration (dialogue may be in another language)
 * `story` is the masked reply; `narration` the same with dialogue blanked. Returns [{ index, length, word }].
 */
export function scriptHits(story, narration, lang) {
    const home = HOME[lang];
    if (!home) return [];
    // A reply mostly in another script means the language setting and the chat disagree (or a translator
    // rewrote it): flagging every word would be noise, so only mostly-on-language replies are checked
    let homeLetters = 0;
    let letters = 0;
    for (const ch of story) {
        const s = scriptOf(ch);
        if (!s) continue;
        letters++;
        if (home.includes(s)) homeLetters++;
    }
    if (!letters || homeLetters * 2 < letters) return [];
    const out = [];
    const WORD = /[\p{L}\p{N}]+(?:[-‐][\p{L}\p{N}]+)*/gu;
    for (const m of story.matchAll(WORD)) {
        const w = m[0];
        const runs = [];
        for (const ch of w) {
            const s = scriptOf(ch);
            if (!s) continue;
            if (!runs.length || runs[runs.length - 1].s !== s) runs.push({ s, text: ch });
            else runs[runs.length - 1].text += ch;
        }
        const kinds = new Set(runs.map(r => r.s));
        const inNarration = narration.slice(m.index, m.index + w.length).trim() === w;
        const before = story.slice(Math.max(0, m.index - 3), m.index);
        const foreign = runs.filter(r => !home.includes(r.s) && !(r.s === 'latin' && latinOk(r.text, before)));
        if (kinds.size > 1 && foreign.length) {
            // Korean or Chinese + a capitalised/acronym Latin part (SNS에서, iPhone으로, T恤) is ordinary
            out.push({ index: m.index, length: w.length, word: w, glued: true });
            continue;
        }
        if (kinds.size === 1 && foreign.length && inNarration) out.push({ index: m.index, length: w.length, word: w, glued: false });
    }
    return out;
}
