// Reads and switches the Lemona preset's toggles (Prompt Manager entries of the active CC preset).

import { chatIdentity, ctx, getSettings, LOG, readCharData, saveSettings, state, toast, writeCharData } from './core.js';

const GLOBAL_ORDER_ID = 100001; // PromptManager dummyId for the global prompt order

// Entries never shown as optional toggles (always-on core of the preset)
const CORE_IDS = new Set(['main', 'lm_lastmsg', 'lm_narrative', 'lm_realism', 'lm_bans', 'lm_think', 'lm_reset', 'lm_lang', 'lm_fandom', 'nsfw', 'jailbreak', 'enhanceDefinitions']);
const MUST_ON = ['lm_reset', 'lm_lang', 'lm_fandom'];

// Analysis recommendation keys → words that appear in the Lemona entry names
export const RECOMMEND_MAP = Object.freeze({
    bot_type: {
        original: '오리지널',
        motif: '모티브',
        korean: '한국 장르',
        japanese: '일본',
        chinese: '중국', // v8.6+ 「중국 무협·선협·삼국지」
        western: '서양',
    },
    mood: {
        slow: '썸',
        comedy: '코미디',
        tense: '긴장',
        work: '사건',
    },
    flags: {
        harsh: '혐성',
        gentle: '젠틀',
        romcom: '로코',
        angst: '앵스트',
        multi_cast: '다인봇',
        foreign_speaker: '한국어 못하는',
    },
});

export const FLAG_LABELS = Object.freeze({
    harsh: '혐성 캐릭터',
    gentle: '젠틀 캐릭터',
    romcom: '로코 캐해',
    angst: '앵스트',
    multi_cast: '다인봇 시장통 방지',
    foreign_speaker: '한국어 못하는 외국인',
});

function settingsObj() {
    return ctx().chatCompletionSettings ?? null;
}

function orderList() {
    const oai = settingsObj();
    if (!oai?.prompt_order) return null;
    const entry = oai.prompt_order.find(o => Number(o.character_id) === GLOBAL_ORDER_ID) ?? oai.prompt_order[0];
    return entry?.order ?? null;
}

function promptById(id) {
    return settingsObj()?.prompts?.find(p => p.identifier === id) ?? null;
}

/** Content of an entry in the active preset, found by identifier or by a word in its name. */
export function presetPromptContent(id, nameWord) {
    const prompts = settingsObj()?.prompts ?? [];
    const p = prompts.find(x => x.identifier === id) ?? (nameWord ? prompts.find(x => String(x.name ?? '').includes(nameWord)) : null);
    return p?.content ?? '';
}

/**
 * Narration language the preset is set to, from the enabled 「🌐 언어 택1」 entry
 * (e.g. "한국어", "English (US)"), or '' when it cannot be read.
 */
export function presetLanguage() {
    if (!detectLemona()) return '';
    const group = readToggles().groups.find(g => g.label === '언어');
    const on = group?.options.filter(o => o.enabled) ?? [];
    return on.length === 1 ? on[0].label : '';
}

/** Non-zero frequency / presence penalties, as "빈도 페널티 0.3" labels. */
function penaltiesSet() {
    const oai = settingsObj() ?? {};
    // In memory ST keeps these as freq_pen_openai / pres_pen_openai; preset files use the long names
    const freq = Number(oai.freq_pen_openai ?? oai.frequency_penalty ?? 0);
    const pres = Number(oai.pres_pen_openai ?? oai.presence_penalty ?? 0);
    return [freq ? `빈도 페널티 ${freq}` : '', pres ? `존재 페널티 ${pres}` : ''].filter(Boolean);
}

/** v2.2.2: Gemini Helium also answers HTTP 400 to any penalty (Google Cloud developer guide). */
export function heliumSettingNotices() {
    const bad = penaltiesSet();
    return bad.length ? [{ level: 'warn', text: `Helium은 페널티가 0이 아니면 400 오류가 나요 (지금 ${bad.join(', ')}). AI 응답 설정에서 빈도·존재 페널티를 둘 다 0으로 바꿔 주세요.` }] : [];
}

/**
 * Sampler settings Gemini 4 Carbon needs: frequency and presence penalty at 0 (anything else
 * is rejected with HTTP 400) and reasoning effort low.
 */
export function carbonSettingNotices() {
    const oai = settingsObj() ?? {};
    const out = [];
    const bad = penaltiesSet();
    if (bad.length) {
        out.push({ level: 'warn', text: `Carbon은 페널티가 0이 아니면 400 오류가 나요 (지금 ${bad.join(', ')}). AI 응답 설정에서 빈도·존재 페널티를 둘 다 0으로 바꿔 주세요.` });
    }
    const effort = String(oai.reasoning_effort ?? '');
    if (effort && effort !== 'low' && effort !== 'min') {
        out.push({ level: 'info', text: `Carbon은 추론 강도(Reasoning Effort)를 low로 두는 걸 권해요 (지금 설정: ${effort}).` });
    }
    return out;
}

