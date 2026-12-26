// v2.5: what the preset's Korean 🚫 words are called in an English (US / UK), Japanese or Chinese
// (Simplified) reply. The list the preset sends bans the idea, but a checker looking for 묵직한 finds
// nothing in "a heavy silence".
//
// - An entry only works while its Korean word is in the active preset's list, so the preset stays in charge.
// - A word that is everyday vocabulary in the other language is matched only in the worn combination
//   (heavy → "heavy silence", never "a heavy box") or left out: 통제/control, 변수/variable, 고스란히.
// - US and UK spellings are both listed (epicenter/epicentre, meager/meagre, smolder/smoulder, feces/faeces).

import { kanaFold } from './lang.js';

const POSS = '(?:his|her|my|your)';

// Korean root as the parser stores it: [English, Japanese, Simplified Chinese]
const BANNED = {
    묵직: [`weighty|heavy\\s+(?:silence|voice|gaze|air|atmosphere|thud|presence|words|tension|stillness)|(?:silence|air|atmosphere|tension)\\s+(?:is|was|hung|hangs|felt|grew|turned)\\s+heavy`, '重々し|重苦し|ずっしり|ずしり', '沉甸甸|沉重|厚重'],
    둔탁: ['(?:dull|muffled)\\s+(?:thud|thump|sound|ache|crack|clunk|pain)s?', '鈍い(?:音|痛|衝撃)|鈍く', '沉闷|闷响|钝响|钝痛'],
    미세: ['infinitesimal(?:ly)?|microscopic(?:ally)?|min[iu]scule|minutely|imperceptibl[ey]', '微細|微小|微か', '细微|微小|微不可察|几不可[察见闻]'],
    지독: ['excruciating(?:ly)?|agoni[sz]ing(?:ly)?|godawful|wretchedly', '凄まじ|酷烈', '剧烈(?!运动)|酷烈|要命地'],
    극도: ['utmost|extreme\\s+(?:pleasure|pain|focus|tension|care|caution|exhaustion|fatigue)', '極度|極限', '极度|极致'],
    기괴: ['grotesque(?:ly)?|macabre|bizarre(?:ly)?', '奇怪|不気味|グロテスク|怪奇', '诡异|怪诞|怪异|诡谲'],
    맹렬: ['ferocious(?:ly)?|ferocity|fierce(?:ly|ness)?|vehement(?:ly)?', '猛烈|獰猛', '猛烈|凶猛|狂暴'],
    육중: ['ponderous(?:ly)?|hulking|massive\\s+(?:frame|body|bulk)', '重量感|どっしり', '笨重|庞大的身|壮硕'],
    달큰: ['cloying(?:ly)?|sickly[- ]sweet|saccharine|honeyed', '甘ったる', '甜腻|香甜'],
    단내: ['sweet\\s+(?:scent|smell|fragrance|musk|breath)', '甘い(?:香り|匂い|におい|吐息|息)', '甜香|甜味的气息|甜甜的气'],
    팽창: ['engorg(?:e[sd]?|ing)|disten(?:d(?:s|ed|ing)?|t?sion)', '膨張|膨れ上が|怒張', '膨胀|胀大|肿胀'],
    폐부: ['lungs?', '肺腑|肺の奥|肺いっぱい|肺を', '肺(?!炎|癌|结核)'],
    폐포: ['alveol(?:i|us|ar)', '肺胞', '肺泡'],
    두개골: ['skulls?|crani(?:um|al)', '頭蓋', '头骨|颅骨|头盖骨|颅内'],
    관자놀이: [`(?<!\\b(?:to|in|at|from|of|enter|entered)\\s)${POSS}\\s+(?:left\\s+|right\\s+)?temples?|temples\\s+(?:throb|pound|puls|ach)\\w*`, 'こめかみ', '太阳穴'],
    턱뼈: ['jaw(?:bone|line)s?|mandibles?|(?:muscle|tendon)s?\\s+in\\s+(?:his|her)\\s+jaw', '顎の骨|顎骨|顎のライン', '颌骨|下颌'],
    귓바퀴: ['(?:shell|rim|curve)\\s+of\\s+\\w+\\s+ear|outer\\s+ear', '耳介|耳殻|耳の縁', '耳廓|耳郭'],
    고막: ['eardrums?', '鼓膜', '鼓膜|耳膜'],
    살가죽: ['(?<!\\bin the\\s)flesh(?!\\s+and\\s+blood)', '生皮|皮膚の下', '皮肉|皮囊'],
    두피: ['scalps?', '頭皮', '头皮'],
    빳빳: ['starched|ramrod|rigid(?:ly)?', '糊の(?:利|き)い|ぴんと張', '笔挺|硬挺|僵直'],
    포식자: ['predators?|predatory', '捕食', '捕食|掠食|猎食'],
    먹잇감: ['prey(?!ing\\s+mantis)', '獲物|餌食', '猎物'],
    맹수: ['(?:wild|savage|caged)\\s+(?:beast|animal)s?|apex\\s+predators?', '猛獣', '猛兽'],
    짐승: ['beasts?|beastly|bestial|feral(?!\\s+(?:cat|dog|hog|pig)s?\\b)|animalistic', '獣(?![医人耳])|けだもの', '兽(?![医人耳娘族世])'],
    수컷: ['alpha\\s+males?', '雄(?:の本能|として|の匂い|のにおい)', '雄性|公兽'],
    변수: ['(?:unknown|unforeseen|unpredictable|uncontrolled)\\s+variables?|variables?\\s+in\\s+(?:the|this|his|her)\\s+equation', '変数', '变数'],
    궤적: ['trajector(?:y|ies)', '軌跡|軌道', '轨迹'],
    똬리: ['coil(?:s|ed|ing)?', 'とぐろ', '盘踞|盘绕'],
    잔해: ['wreckage|debris|remnants?', '残骸', '残骸'],
    적의: ['hostil(?:e|ely|ity)|animosity|enmity', '敵意', '敌意'],
    임계점: ['(?:tipping|breaking)\\s+point|critical\\s+mass', '臨界点|限界点', '临界点'],
    원초적: ['primal(?:ly)?|primordial|prima?eval', '原初|原始的|根源的', '原始的|最原始|原始本能|原始冲动'],
    진원지: ['epicent(?:er|re)s?', '震源', '震源|震中'],
    균열: [`fissures?|hairline\\s+(?:crack|fracture)s?|cracks?\\s+in\\s+${POSS}\\s+(?:mask|composure|armou?r|voice|fa[cç]ade)|fractur(?:e[sd]?|ing)`, '亀裂|ひび割れ', '裂痕|裂缝|龟裂'],
    파동: ['reverberat(?:e[sd]?|ing|ions?)|undulat(?:e[sd]?|ing|ions?)|(?:ripples?|waves?)\\s+of\\s+(?:heat|pleasure|warmth|shock|panic|nausea|desire)', '波動|波紋', '波动|涟漪|余波'],
    집요: ['relentless(?:ly)?|insistent(?:ly)?|tenacious(?:ly)?', '執拗', '执拗|不依不饶|执着地'],
    간헐적: ['intermittent(?:ly)?|sporadic(?:ally)?', '断続的|間欠的', '断断续续|间歇'],
    고스란히: ['', '余すところなく|そっくりそのまま', '原封不动|完完整整|一丝不落'],
    기형적: ['deformed|deformity|misshapen|malformed', '奇形|いびつ|歪な', '畸形'],
    찢어발긴: ['(?:tear|tears|tore|torn|tearing|rip|rips|ripped|ripping)\\s+(?:\\w+\\s+){0,3}?(?:apart|to\\s+(?:shreds|pieces))|shred(?:s|ded|ding)?(?!\\s+(?:cheese|cabbage|lettuce|carrots?|chicken|beef|pork|meat|paper))', '引き裂|八つ裂き|ズタズタ', '撕碎|撕裂|撕扯'],
    빈약: ['meag(?:er|re)(?:ly)?|scrawny|paltry|flimsy', '貧弱|貧相', '贫瘠|单薄|干瘪'],
    자극제: ['stimulants?|aphrodisiacs?|catalysts?', '刺激剤|媚薬|起爆剤', '催化剂|兴奋剂|催情'],
    통제: ['iron\\s+control|control\\s+(?:slip|snap|fray|crack|splinter)\\w*', '統制|制御(?:でき|不能)', '掌控|控制欲'],
    저열: ['deprav(?:ed|ity)|sordid|vulgar(?:ly|ity)?', '下劣|卑劣|低俗', '下流|卑劣|低劣|低俗'],
    인과율: ['causality|cause\\s+and\\s+effect', '因果', '因果'],
    눈물겨운: ['tear-?jerking|heart-?rending|pitiful(?:ly)?', '涙ぐまし', '催人泪下|感人肺腑|可歌可泣'],
    경박: ['frivol(?:ous|ously|ity)|flippan(?:t|tly|cy)', '軽薄|軽々しい', '轻浮|轻佻|轻薄'],
    무가치: ['worthless(?:ly|ness)?', '無価値|価値のない', '毫无价值|一文不值'],
    참담: ['harrowing|devastat(?:ed|ing|ingly|ion)', '惨憺|悲惨', '惨淡|悲惨|惨痛'],
    처참: ['gruesome(?:ly)?|ghastly|mangled', '無惨|凄惨', '凄惨|惨不忍睹|惨烈'],
    때리듯: ['like\\s+a\\s+(?:slap|(?:physical\\s+)?blow|punch|sledgehammer|freight\\s+train)|as\\s+if\\s+(?:struck|slapped|punched)', '殴(?:る|られた|りつける)よう|叩きつけるよう', '像[^，。！？\\n]{0,5}(?:耳光|一拳|重击)|如遭重击|如遭雷击'],
    뒤틀린: ['twisted\\s+(?:smile|grin|smirk|logic|love|desire|pleasure|expression|sense|affection|mind|humou?r)|(?:face|lips|mouth|expression)\\s+twist(?:s|ed|ing)?|warped|contort(?:s|ed|ing)?', '歪[んみめ]|ねじれ|捻じれ', '扭曲'],
    폭력성: ['violence', '暴力的|暴力性|凶暴', '暴力|暴戾'],
    곡해: ['misconstru(?:e[sd]?|ing)|distort(?:s|ed|ing|ion)?', '曲解', '曲解'],
    완수: ['', '完遂', '大功告成'],
    퇴화: ['degenerat(?:e[sd]?|ing|ion)|devolv(?:e[sd]?|ing)|atroph(?:y|ied|ies)', '退化', '退化'],
    가중: ['aggravat(?:e[sd]?|ing|ion)|compounded', '加重', '加剧|加重'],
    저당잡힌: ['mortgaged|pawned|held\\s+hostage', '抵当|人質に取', '抵押|典当'],
    긁어대: ['claw(?:s|ed|ing)?\\s+at|scrabbl(?:e[sd]?|ing)', '掻きむし|かきむし|引っ掻', '抓挠|挠抓'],
    축적: ['accumulat(?:e[sd]?|ing|ion)|pent[- ]up', '蓄積|積もり積もった|溜め込', '积累|积攒|累积|积压'],
    가증: ['loathsome|abominabl[ey]|detestable|despicable', '憎々し|忌々し|憎たらし', '可憎|可恶至极'],
    억압: ['oppress(?:ed|ive|ively|ion|ing)|(?:re|sup)press(?:ed|ing|ion)|stifl(?:e[sd]?|ing)', '抑圧|抑え込', '压抑|压制|压迫'],
    녹진: ['languid(?:ly)?|molten(?!\\s+(?:chocolate|lava|metal|glass|iron|steel|gold|wax))|syrupy|viscous(?:ly)?', 'とろける|とろりと|ねっとり', '黏腻|粘腻|黏稠|粘稠'],
    뭉근: ['simmer(?:s|ed|ing)?\\s+(?:with\\s+)?(?:anger|rage|fury|tension|heat|resentment|desire|frustration)|smou?lder(?:s|ed|ing|ingly)?', 'じわじわと|とろ火', '慢慢熬|文火'],
    옭아맸: ['ensnar(?:e[sd]?|ing)|entrap(?:s|ped|ping)?|shackl(?:e[sd]?|ing)|entangl(?:e[sd]?|ing)', '絡め取|がんじがらめ|縛り付け', '束缚|禁锢|桎梏|缠住'],
    퇴로: [`(?:no|only)\\s+way\\s+out|escape\\s+routes?|cut(?:ting)?\\s+off\\s+${POSS}\\s+(?:retreat|escape)`, '退路|逃げ道', '退路'],
    갈증: ['thirst|parched', '(?<!喉の)渇き|渇望', '饥渴|渴望|干渴'],
    전가: ['shift(?:s|ed|ing)?\\s+the\\s+blame', '転嫁|なすりつけ', '推卸|转嫁'],
    칙령: ['edicts?|decree[sd]?', '勅令', '敕令|诏令'],
    혈류: ['bloodstreams?|blood\\s+(?:flow|rush(?:es|ed|ing))', '血流', '血流'],
    맹랑: ['impuden(?:t|tly|ce)|impertinen(?:t|tly|ce)|insolen(?:t|tly|ce)', '小生意気', '放肆|不知天高地厚'],
    희열: ['ecsta(?:sy|tic|tically)|raptur(?:e|ous)|euphori(?:a|c)|exhilarat(?:ed|ing|ion)', '歓喜|悦び|恍惚|愉悦', '狂喜|愉悦|快感|欣喜若狂'],
    반항: ['defian(?:ce|t|tly)|rebel(?:s|led|ling|lion|lious|liously)?', '反抗', '反抗|叛逆'],
    직물: ['fabrics?|textiles?', '布地|(?<!パン|ピザ|ケーキ|クッキー|うどん)生地|織物', '布料|织物|面料'],
    구축: ['', '構築', '构筑|构建'],
    결여: ['(?:devoid|bereft)\\s+of|utterly\\s+lacking', '欠如|欠落', '匮乏|缺失'],
    검열: ['censor(?:s|ed|ing|ship)?|scrutin(?:y|i[sz](?:e[sd]?|ing))', '検閲', '审查|审视'],
    음성이: ['', '音声が', '声线'],
    바리톤: ['baritones?', 'バリトン', '男中音'],
    음경: ['penis(?:es)?', '陰茎|ペニス', '阴茎'],
    음낭: ['scrotums?', '陰嚢', '阴囊'],
    젖탱: ['titt(?:y|ies)|tits', '', '奶子'],
    암캐: ['', '雌犬|メス犬', '母狗'],
    코딱지: ['boogers?|bogeys?|bogies', '鼻くそ|鼻クソ|鼻糞', '鼻屎'],
    배변: ['def(?:a?e)cat(?:e[sd]?|ing|ion)|bowel\\s+movements?', '排便', '排便'],
    똥: ['turds?|poo|poop(?:s|ed|ing)?', 'うんこ|ウンコ', '拉屎|粪便'],
    대변: ['f(?:a?e)ces|f(?:a?e)cal|excrement', '大便|糞便', '大便'],
};

