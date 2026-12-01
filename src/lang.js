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

function compose({ cho, jung, jong }) {
    return String.fromCharCode(SBASE + (cho * NJUNG + jung) * NJONG + jong);
}

/** Initial consonant of a syllable as a jamo letter ('' for non-Hangul). */
export function onsetOf(ch) {
    const d = decompose(ch);
    return d ? CHO[d.cho] : '';
}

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