/** Model id of the main chat API, or '' when it cannot be read. */
export function currentModelName() {
    try {
        const c = ctx();
        return String(c.getChatCompletionModel?.() ?? c.chatCompletionSettings?.model ?? '');
    } catch {
        return '';
    }
}

/**
 * Whether the extension should do anything right now: the master switch is on and, when
 * "레모나 프리셋에서만" is set, the active preset is Lemona.
 */
export function isActive() {
    return inactiveReason() === null;
}

/** null when active, otherwise 'off' (switched off) or 'not-lemona' (sleeping on another preset). */
export function inactiveReason() {
    const s = getSettings();
    if (!s.enabled) return 'off';
    if (s.lemona_only && !detectLemona()) return 'not-lemona';
    return null;
}

export function detectLemona() {
    const order = orderList();
    const ids = new Set(order?.map(e => e.identifier) ?? []);
    state.lemona = ids.has('lm_realism') && ids.has('lm_think') && ids.has('lm_reset');
    return state.lemona;
}

/** A 📺 2차봇 (fan-work) entry is the one picked in the bot-type group. */
export function fandomOn() {
    const g = readToggles().groups.find(x => x.label === '봇 유형');
    return !!g?.options.some(o => o.enabled && /2차봇/.test(promptById(o.id)?.name ?? ''));
}

/** 🔧 캐해 리셋 (v8.0.5): a tool entry that pulls a drifted character back to the card. */
export function characterResetOn() {
    const p = settingsObj()?.prompts?.find(x => /캐해\s*리셋/.test(x?.name ?? ''));
    return !!p && isEnabled(p.identifier);
}

/** 🧹 반복 끊기 (the preset's own breaker) is on: the extension's chat-made note would only repeat it. */
export function presetBreakerOn() {
    const p = settingsObj()?.prompts?.find(x => /반복\s*끊기/.test(x?.name ?? ''));
    return !!p && isEnabled(p.identifier);
}

/** Content of every enabled entry whose name matches `re` (e.g. the 🇺🇸/🇯🇵/🇨🇳 cliché toggles). */
export function enabledContentByName(re) {
    const prompts = settingsObj()?.prompts ?? [];
    return prompts.filter(p => re.test(String(p?.name ?? '')) && isEnabled(p.identifier)).map(p => String(p.content ?? ''));
}

/** Content of the picked 「🌐 언어 택1」 entry, or '' (used to see which language rules the preset sets). */
export function languagePromptContent() {
    if (!detectLemona()) return '';
    const group = readToggles().groups.find(g => g.label === '언어');
    const on = group?.options.filter(o => o.enabled) ?? [];
    return on.length === 1 ? String(promptById(on[0].id)?.content ?? '') : '';
}

function isEnabled(id) {
    return !!orderList()?.find(e => e.identifier === id)?.enabled;
}

function groupKey(name) {
    const m = String(name).match(/^\s*(\S+)\s+(.+?)\s*택1\s*[:：]\s*(.+)$/u);
    if (!m) return null;
    let label = m[2].trim();
    if (/^\d차봇$/.test(label)) label = '봇 유형'; // 1차봇 / 2차봇 share the {{fandom}} slot
    return { label, icon: m[1], option: m[3].trim() };
}

/**
 * @returns {{ groups: {label:string, icon:string, options:{id:string, label:string, enabled:boolean}[]}[],
 *             optional: {id:string, name:string, enabled:boolean}[] }}
 */
export function readToggles() {
    const order = orderList() ?? [];
    const groups = new Map();
    const optional = [];
    for (const e of order) {
        const p = promptById(e.identifier);
        if (!p || p.marker) continue;
        const g = groupKey(p.name ?? '');
        if (g) {
            if (!groups.has(g.label)) groups.set(g.label, { label: g.label, icon: g.icon, options: [] });
            groups.get(g.label).options.push({ id: e.identifier, label: g.option, enabled: !!e.enabled });
            continue;
        }
        if (CORE_IDS.has(e.identifier)) continue;
        if (/끄지마요|검열방지/.test(p.name ?? '')) continue;
        optional.push({ id: e.identifier, name: p.name ?? e.identifier, enabled: !!e.enabled });
    }
    return { groups: [...groups.values()], optional };
}

async function rerenderPromptManager() {
    try {
        const mod = await import('/scripts/openai.js');
        mod.promptManager?.render?.(false);
    } catch (e) {
        console.debug(LOG, 'prompt manager re-render skipped', e);
    }
}

/** @param {Record<string, boolean>} changes identifier → enabled */
export async function setToggles(changes) {
    const order = orderList();
    if (!order) throw new Error('채팅 완성(Chat Completion) 프리셋을 찾지 못했어요.');
    let changed = 0;
    for (const [id, on] of Object.entries(changes)) {
        const e = order.find(x => x.identifier === id);
        if (e && !!e.enabled !== !!on) {
            e.enabled = !!on;
            changed++;
        }
    }
    if (changed) {
        saveSettings();
        await rerenderPromptManager();
        document.dispatchEvent(new CustomEvent('lemona:toggles'));
    }
    return changed;
}

