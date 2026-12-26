// v2.5: stock moves. "입꼬리를 올렸다", "피식 웃었다" and "미소 지었다" share no words, so phrase counting
// misses them, but they are one habit. Each group is a gesture or beat RP replies fall back on, with its
// common wordings in Korean, English (US and UK), Japanese and Chinese. Free: no API call, no meaning model.
// A move outside these groups is what "AI로 버릇 찾기" is for.

import { toSimplified } from './lang.js';

const EN_POSS = '(?:his|her|their|my|your|its|\\w+[\'’]s)';

/** label: shown in the drawer. note: what the model is told (a description, never the wording itself). */
const GROUPS = [
    {
        label: '웃음 · 입꼬리', note: 'A smile, smirk, or short laugh as the reaction',
        ko: '입꼬리|미소|피식|씨익|씩 웃|빙긋|빙그레|생긋|싱긋|히죽|킥킥|쿡쿡|비웃|웃음|웃었|웃으|웃는|웃더',
        en: `\\b(?:smil(?:e[sd]?|ing)|smirk\\w*|grin(?:s|ned|ning)?|chuckl\\w+|laugh\\w*|snicker\\w*|snigger\\w*)\\b|\\b(?:corners?|edges?) of ${EN_POSS} (?:mouth|lips)`,
        ja: '笑|微笑|口角|口の端|口元が(?:緩|ゆる)|にやり|ニヤ|くすくす|クスクス|くすっ|クスッ',
        zh: '笑|嘴角|唇角|勾唇',
    },
    {
        label: '한숨 · 숨', note: 'A sigh, a held or caught breath, or a slow exhale',
        ko: '한숨|숨을 (?:내쉬|내뱉|들이|삼|골|멈|몰아|죽|토)|숨이 (?:막|멎|가빠|거칠)|심호흡|날숨|들숨',
        en: '\\bsigh(?:s|ed|ing)?\\b|\\b(?:ex|in)hal(?:e[sd]?|ing)\\b|\\bbreath\\b[^.!?\\n]{0,24}\\b(?:caught|catch\\w*|hitch\\w*|held|out)\\b|\\b(?:caught|held|let out|took|drew|released|sucked in)\\b[^.!?\\n]{0,16}\\bbreath\\b',
        ja: 'ため息|溜息|溜め息|吐息|深呼吸|息を(?:吐|つ|呑|飲|の[んみ]|詰|止|殺|吸)',
        zh: '[叹嘆][了息口气]|深吸|呼出|屏住呼吸|倒吸|松了口气|吐出一口|呼吸一滞',
    },
    {
        label: '시선 · 눈길', note: 'A glance, a held gaze, or eyes turned away',
        ko: '시선|눈길|눈을 (?:피|돌|내리깔|가늘|치켜)|눈빛',
        en: `\\b(?:gaz(?:e[sd]?|ing)|glanc\\w+)\\b|\\b(?:look|turn)(?:s|ed|ing)? away\\b|\\baverted\\b|\\beyes\\b[^.!?\\n]{0,16}\\b(?:narrow|dropp|flick|dart|soften|drift)\\w*`,
        ja: '視線|眼差し|まなざし|目を(?:逸|そら|伏|細|向)',
        zh: '目光|视[线線]|移开眼|垂[下了]?眼|眯起',
    },
    {
        label: '눈썹 · 찌푸림', note: 'A raised brow, a frown, or a furrowed forehead',
        ko: '눈썹|미간|찌푸|찡그',
        en: '\\b(?:eye)?brows?\\b|\\bfrown\\w*|\\bfurrow\\w*|\\bscowl\\w*',
        ja: '眉|顔をしかめ',
        zh: '眉',
    },
    {
        label: '머리카락 만지기', note: 'Touching or pushing back hair',
        ko: '머리(?:카락|칼)?[을를] (?:쓸|넘|헝|긁|쓰다듬|매만)|뒷머리를|귀 뒤로 넘',
        en: `\\b(?:r[au]n(?:s|ning)?|rak(?:e[sd]?|ing)|push(?:es|ed|ing)?|tuck(?:s|ed|ing)?|brush(?:es|ed|ing)?|ruffl\\w+)\\b[^.!?\\n]{0,30}\\bhair\\b|\\bbehind ${EN_POSS} ear\\b`,
        ja: '髪を(?:かき|掻|撫|梳|払|いじ|耳)|頭を(?:掻|かい|かき|撫)',
        zh: '[撩拨理揉捋抚][^，。！？\\n]{0,6}(?:头发|发丝|长发|碎发)|挠了?挠?头',
    },
    {
        label: '붙잡기 · 손목 · 턱', note: 'Grabbing a wrist, hand, or chin, or reaching out',
        ko: '손목|턱(?:끝)?을 (?:잡|쥐|들|치켜)|손을 뻗|붙잡|움켜',
        en: `\\bwrists?\\b|\\b(?:caught|took|grabb\\w+|gripp\\w+|tilted|lifted|seized)\\b[^.!?\\n]{0,12}\\b(?:chin|hand)\\b|\\breach(?:es|ed|ing)? out\\b`,
        ja: '手首|顎を(?:掴|つか|持ち|上げ|取)|手を(?:伸ば|のば|掴|つか)',
        zh: '手腕|捏住[^，。！？\\n]{0,5}下巴|伸出?手|抓住|攥住',
    },
    {
        label: '입술 · 혀 · 침 삼키기', note: 'Biting or pressing lips, clicking the tongue, or swallowing',
        ko: '혀를 (?:찼|차|끌)|입술을 (?:깨|핥|달싹|꾹|다물|짓|말아|삐죽)|침을 (?:삼|꿀)|마른침',
        en: '\\b(?:lick|bit|bit(?:es?|ing)|press|purs|part)\\w*\\b[^.!?\\n]{0,14}\\blips?\\b|\\bswallow(?:s|ed|ing)?\\b|\\b(?:click|cluck|tut)\\w*\\b[^.!?\\n]{0,10}\\btongue\\b',
        ja: '舌打ち|唇を(?:噛|かん|かみ|舐|引き結|尖|とが)|(?:唾|つば|生唾)を|喉を鳴ら',
        zh: '舔了?舔|咬[^，。！？\\n]{0,4}唇|抿[^，。！？\\n]{0,4}[唇嘴]|咂舌|喉结|咽了',
    },
    {
        label: '어깨 · 고갯짓', note: 'A shrug, a nod, or a tilt or shake of the head',
        ko: '어깨를 (?:으쓱|들썩)|고개를 (?:끄덕|갸웃|갸우뚱|기울|저었|저으|절레|까딱)',
        en: '\\bshrug\\w*|\\bnod(?:s|ded|ding)?\\b|\\b(?:tilt|cock|shook|shak)\\w*\\b[^.!?\\n]{0,8}\\bhead\\b',
        ja: '肩を(?:すく|竦)|頷|うなず|首を(?:傾|かし|振|横|縦)',
        zh: '耸了?耸?肩|点了?点?头|歪了?歪?[着]?头|摇了?摇?头',
    },
    {
        label: '침묵 · 뜸', note: 'A silence or a beat before someone speaks',
        ko: '침묵|정적|잠시 (?:말|멈|뜸)|말을 (?:멈|잇지|삼켰)|한 박자|뜸을 들',
        en: '\\bsilen(?:ce|t|tly)\\b|\\bpaus(?:e[sd]?|ing)\\b|\\b(?:a|one) (?:long |single )?(?:beat|moment)\\b',
        ja: '沈黙|静寂|しばらく黙|一瞬の間|間を置',
        zh: '沉默|寂静|顿了[顿一]?|停顿|片刻',
    },
    {
        label: '낮은 목소리 · 속삭임', note: 'A voice dropping low, a murmur, or a whisper',
        ko: '낮게|나지막|나직|속삭|목소리를 낮|중얼|읊조',
        en: `\\b(?:murmur|whisper|mutter)\\w*|\\bvoice\\b[^.!?\\n]{0,14}\\b(?:low|dropp\\w+|lower\\w*)\\b|\\blow voice\\b|\\bunder ${EN_POSS} breath\\b`,
        ja: '囁|ささや|低い声|低く|呟|つぶや',
        zh: '低声|压低|低沉|轻声|喃喃|嘟囔|呢喃',
    },
    {
        label: '붉어진 얼굴 · 귀', note: 'A blush, burning ears, or hot cheeks',
        ko: '(?:얼굴|볼|뺨|귀|귓불|귀끝|목덜미)[이가은는까지도]{0,3} (?:붉|빨개|빨갛|새빨|달아|화끈|뜨거)|얼굴을 붉',
        en: '\\bblush\\w*|\\bflush(?:ed|ing|es)?\\b|\\b(?:cheeks?|ears?|face)\\b[^.!?\\n]{0,14}\\b(?:burn|heat|redden|warm|pink|red)\\w*\\b',
        ja: '(?:頬|顔|耳)[がをまで]{1,3}(?:赤|熱|染|火照)',
        zh: '脸[颊一都]{0,2}[红烫热]|红了脸|耳[朵尖根廓垂]{1,2}[^，。！？\\n]{0,4}[红烫热]',
    },
    {
        label: '심장 · 두근거림', note: 'A racing, skipping, or sinking heart',
        ko: '심장|심박|가슴이 (?:뛰|두근|철렁|내려앉|쿵|벅)|두근',
        en: '\\b(?:heart|heartbeat|pulse)\\b[^.!?\\n]{0,14}\\b(?:skip|rac|pound|hammer|flutter|stutter|thud|sank|jump|quicken|lurch)\\w*',
        ja: '心臓|鼓動|胸が(?:高鳴|ドキ|どき|締|跳)',
        zh: '心跳|心脏|心头一|心口',
    },
];

export const MOVES = GROUPS.map(g => ({
    label: g.label,
    note: g.note,
    re: new RegExp([g.ko, g.en, g.ja].join('|'), 'i'),
    zh: new RegExp(g.zh),
}));

export function showsMove(move, text) {
    return move.re.test(text) || move.zh.test(toSimplified(text));
}
