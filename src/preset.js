// Reads and switches the Lemona preset's toggles (Prompt Manager entries of the active CC preset).

import { ctx, getSettings, LOG, readCharData, saveSettings, state, toast, writeCharData } from './core.js';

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

/**
 * Sampler settings Gemini 4 Carbon needs: frequency and presence penalty at 0 (anything else
 * is rejected with HTTP 400) and reasoning effort low.
 */
export function carbonSettingNotices() {
    const oai = settingsObj() ?? {};
    const out = [];
    // In memory ST keeps these as freq_pen_openai / pres_pen_openai; preset files use the long names
    const freq = Number(oai.freq_pen_openai ?? oai.frequency_penalty ?? 0);
    const pres = Number(oai.pres_pen_openai ?? oai.presence_penalty ?? 0);
    const bad = [freq ? `빈도 페널티 ${freq}` : '', pres ? `존재 페널티 ${pres}` : ''].filter(Boolean);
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
    if (messenger?.enabled && status?.enabled) out.push({ level: 'warn', text: '메신저 모드와 상태창이 같이 켜져 있어요. 메신저 모드에서는 상태창을 꺼 주세요.' });

    // Argon / Carbon compatibility: alternatives to each other, each for its own Gemini 4 variant
    const argon = optional.find(o => o.id === 'lm_argon' || /Argon/i.test(o.name));
    const carbon = optional.find(o => /Carbon/i.test(o.name));
    if (argon?.enabled && carbon?.enabled) {
        out.push({ level: 'warn', text: '🔷 Argon 호환과 🔶 Carbon 호환이 같이 켜져 있어요. Carbon은 Argon "대신" 켜는 항목이라 둘 중 하나만 켜 주세요.' });
    }
    const model = currentModelName();
    // With model auto-switching on, these resolve themselves on the next change or send
    if (model && !getSettings().model_auto_toggle) {
        if (argon?.enabled && !carbon?.enabled && !/argon/i.test(model)) {
            out.push({ level: 'info', text: `🔷 Argon 호환이 켜져 있는데 지금 모델은 ${model}이에요. Gemini 4 Argon이 아니면 꺼도 돼요.` });
        }
        if (carbon?.enabled && !argon?.enabled && !/carbon/i.test(model)) {
            out.push({ level: 'info', text: `🔶 Carbon 호환이 켜져 있는데 지금 모델은 ${model}이에요. Gemini 4 Carbon이 아니면 꺼도 돼요.` });
        }
        if (/\bargon\b/i.test(model) && !argon?.enabled) out.push({ level: 'info', text: 'Gemini 4 Argon을 쓰고 있어요. 🔷 Argon 호환을 켜면 좋아요.' });
        if (/\bcarbon\b/i.test(model) && !carbon?.enabled) out.push({ level: 'info', text: 'Gemini 4 Carbon을 쓰고 있어요. 🔶 Carbon 호환을 켜면 좋아요.' });
    }
    // Carbon rejects non-zero penalties with HTTP 400, and works best with low reasoning
    if (carbon?.enabled || /\bcarbon\b/i.test(model)) {
        const notes = carbonSettingNotices();
        // With reasoning following the model, the effort notice resolves itself on the next send
        out.push(...(getSettings().model_auto_toggle && getSettings().model_auto_reasoning ? notes.filter(n => n.level === 'warn') : notes));
    }
    if (state.mvu && /Output only the story/.test(presetPromptContent('lm_think'))) {
        out.push({ level: 'info', text: 'MVU 감지: 추론의 "Output only the story" 줄은 확장이 보낼 때마다 "본문 뒤 변수 블록"으로 바꿔서 보내요.' });
    }
    out.push(...neighbourNotices());
    return out;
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

/** 🔷 Argon / 🔶 Carbon entries of the active preset (either may be missing, e.g. v7.2.1 has no 🔶). */
export function modelToggles() {
    const { optional } = readToggles();
    return {
        argon: optional.find(o => o.id === 'lm_argon' || /Argon/i.test(o.name)) ?? null,
        carbon: optional.find(o => /Carbon/i.test(o.name)) ?? null,
    };
}

/** Identifiers that follow the model and so never belong in a per-character set. */
export function modelToggleIds() {
    const { argon, carbon } = modelToggles();
    return new Set([argon?.id, carbon?.id].filter(Boolean));
}

const OTHER_MODEL_RE = /claude|gpt|chatgpt|\bo[134]\b|o[134]-|glm|deepseek|grok|mistral|llama|qwen|kimi|moonshot|command-r|nova|gemma|gemini-(?:1|2|3)[.\-]|gemini.*flash|flash|haiku|sonnet|opus|fable/i;

/** 'argon' | 'carbon' | 'other' for a model id, '' when it is missing or cannot be placed. */
export function modelFamily(model) {
    const m = String(model ?? '');
    if (!m) return '';
    if (/carbon/i.test(m)) return 'carbon';
    if (/argon/i.test(m)) return 'argon';
    // "Other" only for names that are clearly another model. Since v7.4.1 the preset ships with 🔶 on,
    // so an alias or proxy name we cannot place must not switch it off.
    return OTHER_MODEL_RE.test(m) ? 'other' : '';
}

/** Changes that make 🔷 / 🔶 match `model`. Empty when nothing should move. */
export function modelToggleChanges(model = currentModelName(), settings = getSettings()) {
    const family = modelFamily(model);
    const { argon, carbon } = modelToggles();
    if (!family || (!argon && !carbon)) return {};
    const changes = {};
    const set = (entry, on) => {
        if (entry) changes[entry.id] = on;
    };
    if (family === 'argon') {
        set(argon, true);
        set(carbon, false);
    } else if (family === 'carbon') {
        // A preset without 🔶 (v7.2.1) has nothing for Carbon; leave 🔷 alone rather than guess
        if (!carbon) return {};
        set(carbon, true);
        set(argon, false);
    } else if (settings.model_other_off) {
        set(argon, false);
        set(carbon, false);
    }
    return changes;
}

// ---------------------------------------------------------------- per-character toggle sets
// A character's set is the toggles to use with that character. Everything else uses the user's own
// toggles (the "baseline"), which are remembered whenever no set is in force and put back when a
// character without a set is opened. 🔷 / 🔶 are never part of either: they follow the model.

const PRESET_KEY = '__preset';

export function currentPresetName() {
    return String(settingsObj()?.preset_settings_openai ?? '');
}

/** Snapshot of all optional toggles (택1 groups + 선택 entries), without 🔷 / 🔶 unless asked. */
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

/** Only ids the active preset has, minus 🔷 / 🔶 (sets saved before v1.4.0 may still carry them). */
function applicable(ids) {
    const known = new Set(Object.keys(snapshotToggles()));
    return Object.fromEntries(Object.entries(ids ?? {}).filter(([id]) => known.has(id)));
}

export async function saveTogglesForCharacter() {
    const s = getSettings();
    // What is on screen right now becomes this character's set; the user's own toggles stay as they were
    if (!s.toggle_set_active && !s.toggle_baseline) rememberBaseline();
    await writeCharData({ toggles: { ...snapshotToggles(), [PRESET_KEY]: currentPresetName() } });
    s.toggle_set_active = true;
    saveSettings();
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
        toast('info', `이 캐릭터의 토글 세트는 다른 프리셋(${set.preset})에서 저장한 거라 적용하지 않았어요. 지금 프리셋에서 다시 저장해 주세요.`, '레모나', { timeOut: 8000 });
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

// ---------------------------------------------------------------- reasoning effort

const REASONING_FOR = { argon: 'medium', carbon: 'low' };

/** Reasoning effort the model family wants, or '' to leave it alone. */
export function reasoningFor(family) {
    return REASONING_FOR[family] ?? '';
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

// ---------------------------------------------------------------- recommendations

function findByWord(list, word) {
    return list.find(x => (x.label ?? x.name ?? '').includes(word));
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