/** Select one option in a 택1 group (null = all off). */
export async function selectInGroup(groupLabel, id) {
    const group = readToggles().groups.find(g => g.label === groupLabel);
    if (!group) return 0;
    const changes = {};
    for (const o of group.options) changes[o.id] = o.id === id;
    return setToggles(changes);
}

// ---------------------------------------------------------------- health check

/** @returns {{level:'warn'|'info', text:string}[]} */
export function healthCheck() {
    const out = [];
    if (!detectLemona()) {
        out.push({ level: 'info', text: '지금 프리셋이 레모나가 아니에요. 레모나 연동 기능(추론 체크 줄, 토글 도우미)은 쉬고, 나머지는 일반 모드로 작동해요.' });
        out.push(...neighbourNotices());
        return out;
    }
    const order = orderList();
    for (const id of MUST_ON) {
        if (!isEnabled(id)) out.push({ level: 'warn', text: `「${promptById(id)?.name ?? id}」이(가) 꺼져 있어요. 켜 두어야 레모나가 제대로 동작해요.` });
    }
    const first = order.find(e => !promptById(e.identifier)?.marker);
    if (first && first.identifier !== 'lm_reset') out.push({ level: 'warn', text: '「📌 변수 초기화」가 맨 위에 있지 않아요. 맨 위로 옮겨 주세요.' });

    const { groups, optional } = readToggles();
    for (const g of groups) {
        const on = g.options.filter(o => o.enabled);
        if (on.length > 1) out.push({ level: 'warn', text: `「${g.label} 택1」에 ${on.length}개가 켜져 있어요: ${on.map(o => o.label).join(', ')}. 하나만 남겨 주세요.` });
        if (on.length === 0 && /언어|시점|문체|사칭|전개/.test(g.label)) out.push({ level: 'warn', text: `「${g.label} 택1」이 하나도 켜져 있지 않아요.` });
    }
    const byWord = w => optional.find(o => o.name.includes(w));
    const messenger = byWord('메신저');
    // v8.7+ makes 상태창 a 「🗓️ 상태창 택1」 group (맨 위 / 맨 아래); older presets had a single toggle
    const statusGroup = groups.find(g => g.label === '상태창');
    const status = statusGroup ? { enabled: statusGroup.options.some(o => o.enabled) } : byWord('상태창');
    if (characterResetOn()) out.push({ level: 'info', text: '🔧 캐해 리셋이 켜져 있어요. 캐릭터가 돌아오면 다시 꺼 주세요. 켜 둔 동안 캐해 메모는 "채팅이 우선" 대신 카드 쪽으로 맞춰 넣어요.' });
    // Status windows that say what to do in messenger mode (v8.3, v9.4+) are made to be used together
    const statusKnowsMessenger = (statusGroup?.options ?? []).some(o => o.enabled && /messenger mode/i.test(promptById(o.id)?.content ?? ''));
    if (messenger?.enabled && status?.enabled && !statusKnowsMessenger) out.push({ level: 'warn', text: '메신저 모드와 상태창이 같이 켜져 있어요. 메신저 모드에서는 상태창을 꺼 주세요.' });

    // 🔷 Argon / 🔶 Carbon / 🟣 Neon / ⚪ Hydrogen compatibility: one per Gemini 4 variant, only one at a time
    const mt = modelToggles();
    const { carbon } = mt;
    const onModels = MODEL_FAMILIES.filter(f => mt[f]?.enabled);
    if (onModels.length > 1) {
        out.push({ level: 'warn', text: `모델 호환 토글이 ${onModels.length}개 같이 켜져 있어요: ${onModels.map(f => MODEL_LABEL[f]).join(', ')}. 지금 쓰는 모델 것 하나만 켜 주세요.` });
    }
    const model = currentModelName();
    // With model auto-switching on, these resolve themselves on the next change or send
    if (model && !getSettings().model_auto_toggle) {
        const family = modelFamily(model);
        if (onModels.length === 1 && family && onModels[0] !== family) {
            out.push({ level: 'info', text: `${MODEL_LABEL[onModels[0]]} 호환이 켜져 있는데 지금 모델은 ${model}이에요. ${modelTitle(onModels[0])}이 아니면 꺼도 돼요.` });
        }
        if (MODEL_FAMILIES.includes(family) && mt[family] && !mt[family].enabled) {
            out.push({ level: 'info', text: `${modelTitle(family)}을 쓰고 있어요. ${MODEL_LABEL[family]} 호환을 켜면 좋아요.` });
        }
    }
    // Carbon rejects non-zero penalties with HTTP 400, and works best with low reasoning
    if (carbon?.enabled || /\bcarbon\b/i.test(model)) {
        const notes = carbonSettingNotices();
        // With reasoning following the model, the effort notice resolves itself on the next send
        out.push(...(getSettings().model_auto_toggle && getSettings().model_auto_reasoning ? notes.filter(n => n.level === 'warn') : notes));
    }
    if (mt.helium?.enabled || /helium/i.test(model)) out.push(...heliumSettingNotices());
    // v2.2: the picked thinking level cannot reach a Gemini 4 model on Google AI Studio / Vertex AI
    if (getSettings().model_auto_reasoning && model && reasoningReach(model) === 'none') {
        const family = modelFamily(model);
        out.push({ level: 'info', text: `지금 연결에서는 실리태번이 ${modelTitle(family)}에 추론 단계를 보내지 않아서 모델 기본값(${REASONING_MODEL_DEFAULT[family]})으로 돌아요. 고른 단계를 쓰려면 실리태번을 1.20.0 이상으로 업데이트하거나, OpenRouter나 사용자 지정(OpenAI 호환) 연결로 바꿔 주세요.` });
    }
    if (state.mvu && /Output only the story/.test(presetPromptContent('lm_think'))) {
        out.push({ level: 'info', text: 'MVU 감지: 추론의 "Output only the story" 줄은 확장이 보낼 때마다 "본문 뒤 변수 블록"으로 바꿔서 보내요.' });
    }
    out.push(...longChatNotices());
    out.push(...neighbourNotices());
    return out;
}