// RESTRAINED: allowed once per reply, not in consecutive replies
const RESTRAINED = {
    생태계: ['ecosystems?', '生態系', '生态系统|生态圈'],
    도축업자: ['butchers?|slaughterers?', '屠殺業者|屠畜', '屠夫'],
    퇴색: ['faded|discolou?red', '色褪せ|色あせ', '褪色'],
    선고: ['death\\s+sentence|pass(?:es|ed|ing)?\\s+sentence', '宣告', '宣告|宣判'],
    끔찍하리만치: ['(?:horrifying|terrifying|dreadful)ly', '恐ろしいほど', '可怕得|可怕地'],
    표류: ['adrift', '漂流', '漂泊|漂流'],
    치환: ['', '置換', '置换'],
    거세: ['castrat(?:e[sd]?|ing|ion)|emasculat(?:e[sd]?|ing|ion)', '去勢', '阉割'],
    기하학적: ['geometric(?:al|ally)?', '幾何学', '几何'],
    천박: ['crass(?:ly|ness)?|tawdry', '浅まし|下品', '浅薄|俗不可耐'],
    아둔: ['dim-?witted|obtuse', '愚鈍', '愚钝|迟钝'],
    미약: ['feeble|feebly', '微弱', '微弱'],
    기묘: ['uncann(?:y|ily)|peculiar(?:ly)?', '奇妙', '奇妙|奇异'],
    얄팍: ['paper-?thin|threadbare', '薄っぺら', '肤浅'],
    역력: ['palpabl[ey]', 'ありあり', '溢于言表|显而易见'],
    보폭: ['strides?', '歩幅', '步幅'],
    나뒹굴: ['sprawl(?:s|ed|ing)?', '転がり回|散らばっ', '散落'],
    개입: ['interven(?:e[sd]?|ing|tions?)', '介入', '介入|插手'],
    알량: ['measly', 'ちっぽけ', '微不足道'],
    역설적: ['paradox(?:es|ical|ically)?|ironically', '逆説|皮肉にも|皮肉なことに', '矛盾的是|讽刺的是'],
    고조: ['crescendos?|escalat(?:e[sd]?|ing|ion)', '高まり|高揚', '高涨|攀升'],
    맹점: ['blind\\s+spots?', '盲点', '盲点'],
};