/**
 * v2.2.1: after a send, says so when a long chat's prompt carried almost none of the latest replies as
 * written (memory summaries or a small context took their place). Reads the last measurement only.
 */
export function longChatNotices() {
    const st = state.promptStats;
    if (!st || st.id !== chatIdentity() || st.checked < 5) return [];
    if (st.replies < Math.max(1, Number(getSettings().insight_long_chat) || 40) || st.shown >= 3) return [];
    return [{
        level: 'warn',
        text: `지난번에 보낸 프롬에 최근 AI 답 ${st.checked}개 중 ${st.shown}개만 원문으로 들어갔어요 (채팅 원문은 프롬의 약 ${st.share}%). 긴 채팅에서 답이 밋밋해지는 흔한 원인이에요. 기억 확장에서 최근 원문을 6~10개 남기거나, 컨텍스트 크기가 너무 작지 않은지 확인해 주세요.`,
    }];
}

/** Notes about other installed extensions whose features overlap with ours. */
export function neighbourNotices() {
    const out = [];
    // 코끼리를 생각하지마 registers this interceptor globally
    if (typeof globalThis.longMemoryInterceptor === 'function') {
        out.push({
            level: 'info',
            text: '「코끼리를 생각하지마」가 있어요. 그쪽 "금지어·반복 표현"과 이 확장의 "반복 끊기"는 같은 일을 따로 해요. 둘 다 쓰면 지시가 겹치니 한쪽만 쓰는 걸 권해요 (코끼리는 기억에서 단어를 빼고, 이 확장은 다음 답변에서 피하게 해요).',
        });
    }
    // ST-Background-Reply keeps replies running after you leave the chat
    if (document.getElementById('bgr-dock')) {
        out.push({
            level: 'info',
            text: '「백그라운드 답장」이 있어요. 백그라운드로 받은 답변에도 캐해가 그대로 들어가고 금지어 검사도 돌아요. "새 답변 자동 고치기"는 생성이 끝난 답변에만, 그 채팅을 보고 있을 때만 적용돼요. 답변 생성 중에 채팅을 옮기면 그때 돌던 분석·고치기 요청은 같이 멈추니 다시 눌러 주세요.',
        });
    }
    // A translator or similar owns what the reader sees on some recent message
    const chat = ctx().chat ?? [];
    const owned = chat.slice(-20).some(m => m && !m.is_user && typeof m.extra?.display_text === 'string' && m.extra.display_text && m.extra.display_text !== m.mes);
    if (owned) {
        out.push({
            level: 'info',
            text: '다른 확장이 메시지 화면 표시를 바꾸고 있어요(번역 등). 그런 메시지에는 형광펜을 넣지 않고 배지만 띄워요. 금지어 고치기는 원문에 저장되니, 화면에 보이려면 그 확장을 다시 실행해 주세요.',
        });
    }
    return out;
}

// ---------------------------------------------------------------- model compatibility toggles

/** Gemini variants that have their own compatibility entry in Lemona (🟣 / ⚪ since v9.1, 🎈 Helium since v9.3.7). */
export const MODEL_FAMILIES = Object.freeze(['argon', 'carbon', 'neon', 'hydrogen', 'helium']);
export const MODEL_LABEL = Object.freeze({ argon: '🔷 Argon', carbon: '🔶 Carbon', neon: '🟣 Neon', hydrogen: '⚪ Hydrogen', helium: '🎈 Helium' });
export const MODEL_NAME = Object.freeze({ argon: 'Argon', carbon: 'Carbon', neon: 'Neon', hydrogen: 'Hydrogen', helium: 'Helium' });
/** Full model name for messages: Helium (v9.3.7) is "Gemini Helium", the others "Gemini 4 …". */
export function modelTitle(family) {
    if (!MODEL_NAME[family]) return '';
    return family === 'helium' ? 'Gemini Helium' : `Gemini 4 ${MODEL_NAME[family]}`;
}
const MODEL_ENTRY = {
    argon: o => o.id === 'lm_argon' || /Argon/i.test(o.name),
    carbon: o => /Carbon/i.test(o.name),
    neon: o => o.id === 'lm_neon' || /\bNeon\b/i.test(o.name),
    hydrogen: o => o.id === 'lm_hydrogen' || /Hydrogen/i.test(o.name),
    helium: o => o.id === 'lm_helium' || /Helium/i.test(o.name),
};

/**
 * 🔷 Argon / 🔶 Carbon / 🟣 Neon / ⚪ Hydrogen entries of the active preset. Any may be missing:
 * v7.2.1 has no 🔶, and only v9.1+ has 🟣 / ⚪.
 */
export function modelToggles() {
    const { optional } = readToggles();
    return Object.fromEntries(MODEL_FAMILIES.map(f => [f, optional.find(MODEL_ENTRY[f]) ?? null]));
}

/** Identifiers that follow the model and so never belong in a per-character set. */
export function modelToggleIds() {
    const mt = modelToggles();
    return new Set(MODEL_FAMILIES.map(f => mt[f]?.id).filter(Boolean));
}

// Hydrogen is the Flash successor, so its own name is checked before "flash" sends it to "other"
const OTHER_MODEL_RE = /claude|gpt|chatgpt|\bo[134]\b|o[134]-|glm|deepseek|grok|mistral|llama|qwen|kimi|moonshot|command-r|nova|gemma|gemini-(?:1|2|3)[.\-]|gemini.*flash|flash|haiku|sonnet|opus|fable/i;

/** 'argon' | 'carbon' | 'neon' | 'hydrogen' | 'helium' | 'other' for a model id, '' when it is missing or cannot be placed. */
export function modelFamily(model) {
    const m = String(model ?? '');
    if (!m) return '';
    if (/carbon/i.test(m)) return 'carbon';
    if (/argon/i.test(m)) return 'argon';
    if (/hydrogen/i.test(m)) return 'hydrogen';
    if (/helium/i.test(m)) return 'helium'; // gemini-helium (v9.3.7 🎈)
    if (/(?:^|[^a-z])neon(?:[^a-z]|$)/i.test(m)) return 'neon';
    // "Other" only for names that are clearly another model. Since v7.4.1 the preset ships with 🔶 on,
    // so an alias or proxy name we cannot place must not switch it off.
    return OTHER_MODEL_RE.test(m) ? 'other' : '';
}

/** Changes that make the model toggles match `model`. Empty when nothing should move. */
export function modelToggleChanges(model = currentModelName(), settings = getSettings()) {
    const family = modelFamily(model);
    const mt = modelToggles();
    const present = MODEL_FAMILIES.filter(f => mt[f]);
    if (!family || !present.length) return {};
    const changes = {};
    if (MODEL_FAMILIES.includes(family)) {
        // A preset without this model's entry (no 🔶 before v7.4.1, no 🟣 / ⚪ before v9.1) has nothing
        // for it; leave the others alone rather than guess
        if (!mt[family]) return {};
        for (const f of present) changes[mt[f].id] = f === family;
    } else if (settings.model_other_off) {
        for (const f of present) changes[mt[f].id] = false;
    }
    return changes;
}

// ---------------------------------------------------------------- per-character toggle sets
// A character's set is the toggles to use with that character. Everything else uses the user's own
// toggles (the "baseline"), which are remembered whenever no set is in force and put back when a
// character without a set is opened. 🔷 / 🔶 / 🟣 / ⚪ are never part of either: they follow the model.

const PRESET_KEY = '__preset';

export function currentPresetName() {
    return String(settingsObj()?.preset_settings_openai ?? '');
}

/** Snapshot of all optional toggles (택1 groups + 선택 entries), without the model toggles unless asked. */
export function snapshotToggles({ withModel = false } = {}) {
    const { groups, optional } = readToggles();
    const skip = withModel ? new Set() : modelToggleIds();
    const snap = {};
    for (const g of groups) for (const o of g.options) snap[o.id] = o.enabled;
    // Short-lived tools (🧹 반복 끊기, 🔧 캐해 리셋) are switched on for a few replies and off again;
    // a set or baseline that remembered them would keep turning them back on or off behind the user
    for (const o of optional) if (!skip.has(o.id) && !TEMP_TOOL_RE.test(o.name)) snap[o.id] = o.enabled;
    return snap;
}

const TEMP_TOOL_RE = /반복\s*끊기|캐해\s*리셋/;

/** The open character's saved set: { preset, ids } (preset is '' for sets saved before v1.8.0). */
export function savedSet() {
    const raw = readCharData().toggles;
    if (!raw || typeof raw !== 'object') return null;
    const { [PRESET_KEY]: preset = '', ...ids } = raw;
    return Object.keys(ids).length ? { preset: String(preset), ids } : null;
}

/** Only ids the active preset has, minus the model toggles (sets saved before v1.4.0 may still carry them). */
function applicable(ids) {
    const known = new Set(Object.keys(snapshotToggles()));
    return Object.fromEntries(Object.entries(ids ?? {}).filter(([id]) => known.has(id)));
}

/** The open character's set when it was saved with another preset (an older Lemona, say), otherwise null. */
export function staleSet() {
    if (!detectLemona()) return null;
    const set = savedSet();
    return set?.preset && set.preset !== currentPresetName() ? set : null;
}