const COL = { en: 0, ja: 1, zh: 2 };
const LANG_NAME = { en: '영어', ja: '일본어', zh: '중국어' };

/**
 * Patterns for the Korean words `present` holds, in one reply language ([] for Korean).
 * Japanese is matched on hiragana-folded text, Chinese on simplified text.
 */
export function translatedBans(lang, present) {
    const col = COL[lang];
    if (col === undefined) return [];
    const out = [];
    for (const [table, type] of [[BANNED, 'root'], [RESTRAINED, 'restrained']]) {
        for (const [ko, forms] of Object.entries(table)) {
            const src = forms[col];
            if (!src || !present.has(ko)) continue;
            const re = lang === 'en' ? new RegExp(`(?<![A-Za-z'’-])(?:${src})(?![A-Za-z])`, 'gi') : new RegExp(lang === 'ja' ? kanaFold(src) : src, 'g');
            out.push({ type, word: `${ko} (${LANG_NAME[lang]})`, note: `「${ko}」의 ${LANG_NAME[lang]} 표현`, re });
        }
    }
    return out;
}

/** Someone claimed as property, the 🚫 D line, in Japanese and Chinese (shown only, like 내 거). */
export const OWN_RE = {
    ja: /(?:お前|おまえ|君|きみ|あなた|貴女|彼女|彼|あいつ|こいつ)[はがも、]?[^。！？\n「」]{0,8}(?:俺|僕|私|わたし|おれ|ぼく)の(?:もの|モノ|物|所有物)/g,
    zh: /(?:你|妳|她|他)(?:只能|永远|注定|就|也|都|早就)*(?:是|属于)我(?:的)?(?=[。！，!?？,…"”」\n]|$)|我的所有物/g,
};