/**
 * v2.4: what moving an older set to this preset would switch. Lemona keeps an entry's id across versions,
 * so ids carry over; entries the set does not know stay as they are now.
 * @returns {{ from: string, changes: Record<string, boolean>, gone: number, fresh: number } | null}
 */
export function migrationPlan() {
    const set = staleSet();
    if (!set) return null;
    const { groups, optional } = readToggles();
    const known = snapshotToggles();
    const goneIds = Object.keys(set.ids).filter(id => !promptById(id));
    const goneOn = goneIds.some(id => set.ids[id]);
    const changes = {};
    for (const g of groups) {
        const mine = g.options.filter(o => o.id in set.ids);
        if (!mine.length) continue; // a group that did not exist then
        const pick = mine.find(o => set.ids[o.id]);
        // Nothing on: the group was off, or the option that was on is gone. Only the first is certain.
        if (!pick && goneOn) continue;
        for (const o of g.options) changes[o.id] = o === pick;
    }
    for (const o of optional) if (o.id in known && o.id in set.ids) changes[o.id] = !!set.ids[o.id];
    return { from: set.preset, changes, gone: goneIds.length, fresh: Object.keys(known).filter(id => !(id in set.ids)).length };
}

/** Applies the plan and saves the result as this character's set for the active preset. */
export async function migrateSet() {
    const plan = migrationPlan();
    if (!plan) return false;
    rememberBaseline(); // the toggles on screen are still the user's own
    const before = snapshotToggles();
    await setToggles(plan.changes);
    try {
        return await saveTogglesForCharacter();
    } catch (e) {
        await setToggles(before);
        throw e;
    }
}

export async function saveTogglesForCharacter() {
    const s = getSettings();
    // What is on screen right now becomes this character's set; the user's own toggles stay as they were
    if (!s.toggle_set_active && !s.toggle_baseline) rememberBaseline();
    await writeCharData({ toggles: { ...snapshotToggles(), [PRESET_KEY]: currentPresetName() } });
    s.toggle_set_active = true;
    saveSettings();
    return true;
}

export async function clearTogglesForCharacter() {
    await writeCharData({ toggles: null });
    return restoreBaseline({ silent: true });
}

/** Records the user's own toggles. Only while no character set is in force. */
export function rememberBaseline() {
    const s = getSettings();
    if (s.toggle_set_active || !detectLemona()) return false;
    const snap = snapshotToggles();
    const preset = currentPresetName();
    const prev = s.toggle_baseline;
    if (prev && prev.preset === preset && JSON.stringify(prev.snap) === JSON.stringify(snap)) return false;
    s.toggle_baseline = { preset, snap };
    saveSettings();
    return true;
}

/** Puts the user's own toggles back after a character set. */
export async function restoreBaseline({ silent = false } = {}) {
    const s = getSettings();
    if (!s.toggle_set_active) return 0;
    s.toggle_set_active = false;
    saveSettings();
    const b = s.toggle_baseline;
    if (!b || b.preset !== currentPresetName()) return 0;
    const n = await setToggles(applicable(b.snap));
    if (n && !silent) toast('info', `이 캐릭터는 저장된 세트가 없어서 원래 토글로 되돌렸어요 (${n}개).`);
    return n;
}

/**
 * Toggles for the chat that just opened: the character's set if it has one for this preset,
 * otherwise the user's own toggles.
 */
export async function applyTogglesForChat({ silent = false } = {}) {
    if (!detectLemona()) return 0;
    const s = getSettings();
    rememberBaseline(); // no-op while a set is in force
    const set = savedSet();
    const preset = currentPresetName();
    if (set && (!set.preset || set.preset === preset)) {
        const n = await setToggles(applicable(set.ids));
        if (!s.toggle_set_active) {
            s.toggle_set_active = true;
            saveSettings();
        }
        if (n && !silent) toast('info', `이 캐릭터용 레모나 토글로 바꿨어요 (${n}개 변경).`);
        return n;
    }
    if (set && !silent) {
        toast('info', `이 캐릭터의 토글 세트는 다른 프리셋(${set.preset})에서 저장한 거라 아직 적용하지 않았어요. 여기를 누르면 바뀔 토글을 보고 지금 버전으로 옮길 수 있어요.`, '레모나', { timeOut: 10000, onclick: () => document.dispatchEvent(new CustomEvent('lemona:migrate')) });
    }
    return restoreBaseline({ silent });
}

/** @deprecated kept for the slash command and older callers */
export async function applyCharacterToggles(opts = {}) {
    return applyTogglesForChat(opts);
}

/** A different preset was loaded: its own file state is the new baseline, and no set is in force. */
export function resetForNewPreset() {
    const s = getSettings();
    s.toggle_set_active = false;
    s.toggle_baseline = null;
    saveSettings();
}

// ---------------------------------------------------------------- reasoning effort (thinking level)
//
// Gemini 4 thinking levels (Google's model docs, Dec 2026): Argon and Carbon take low / medium / high
// (default medium); Neon and Hydrogen take low / medium / high / xhigh (default high). None of them
// takes "minimal", and the old thinking budget is refused with a level set.
// Gemini Helium (Google Cloud developer guide, Dec 2026) takes minimal / low / medium / high / xhigh (default high).
// The user picks one level per model (v2.2). 'auto' sends nothing, so the model uses its own default;
// 'keep' leaves SillyTavern's dropdown as the user set it.

export const REASONING_LEVELS = Object.freeze({
    argon: ['low', 'medium', 'high'],
    carbon: ['low', 'medium', 'high'],
    neon: ['low', 'medium', 'high', 'xhigh'],
    hydrogen: ['low', 'medium', 'high', 'xhigh'],
    helium: ['minimal', 'low', 'medium', 'high', 'xhigh'],
});
/** The model's own default when nothing is sent. */
export const REASONING_MODEL_DEFAULT = Object.freeze({ argon: 'medium', carbon: 'medium', neon: 'high', hydrogen: 'high', helium: 'high' });
// What Lemona recommends (v2.1 behaviour). Neon: shallow on low (Medium~High recommended; xhigh is slow for little gain).
export const REASONING_RECOMMENDED = Object.freeze({ argon: 'medium', carbon: 'low', neon: 'high', hydrogen: 'high', helium: 'high' });
// SillyTavern's dropdown has no xhigh / minimal: its "Maximum" / "Minimum" are the top / bottom levels
const ST_EFFORT = { minimal: 'min', low: 'low', medium: 'medium', high: 'high', xhigh: 'max', auto: 'auto' };

/** The level the user picked for a model family: low / medium / high / xhigh, 'auto', 'keep', or '' for non-Gemini 4. */
export function reasoningPick(family, settings = getSettings()) {
    if (!MODEL_FAMILIES.includes(family)) return '';
    const raw = String(settings.model_reasoning?.[family] ?? REASONING_RECOMMENDED[family]);
    if (raw === 'auto' || raw === 'keep') return raw;
    const levels = REASONING_LEVELS[family];
    if (levels.includes(raw)) return raw;
    // xhigh / minimal on a model without it, or a stray value: the nearest level it has
    if (raw === 'xhigh' || raw === 'max') return levels[levels.length - 1];
    if (raw === 'minimal' || raw === 'min') return levels[0];
    return REASONING_RECOMMENDED[family];
}

/** SillyTavern reasoning_effort value for the model family, or '' to leave the dropdown alone. */
export function reasoningFor(family, settings = getSettings()) {
    const pick = reasoningPick(family, settings);
    return pick && pick !== 'keep' ? ST_EFFORT[pick] ?? '' : '';
}

/** Short label for a pick, for toasts and the settings hint. */
export function reasoningLabel(family, settings = getSettings()) {
    const pick = reasoningPick(family, settings);
    if (pick === 'auto') return `모델 기본(${REASONING_MODEL_DEFAULT[family]})`;
    return pick;
}

export function currentReasoning() {
    return String(settingsObj()?.reasoning_effort ?? '');
}

/** Sets Chat Completion's reasoning effort the way its own dropdown would. */
export function setReasoning(value) {
    const oai = settingsObj();
    if (!oai || !value || oai.reasoning_effort === value) return false;
    const $sel = typeof $ === 'function' ? $('#openai_reasoning_effort') : null;
    if ($sel?.length && $sel.find(`option[value="${value}"]`).length) $sel.val(value).trigger('input');
    oai.reasoning_effort = value;
    saveSettings();
    return true;
}

// SillyTavern up to 1.19.x turns reasoning_effort into a Gemini thinking level only for 2.5 / 3.x model names
// (chat-completions.js isThinkingConfigModel). For a Gemini 4 id on Google AI Studio / Vertex AI it
// sends no thinking setting at all (1.20.0+ does send it: getGeminiThinkingLevel), and the custom (OpenAI-compatible) source forwards reasoning_effort
// only for OpenAI's own models. OpenRouter forwards it for every model.
const ST_GEMINI_THINKING = m => (/^gemini-2.5-(flash|pro)/.test(m) && !/-image(-preview)?$/.test(m)) || /^gemini-3[.\d]*-(flash|pro)/.test(m);
const ST_GEMINI4_THINKING = () => {
    const [major, minor] = state.stVersion.split('.').map(Number);
    return major > 1 || (major === 1 && minor >= 20);
};
const NATIVE_GOOGLE = new Set(['makersuite', 'vertexai']);

/**
 * Whether the picked level actually reaches the model on this connection:
 *   'st'      SillyTavern sends it by itself
 *   'direct'  the extension adds it to the request (OpenRouter, custom endpoint) — needs model_reasoning_send
 *   'none'    nothing can carry it (Google AI Studio / Vertex AI with a Gemini 4 id before ST 1.20): the model's default applies
 *   ''        not a Gemini 4 model, or nothing to send
 */
export function reasoningReach(model = currentModelName(), source = String(settingsObj()?.chat_completion_source ?? ''), settings = getSettings()) {
    const family = modelFamily(model);
    const pick = reasoningPick(family, settings);
    if (!pick || pick === 'keep' || pick === 'auto') return '';
    const id = String(model).replace(/^models\//, '');
    if (NATIVE_GOOGLE.has(source)) return ST_GEMINI4_THINKING() || ST_GEMINI_THINKING(id) ? 'st' : 'none';
    if (source === 'openrouter' || source === 'custom') return 'direct';
    return 'st';
}

/** Adds `fields` to a custom endpoint's "Include Body Parameters" (YAML or JSON) without touching what is there. */
export function mergeIncludeBody(body, fields) {
    const text = String(body ?? '').trim();
    const keys = Object.keys(fields);
    // The user's own thinking setting wins
    if (/reasoning_effort|reasoning\s*:|thinking_level|thinking_config|thinkingConfig|thinking_budget|thinkingBudget/i.test(text)) return null;
    if (keys.includes('extra_body') && /^\s*["']?extra_body["']?\s*:/m.test(text)) return null;
    if (text.startsWith('{')) {
        try {
            const obj = JSON.parse(text);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) return JSON.stringify({ ...obj, ...fields });
        } catch {
            /* not JSON: YAML flow mapping, append below */
            return null;
        }
    }
    const yaml = keys.map(k => `${k}: ${JSON.stringify(fields[k])}`).join('\n');
    return text ? `${text}\n${yaml}` : yaml;
}

/**
 * CHAT_COMPLETION_SETTINGS_READY: puts the picked thinking level into requests that SillyTavern would
 * send without one. Returns the level written, or ''.
 */
export function applyThinkingLevel(data, settings = getSettings()) {
    if (!data || !settings.model_auto_reasoning || !settings.model_reasoning_send) return '';
    const model = String(data.model ?? '');
    const family = modelFamily(model);
    const source = String(data.chat_completion_source ?? '');
    if (reasoningReach(model, source, settings) !== 'direct') return '';
    const level = reasoningPick(family, settings);
    if (source === 'openrouter') {
        // OpenRouter maps reasoning.effort to Gemini's thinking level itself
        data.reasoning_effort = level;
        return level;
    }
    // Google's OpenAI-compatible endpoint: reasoning_effort for low / medium / high, the native field for xhigh / minimal
    const fields = level === 'xhigh' || level === 'minimal' ? { extra_body: { google: { thinking_config: { thinking_level: level } } } } : { reasoning_effort: level };
    const merged = mergeIncludeBody(data.custom_include_body, fields);
    if (merged === null) return '';
    data.custom_include_body = merged;
    return level;
}

// ---------------------------------------------------------------- recommendations

function findByWord(list, word) {
    return list.find(x => (x.label ?? x.name ?? '').includes(word));
}

/** False when the active Lemona has no option for this mood (v9.4.5 dropped 썸 and 사건), so it is not offered. */
export function moodAvailable(mood) {
    const g = detectLemona() ? readToggles().groups.find(x => x.label === '분위기') : null;
    const word = RECOMMEND_MAP.mood[mood];
    return !g || !word || !!findByWord(g.options, word);
}

/** Turns an analysis `toggles` object into concrete Prompt Manager changes. */
export function recommendationChanges(rec) {
    if (!rec || !detectLemona()) return {};
    const { groups, optional } = readToggles();
    const changes = {};
    const botGroup = groups.find(g => g.label === '봇 유형');
    const botWord = RECOMMEND_MAP.bot_type[rec.bot_type];
    if (botGroup && botWord) {
        const pick = findByWord(botGroup.options, botWord);
        if (pick) for (const o of botGroup.options) changes[o.id] = o.id === pick.id;
    }
    const moodGroup = groups.find(g => g.label === '분위기');
    if (moodGroup && rec.mood) {
        const word = RECOMMEND_MAP.mood[rec.mood];
        const pick = word ? findByWord(moodGroup.options, word) : null;
        if (rec.mood === 'none' || pick) for (const o of moodGroup.options) changes[o.id] = pick ? o.id === pick.id : false;
    }
    for (const [flag, word] of Object.entries(RECOMMEND_MAP.flags)) {
        if (typeof rec[flag] !== 'boolean') continue;
        const entry = findByWord(optional, word);
        if (entry) changes[entry.id] = rec[flag];
    }
    // 혐성 and 젠틀 cannot both be on
    const harsh = findByWord(optional, RECOMMEND_MAP.flags.harsh);
    const gentle = findByWord(optional, RECOMMEND_MAP.flags.gentle);
    if (harsh && gentle && changes[harsh.id] && changes[gentle.id]) changes[gentle.id] = false;
    return changes;
}

/** Human-readable list of what `changes` would do. */
export function describeChanges(changes) {
    const { groups, optional } = readToggles();
    const names = new Map();
    for (const g of groups) for (const o of g.options) names.set(o.id, { name: `${g.label}: ${o.label}`, enabled: o.enabled });
    for (const o of optional) names.set(o.id, { name: o.name, enabled: o.enabled });
    return Object.entries(changes)
        .filter(([id, on]) => names.has(id) && names.get(id).enabled !== on)
        .map(([id, on]) => `${on ? '켜기' : '끄기'} · ${names.get(id).name}`);
}
