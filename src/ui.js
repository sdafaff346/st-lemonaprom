// Settings drawer, insight editor, toggle helper and ban-check popups.
// Everything we draw lives inside `.lmc-ui`, a fixed light lemon palette that reads the same on
// any SillyTavern theme (dark themes included), so colours never depend on the user's theme.

import { listProfiles } from './api.js';
import { decorateRecent, fixableIssues, fixMessage, scanMessage, skippable, skipWord, TYPE_LABEL, undoFix, undoText, unskipWord } from './bans.js';
import { chatIdentity, clamp, ctx, currentCharacter, defaultSettings, ensureFullCharacter, esc, getSettings, guarded, LIMITS, readCharData, requireCharacter, safeSub, saveSettings, state, toast } from './core.js';
import { presetModes, refreshInjection } from './inject.js';
import { syncModelToggles } from './autotoggle.js';
import { emptyMember, KIND_LABELS, KIND_SHORT, KINDS, MEMBER_FIELDS } from './cast.js';
import { analyzeDeep, PART_GROUPS, redoItem } from './deep.js';
import { buildInsightPrompt, deleteChatProfile, deleteProfile, emptyPair, emptyRelation, isLongChatOnCard, isProfileEmpty, LAYER_FIELDS, loadChatProfile, loadProfile, normalizeProfile, saveChatProfile, saveProfile, storyLength } from './insight.js';
import { mvuActive, readMvuState } from './mvu.js';
import { applyCharacterToggles, clearTogglesForCharacter, currentModelName, currentPresetName, describeChanges, detectLemona, FLAG_LABELS, healthCheck, inactiveReason, isActive, migrateSet, migrationPlan, MODEL_FAMILIES, MODEL_LABEL, MODEL_NAME, modelFamily, modelTitle, modelToggleIds, moodAvailable, readToggles, REASONING_LEVELS, REASONING_MODEL_DEFAULT, REASONING_RECOMMENDED, reasoningLabel, reasoningPick, reasoningReach, recommendationChanges, saveTogglesForCharacter, selectInGroup, setToggles, staleSet } from './preset.js';
import { analyzeHabits, breakerIdle, checkTraits, decideRepeat, getHabits, pruneHabits, reviewHabits, reviewRepeats, setHabits } from './repeat.js';
import { traitRecords, undecide } from './traits.js';

const VERSION = '2.8.0';

// ================================================================ small building blocks

/** A labelled on/off switch row. */
function switchRow(id, title, desc = '') {
    return `
    <label class="lmc-srow" for="${id}">
        <span class="lmc-srow-text">${title}${desc ? `<small>${desc}</small>` : ''}</span>
        <span class="lmc-switch"><input type="checkbox" id="${id}" /><i aria-hidden="true"></i></span>
    </label>`;
}

function numberRow(id, title, min, max, step = 1, desc = '') {
    return `
    <label class="lmc-frow" for="${id}">
        <span class="lmc-srow-text">${title}${desc ? `<small>${desc}</small>` : ''}</span>
        <input class="lmc-input lmc-input-num" id="${id}" type="number" min="${min}" max="${max}" step="${step}" />
    </label>`;
}

function selectRow(id, title, options = '', desc = '') {
    return `
    <label class="lmc-frow lmc-frow-wide" for="${id}">
        <span class="lmc-srow-text">${title}${desc ? `<small>${desc}</small>` : ''}</span>
        <select class="lmc-input" id="${id}">${options}</select>
    </label>`;
}

// v2.2: thinking level per Gemini 4 model
const REASONING_NAME = { auto: '모델 기본값 (안 보냄)', keep: '건드리지 않기', minimal: 'minimal (가장 얕게, 빠름)', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh (가장 깊게, 느림)' };
const REASONING_DESC = {
    argon: 'low · medium · high. 레모나 추천 medium',
    carbon: 'low · medium · high. 레모나 추천 low',
    neon: 'low ~ xhigh. 레모나 추천 high (low는 얕아요)',
    hydrogen: 'low ~ xhigh. 레모나 추천 high (느리면 medium)',
    helium: 'minimal ~ xhigh. 레모나 추천 high',
};
function reasoningOptions(family) {
    return [...REASONING_LEVELS[family], 'auto', 'keep']
        .map(v => `<option value="${v}">${REASONING_NAME[v]}${v === REASONING_RECOMMENDED[family] ? ' ★' : ''}${v === REASONING_MODEL_DEFAULT[family] ? ' (모델 기본)' : ''}</option>`)
        .join('');
}

/** One line on whether the picked level reaches the connected model. */
function reasoningReachText() {
    const s = getSettings();
    if (!s.model_auto_reasoning) return '';
    const model = currentModelName();
    const family = modelFamily(model);
    if (!MODEL_FAMILIES.includes(family)) return model ? `지금 모델(${model})은 레모나 모델 토글이 있는 Gemini가 아니라서 추론 단계를 건드리지 않아요.` : '';
    const reach = reasoningReach(model);
    const name = modelTitle(family);
    if (reach === 'none') return `⚠️ 지금 연결(Google AI Studio·Vertex AI)에서는 실리태번이 ${name}에 추론 단계를 보내지 않아요. 그래서 모델 기본값(${REASONING_MODEL_DEFAULT[family]})으로 돌아요. 고른 단계를 쓰려면 실리태번을 1.20.0 이상으로 업데이트하거나, OpenRouter나 사용자 지정(OpenAI 호환) 연결을 써 주세요.`;
    if (reach === 'direct') return s.model_reasoning_send ? `지금 ${name}: ${reasoningLabel(family)} 단계를 요청에 넣어 보내요.` : `⚠️ "요청에 직접 넣기"가 꺼져 있어서, 이 연결에서는 ${name}에 고른 단계가 안 갈 수 있어요.`;
    if (reach === 'st') return `지금 ${name}: ${reasoningLabel(family)} 단계로 보내요.`;
    return `지금 ${name}: ${reasoningLabel(family)}.`;
}

function card(icon, title, sub, body, open = false) {
    return `
    <details class="lmc-card"${open ? ' open' : ''}>
        <summary><span class="lmc-card-ico">${icon}</span><span class="lmc-card-title">${title}<small>${sub}</small></span><span class="lmc-card-chev" aria-hidden="true"></span></summary>
        <div class="lmc-card-body">${body}</div>
    </details>`;
}

/** Native popup content wrapper with the lemon header band. */
function popupFrame(title, sub, body, extraClass = '') {
    return `
    <div class="lmc-ui lmc-pop ${extraClass}">
        <div class="lmc-pop-head">
            <span class="lmc-slice lmc-slice-sm" aria-hidden="true"></span>
            <div><div class="lmc-pop-title">${title}</div>${sub ? `<div class="lmc-pop-sub">${sub}</div>` : ''}</div>
        </div>
        ${body}
    </div>`;
}

function setRangeFill(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    input.style.setProperty('--v', `${((Number(input.value) - min) / (max - min)) * 100}%`);
}

// ================================================================ insight editor

function leanLabel(p) {
    const a = p.a || 'A';
    const b = p.b || 'B';
    if (p.lean > 55) return `${a} 쪽 ${p.lean}`;
    if (p.lean < 45) return `${b} 쪽 ${100 - p.lean}`;
    return '팽팽해요';
}

const BOT_LABEL = { original: '1차봇 오리지널', motif: '1차봇 모티브', korean: '2차봇 한국 장르', japanese: '2차봇 일본 애니·만화·게임', chinese: '2차봇 중국 무협·선협·삼국지', western: '2차봇 서양 장르' };
const MOOD_LABEL = { none: '분위기 없음', slow: '썸·밀당', comedy: '일상 코미디', tense: '긴장·스릴러', work: '사건·일 중심' };

function recommendSummary(rec) {
    if (!rec) return [];
    const parts = [];
    if (rec.bot_type) parts.push(BOT_LABEL[rec.bot_type] + (rec.canon ? ` (${rec.canon})` : ''));
    if (rec.mood && rec.mood !== 'none' && moodAvailable(rec.mood)) parts.push(MOOD_LABEL[rec.mood]);
    for (const [k, label] of Object.entries(FLAG_LABELS)) if (rec[k]) parts.push(label);
    return parts;
}

function editorHtml(draft, charName, unsaved, mode = 'card') {
    const layers = LAYER_FIELDS.map(
        f => `
        <div class="lmc-field">
            <div class="lmc-field-head"><b>${esc(f.label)}</b><small>${esc(f.help)}</small><span class="lmc-count" data-count="layer:${f.key}"></span></div>
            <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.layer}" data-layer="${f.key}">${esc(draft.layers[f.key])}</textarea>
        </div>`,
    ).join('');
    // v2.7: the new reading replaces the old boxes; MVU still needs its starting values
    const deep = !!draft.deep;
    const mvu = deep && mvuActive();
    const old = kinds => (deep ? '' : kinds);
    const rec = draft.recommend;
    const recChips = recommendSummary(rec);
    const recHtml = rec
        ? `<section class="lmc-sec">
            <h4><span class="lmc-num" data-auto-num></span>레모나 토글 추천</h4>
            <div class="lmc-chips">${recChips.length ? recChips.map(c => `<span class="lmc-chip lmc-chip-lemon">${esc(c)}</span>`).join('') : '<span class="lmc-chip">추가로 켤 것 없음</span>'}</div>
            ${rec.reason ? `<p class="lmc-hint">${esc(rec.reason)}</p>` : ''}
            <div class="lmc-diff" data-rec-diff></div>
            <button type="button" class="lmc-btn lmc-btn-leaf" data-apply-rec><i class="fa-solid fa-wand-magic-sparkles"></i> 추천대로 토글 바꾸기</button>
        </section>`
        : '';
    const changes = mode === 'chat'
        ? `<section class="lmc-sec lmc-sec-changes">
            <h4><span class="lmc-num lmc-num-leaf">✦</span>이 채팅에서 달라진 점 <small data-change-count></small></h4>
            <p class="lmc-hint">카드와 달라진 지금 모습과 그렇게 된 계기예요. 이건 지키고, 예전 모습은 밑에 깔린 채로 둬요.</p>
            <div data-changes></div>
            <button type="button" class="lmc-btn lmc-btn-ghost" data-add-change><i class="fa-solid fa-plus"></i> 달라진 점 추가</button>
        </section>`
        : '';
    let body = `
        ${changes}
        ${deep ? '<p class="lmc-note-box">줄마다 근거를 보여 드려요. 카드에서 못 찾은 줄은 꺼 뒀으니, 맞는 말이면 <b>넣기</b>를 켜 주세요. 근거 문장은 AI에게 보내지 않아요.</p>' : ''}
        <div data-kinds="${deep ? 'single sim rpg' : ''}" data-deep></div>
        ${!deep ? '<p class="lmc-note-box">예전 방식으로 만든 캐해예요. 그대로 써도 되고, <b>다시 분석</b>을 누르면 새 방식(말투 · 상황별 반응 · 안 할 행동)으로 만들어요.</p>' : ''}
        <p class="lmc-note-box" data-kinds="${old('single multi sim rpg')}">라벨 대신 <b>행동 문장</b>으로 적어 주세요. <span class="lmc-strike">공정함</span> → 남이 새치기하면 참지 않고 지적한다</p>
        <div class="lmc-kind-row">
            <span class="lmc-kind-label">카드 종류</span>
            <div class="lmc-segs" role="group" aria-label="카드 종류">${KINDS.map(k => `<button type="button" class="lmc-seg${draft.kind === k ? ' is-on' : ''}" aria-pressed="${draft.kind === k}" data-kind="${k}">${esc(KIND_LABELS[k])}</button>`).join('')}</div>
            <p class="lmc-hint" data-kind-hint></p>
        </div>
        <section class="lmc-sec" data-kinds="${old('sim rpg')}">
            <h4><span class="lmc-num" data-auto-num></span>세계</h4>
            <div class="lmc-field">
                <div class="lmc-field-head"><b>세계가 사람을 대하는 방식</b><small>무엇을 보상하고 벌하고 무시하는지</small><span class="lmc-count" data-count="world:stance"></span></div>
                <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.world}" data-world="stance" placeholder="예: 공짜는 없다. 받은 호의는 기억되고 언젠가 청구된다.">${esc(draft.world.stance)}</textarea>
            </div>
            <div class="lmc-field">
                <div class="lmc-field-head"><b>이름 없는 사람들</b><small>그때그때 나오는 인물을 쓰는 법</small><span class="lmc-count" data-count="world:npc_rule"></span></div>
                <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.world}" data-world="npc_rule" placeholder="예: 가게 주인도 저마다 걱정거리가 있고, 그게 흥정하는 태도에 묻어난다.">${esc(draft.world.npc_rule)}</textarea>
            </div>
        </section>
        <section class="lmc-sec" data-kinds="${deep && !mvu ? '' : 'single'}">
            <h4><span class="lmc-num" data-auto-num></span>${deep ? 'MVU 시작값' : '겉과 속'}</h4>
            <div class="lmc-layer-grid"${deep ? ' style="display:none"' : ''}>${layers}</div>
            <div class="lmc-field">
                <div class="lmc-field-head"><b>평소 속마음 노출</b><small>MVU 가면 균열의 시작값</small><span class="lmc-count" data-count="base_crack"></span></div>
                <input type="range" class="lmc-range lmc-range-crack" min="0" max="100" step="5" data-base-crack value="${draft.base_crack}" />
                <div class="lmc-scale"><span>철저히 감춤</span><span>다 드러남</span></div>
            </div>
        </section>
        <section class="lmc-sec" data-kinds="${deep ? (mvu ? 'single' : '') : 'single sim rpg'}">
            <h4><span class="lmc-num" data-auto-num></span><span data-pair-title>부딪히는 가치 쌍</span> <small data-pair-count></small></h4>
            <p class="lmc-hint" data-kinds="sim rpg">세계 안에서 서로 당기는 가치나 세력이에요. 기우는 쪽은 지금 형세예요.</p>
            <div data-pairs></div>
            <button type="button" class="lmc-btn lmc-btn-ghost" data-add-pair><i class="fa-solid fa-plus"></i> 가치 쌍 추가</button>
        </section>
        <section class="lmc-sec" data-kinds="multi sim rpg">
            <h4><span class="lmc-num" data-auto-num></span><span data-cast-title>등장인물</span> <small data-cast-count></small></h4>
            <p class="lmc-hint">이름이나 다른 이름이 최근 메시지에 나온 사람만 자세히 넣어요. 3명 이하면 늘 다 넣어요.</p>
            <div data-cast></div>
            <button type="button" class="lmc-btn lmc-btn-ghost" data-add-member><i class="fa-solid fa-user-plus"></i> 인물 추가</button>
        </section>
        <section class="lmc-sec" data-kinds="${old('single')}">
            <h4><span class="lmc-num" data-auto-num></span>사람에 따라 <small data-rel-count></small></h4>
            <p class="lmc-hint">이 사람 앞에서만 겉이나 속이 다르게 드러나는 방식이에요. 그 사람이 장면에 있을 때만 써요.</p>
            <div data-relations></div>
            <button type="button" class="lmc-btn lmc-btn-ghost" data-add-rel><i class="fa-solid fa-plus"></i> 사람 추가</button>
        </section>
        ${recHtml}
        <details class="lmc-preview">
            <summary>AI에게 들어가는 프롬프트 미리보기</summary>
            <pre data-preview></pre>
        </details>`;
    const lore = draft.lore;
    const loreLine = lore?.used
        ? `<p class="lmc-lore-line"><i class="fa-solid fa-book-atlas"></i> 로어북 ${lore.used}개 항목도 같이 읽었어요${lore.books.length ? `<small>${lore.books.map(esc).join(' · ')}</small>` : ''}</p>`
        : '';
    let banner = '';
    if (mode === 'chat') {
        const b = draft.based_on;
        banner = `<p class="lmc-ver-line lmc-ver-chat"><b>이 채팅 버전</b> 이 채팅에서만 쓰고, 카드 버전보다 우선해요.${b ? `<small>최근 메시지 ${b.messages}개(전체 ${b.total}개)를 읽고 만들었어요.</small>` : ''}</p>`;
    } else {
        const long = isLongChatOnCard({ source: 'card' });
        banner = `<p class="lmc-ver-line"><b>카드 버전</b> 이 캐릭터의 모든 채팅에서 출발점으로 써요.${long ? `<small>이 채팅은 AI 답변이 ${storyLength()}개라 카드 버전은 깊은 동기만 넣고 있어요. 지금 모습을 잡으려면 「채팅 반영 분석」을 써 보세요.</small>` : ''}</p>`;
    }
    body = banner + loreLine + body;
    const sub = `${esc(charName)}${unsaved ? ' <span class="lmc-pill lmc-pill-new">새 분석 · 저장 전</span>' : ''}`;
    return popupFrame('캐릭터 해석', sub, body, 'lmc-editor');
}

function pairHtml(p, i) {
    return `
    <div class="lmc-pair" data-pair="${i}">
        <div class="lmc-pair-head">
            <input class="lmc-input lmc-pair-a" maxlength="${LIMITS.side}" placeholder="가치 A (예: 정의)" data-pf="a" value="${esc(p.a)}" />
            <span class="lmc-vs">vs</span>
            <input class="lmc-input lmc-pair-b" maxlength="${LIMITS.side}" placeholder="가치 B (예: 동료)" data-pf="b" value="${esc(p.b)}" />
            <button type="button" class="lmc-icon-btn" title="이 쌍 삭제" aria-label="이 쌍 삭제" data-del-pair><i class="fa-solid fa-trash-can"></i></button>
        </div>
        <div class="lmc-field">
            <div class="lmc-field-head"><b>기우는 쪽</b><span class="lmc-count lmc-count-strong" data-lean-label></span></div>
            <input type="range" class="lmc-range lmc-range-lean" min="0" max="100" step="5" data-pf="lean" value="${p.lean}" />
            <div class="lmc-scale"><span class="lmc-side-b" data-side="b">${esc(p.b || 'B')}</span><span>팽팽</span><span class="lmc-side-a" data-side="a">${esc(p.a || 'A')}</span></div>
        </div>
        <div class="lmc-field">
            <div class="lmc-field-head"><b>부딪힐 때 하는 행동</b><span class="lmc-count" data-count="behavior"></span></div>
            <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.pair_text}" data-pf="behavior">${esc(p.behavior)}</textarea>
        </div>
        <div class="lmc-field">
            <div class="lmc-field-head"><b>반대로 골랐을 때의 대가</b><span class="lmc-count" data-count="cost"></span></div>
            <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.pair_text}" data-pf="cost">${esc(p.cost)}</textarea>
        </div>
    </div>`;
}

function memberHtml(m, i, mode) {
    const fields = MEMBER_FIELDS.filter(f => !m.deep || f.key === 'role').map(
        f => `
            <div class="lmc-field">
                <div class="lmc-field-head"><b>${esc(f.label)}</b><small>${esc(f.help)}</small><span class="lmc-count" data-count="m:${f.key}"></span></div>
                <textarea class="lmc-input lmc-textarea" rows="${f.key === 'role' ? 1 : 2}" maxlength="${f.max()}" data-mf="${f.key}">${esc(m[f.key])}</textarea>
            </div>`,
    ).join('');
    const pair = m.pair ?? { a: '', b: '', lean: 50 };
    return `
    <details class="lmc-member" data-member="${i}"${m.name ? '' : ' open'}>
        <summary><b data-member-name>${esc(m.name || '새 인물')}</b><small data-member-role>${esc(m.role)}</small>${m.changed ? '<span class="lmc-pill lmc-pill-auto">달라짐</span>' : ''}${m.deep ? `<span class="lmc-used" data-used>${usedText(m.deep.items)}</span>` : ''}</summary>
        <div class="lmc-member-body">
            <div class="lmc-rel-head">
                <input class="lmc-input" maxlength="${LIMITS.name}" placeholder="이름" data-mf="name" value="${esc(m.name)}" />
                <input class="lmc-input" placeholder="다른 이름 (쉼표로)" data-mf="aliases" value="${esc(m.aliases.join(', '))}" />
                <button type="button" class="lmc-icon-btn" title="이 인물 삭제" aria-label="이 인물 삭제" data-del-member><i class="fa-solid fa-trash-can"></i></button>
            </div>
            ${fields}
            ${m.deep ? `<div data-mdeep>${deepHtml(m.deep.items, 'member')}</div>` : `<div class="lmc-field">
                <div class="lmc-field-head"><b>이 사람의 가치 쌍</b><small>비워 두면 안 넣어요</small><span class="lmc-count lmc-count-strong" data-mlean-label></span></div>
                <div class="lmc-pair-head">
                    <input class="lmc-input lmc-pair-a" maxlength="${LIMITS.side}" placeholder="A" data-mp="a" value="${esc(pair.a)}" />
                    <span class="lmc-vs">vs</span>
                    <input class="lmc-input lmc-pair-b" maxlength="${LIMITS.side}" placeholder="B" data-mp="b" value="${esc(pair.b)}" />
                </div>
                <input type="range" class="lmc-range lmc-range-lean" min="0" max="100" step="5" data-mp="lean" value="${pair.lean}" />
            </div>`}
            ${mode === 'chat' || m.changed ? `
            <div class="lmc-field">
                <div class="lmc-field-head"><b>이 채팅에서 달라진 점</b><span class="lmc-count" data-count="m:changed"></span></div>
                <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.member}" data-mf="changed">${esc(m.changed)}</textarea>
            </div>` : ''}
        </div>
    </details>`;
}

function relationHtml(r, i) {
    return `
    <div class="lmc-rel" data-rel="${i}">
        <div class="lmc-rel-head">
            <input class="lmc-input lmc-rel-who" maxlength="${LIMITS.who}" placeholder="이름 (예: 여동생 하린)" data-rf="who" value="${esc(r.who)}" />
            <button type="button" class="lmc-icon-btn" title="이 사람 삭제" aria-label="이 사람 삭제" data-del-rel><i class="fa-solid fa-trash-can"></i></button>
        </div>
        <div class="lmc-field">
            <div class="lmc-field-head"><b>이 사람 앞에서</b><span class="lmc-count" data-count="shows"></span></div>
            <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.relation}" placeholder="예: 이 사람한테만 존댓말을 놓는다. 감춰 둔 두려움이 과보호로 새어 나온다." data-rf="shows">${esc(r.shows)}</textarea>
        </div>
    </div>`;
}

/** Where a line comes from, in the user's words. */
function sourceHtml(it) {
    const quote = it.quote ? ` “${esc(it.quote)}”` : '';
    if (it.from === 'mine') return `<span class="lmc-tag lmc-tag-ai">직접 정함</span>${quote}`;
    if (it.from === 'canon') return '<span class="lmc-tag lmc-tag-restrained">원작 지식</span> 카드에는 없어서 확인하지 못했어요.';
    if (it.from === 'guess') return '<span class="lmc-tag lmc-tag-restrained">추측</span> 카드에서 근거를 찾지 못했어요.';
    return `<span class="lmc-tag">${esc(it.from === '채팅' ? '채팅' : it.from === '로어북' ? '로어북' : `카드 ${it.from}`)}</span>${quote}`;
}

function deepItemHtml(it, i, part) {
    return `
    <div class="lmc-ditem${it.use ? '' : ' is-off'}" data-ditem="${i}">
        <div class="lmc-ditem-head">
            ${part.when ? `<input class="lmc-input" maxlength="40" placeholder="${esc(part.when)}" aria-label="${esc(part.when)}" data-df="when" value="${esc(it.when)}" />` : '<span class="lmc-ditem-gap"></span>'}
            <label class="lmc-ditem-use"><span>넣기</span><span class="lmc-switch lmc-switch-sm"><input type="checkbox" data-df="use"${it.use ? ' checked' : ''} /><i aria-hidden="true"></i></span></label>
        </div>
        <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${part.len}" aria-label="${esc(part.title)}" data-df="text">${esc(it.text)}</textarea>
        <div class="lmc-ditem-foot">
            <small data-dsource>${sourceHtml(it)}</small>
            <button type="button" class="lmc-icon-btn" title="이 칸만 다시 시키기" aria-label="이 칸만 다시 시키기" data-dredo><i class="fa-solid fa-rotate"></i></button>
            <button type="button" class="lmc-icon-btn" title="삭제" aria-label="삭제" data-ddel><i class="fa-solid fa-trash-can"></i></button>
        </div>
        <div class="lmc-ditem-redo" style="display:none">
            <input class="lmc-input" maxlength="300" placeholder="예: 더 뻔뻔한 애야 (비워도 돼요)" aria-label="어떻게 바꿀지" data-dhint />
            <button type="button" class="lmc-btn lmc-btn-leaf" data-dredo-go>다시 시키기</button>
        </div>
    </div>`;
}

function usedText(items) {
    return `${items.filter(i => i.use).length}/${items.length}줄`;
}

/** The lines of one character, one cast member or the world (group: see PART_GROUPS). */
function deepHtml(items, group) {
    // Lines of another card kind stay in the draft, unseen, until it is saved
    const off = items.filter(i => !i.use && i.text && PART_GROUPS[group].some(p => p.key === i.part)).length;
    const nested = group === 'member';
    const secs = PART_GROUPS[group].map(p => {
        const own = items.map((it, i) => [it, i]).filter(([it]) => it.part === p.key);
        const head = `${esc(p.help)} · ${own.length}/${p.max}`;
        const body = `
            ${own.length ? own.map(([it, i]) => deepItemHtml(it, i, p)).join('') : nested ? '' : '<p class="lmc-empty">비어 있어요.</p>'}
            ${own.length < p.max ? `<button type="button" class="lmc-btn lmc-btn-ghost" data-dadd="${p.key}"><i class="fa-solid fa-plus"></i> 직접 추가</button>` : ''}`;
        return nested
            ? `<div class="lmc-dpart"><div class="lmc-field-head"><b>${esc(p.title)}</b><small>${head}</small></div>${body}</div>`
            : `<section class="lmc-sec"><h4><span class="lmc-num" data-auto-num></span>${esc(p.title)} <small>${head}</small></h4>${body}</section>`;
    }).join('');
    return `${off ? `<div class="lmc-btn-row"><button type="button" class="lmc-btn lmc-btn-ghost" data-dall><i class="fa-solid fa-check-double"></i> 꺼진 ${off}줄 모두 넣기</button></div>` : ''}${secs}`;
}

function changeHtml(text, i) {
    return `
    <div class="lmc-change" data-change="${i}">
        <textarea class="lmc-input lmc-textarea" rows="2" maxlength="${LIMITS.change}" placeholder="예: 놀리면 이제 침묵 대신 맞받아친다. 역에서 그 밤을 보낸 뒤로." data-cf>${esc(text)}</textarea>
        <div class="lmc-change-foot"><span class="lmc-count" data-count="change"></span><button type="button" class="lmc-icon-btn" title="삭제" aria-label="삭제" data-del-change><i class="fa-solid fa-trash-can"></i></button></div>
    </div>`;
}

function bindEditor(root, draft, mode = 'card') {
    const q = sel => root.querySelector(sel);
    const KIND_HINT = {
        single: draft.deep ? '한 사람인 카드예요. 핵심, 말투, 상황별 반응, 안 할 행동을 써요.' : '한 사람인 카드예요. 겉과 속, 가치 쌍, 사람에 따라를 써요.',
        multi: draft.deep ? '여러 인물이 같이 나오는 카드예요. 인물마다 핵심, 말투, 상황별 반응을 따로 써요.' : '여러 인물이 같이 나오는 카드예요. 인물마다 원하는 것과 말투를 다르게 잡아요.',
        sim: '세계와 그 안의 사람들을 다루는 카드예요. 세계의 규칙, 긴장, 자주 나오는 인물을 써요.',
        rpg: '게임처럼 굴러가는 카드예요. 세계의 규칙, 세력 간 긴장, 주요 NPC를 써요.',
    };
    const applyKind = () => {
        root.querySelectorAll('[data-kinds]').forEach(el => {
            el.style.display = el.dataset.kinds.split(' ').includes(draft.kind) ? '' : 'none';
        });
        root.querySelectorAll('[data-kind]').forEach(b => {
            const on = b.dataset.kind === draft.kind;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-pressed', String(on));
        });
        q('[data-kind-hint]').textContent = KIND_HINT[draft.kind];
        q('[data-pair-title]').textContent = draft.kind === 'single' ? '부딪히는 가치 쌍' : '세계의 긴장';
        q('[data-cast-title]').textContent = draft.kind === 'multi' ? '등장인물' : '주요 인물 (NPC)';
        renumber();
    };
    const updatePreview = () => {
        const pre = q('[data-preview]');
        if (!pre) return;
        const p = normalizeProfile(draft);
        const soft = mode === 'card' && !!getSettings().insight_soft_long && isLongChatOnCard({ source: 'card' });
        pre.textContent = safeSub(buildInsightPrompt(p, readMvuState(p), { source: mode, soft, ...presetModes() }));
    };
    const updateRecDiff = () => {
        const el = q('[data-rec-diff]');
        if (!el) return;
        if (!detectLemona()) {
            el.innerHTML = '<span class="lmc-muted">지금 프리셋이 레모나가 아니라 적용할 수 없어요.</span>';
            return;
        }
        const diff = describeChanges(recommendationChanges(draft.recommend));
        el.innerHTML = diff.length
            ? diffRows(diff)
            : '<span class="lmc-muted">지금 토글이 이미 추천과 같아요.</span>';
    };
    const updateCounts = () => {
        for (const f of LAYER_FIELDS) q(`[data-count="layer:${f.key}"]`).textContent = `${draft.layers[f.key].length}/${LIMITS.layer}`;
        q('[data-count="base_crack"]').textContent = String(draft.base_crack);
        q('[data-pair-count]').textContent = `${draft.pairs.length}/${LIMITS.max_pairs}`;
        q('[data-add-pair]').style.display = draft.pairs.length >= LIMITS.max_pairs ? 'none' : '';
        if (q('[data-changes]')) {
            q('[data-change-count]').textContent = `${draft.changes.length}/${LIMITS.max_changes}`;
            q('[data-add-change]').style.display = draft.changes.length >= LIMITS.max_changes ? 'none' : '';
            root.querySelectorAll('[data-change]').forEach(el => {
                el.querySelector('[data-count="change"]').textContent = `${(draft.changes[Number(el.dataset.change)] ?? '').length}/${LIMITS.change}`;
            });
        }
        q('[data-cast-count]').textContent = `${draft.cast.length}/${LIMITS.max_cast}`;
        q('[data-add-member]').style.display = draft.cast.length >= LIMITS.max_cast ? 'none' : '';
        root.querySelectorAll('[data-member]').forEach(el => {
            const m = draft.cast[Number(el.dataset.member)];
            if (!m) return;
            el.querySelectorAll('[data-count^="m:"]').forEach(c => {
                const key = c.dataset.count.slice(2);
                const f = MEMBER_FIELDS.find(x => x.key === key);
                c.textContent = `${(m[key] ?? '').length}/${f ? f.max() : LIMITS.member}`;
            });
            const p = m.pair;
            const lean = el.querySelector('[data-mlean-label]');
            if (lean) lean.textContent = p?.a && p?.b ? (p.lean >= 60 ? `${p.a} 쪽 ${p.lean}` : p.lean <= 40 ? `${p.b} 쪽 ${100 - p.lean}` : '팽팽') : '';
        });
        for (const key of ['stance', 'npc_rule']) {
            const c = q(`[data-count="world:${key}"]`);
            if (c) c.textContent = `${draft.world[key].length}/${LIMITS.world}`;
        }
        q('[data-rel-count]').textContent = `${draft.relations.length}/${LIMITS.max_relations}`;
        q('[data-add-rel]').style.display = draft.relations.length >= LIMITS.max_relations ? 'none' : '';
        root.querySelectorAll('[data-rel]').forEach(el => {
            const r = draft.relations[Number(el.dataset.rel)];
            if (r) el.querySelector('[data-count="shows"]').textContent = `${r.shows.length}/${LIMITS.relation}`;
        });
        root.querySelectorAll('[data-pair]').forEach(el => {
            const p = draft.pairs[Number(el.dataset.pair)];
            if (!p) return;
            el.querySelector('[data-lean-label]').textContent = leanLabel(p);
            el.querySelector('[data-count="behavior"]').textContent = `${p.behavior.length}/${LIMITS.pair_text}`;
            el.querySelector('[data-count="cost"]').textContent = `${p.cost.length}/${LIMITS.pair_text}`;
            el.querySelector('[data-side="a"]').textContent = p.a || 'A';
            el.querySelector('[data-side="b"]').textContent = p.b || 'B';
        });
        root.querySelectorAll('input[type=range]').forEach(setRangeFill);
    };
    const renderPairs = () => {
        q('[data-pairs]').innerHTML = draft.pairs.length ? draft.pairs.map(pairHtml).join('') : '<p class="lmc-empty">아직 가치 쌍이 없어요.</p>';
        updateCounts();
        updatePreview();
    };
    const renderRelations = () => {
        q('[data-relations]').innerHTML = draft.relations.length ? draft.relations.map(relationHtml).join('') : '<p class="lmc-empty">따로 적을 사람이 없어요.</p>';
        updateCounts();
        updatePreview();
    };
    const renderCast = () => {
        q('[data-cast]').innerHTML = draft.cast.length ? draft.cast.map((m, i) => memberHtml(m, i, mode)).join('') : '<p class="lmc-empty">아직 인물이 없어요.</p>';
        updateCounts();
        updatePreview();
    };
    const renderChanges = () => {
        const box = q('[data-changes]');
        if (!box) return;
        box.innerHTML = draft.changes.length ? draft.changes.map(changeHtml).join('') : '<p class="lmc-empty">아직 달라진 점이 없어요.</p>';
        updateCounts();
        updatePreview();
    };
    const renumber = () => {
        let n = 0;
        root.querySelectorAll('section.lmc-sec').forEach(sec => {
            const num = sec.querySelector('[data-auto-num]');
            if (num && sec.style.display !== 'none' && !sec.closest('[data-kinds][style*="none"]')) num.textContent = String(++n);
        });
    };
    const worldOrSelf = () => (draft.kind === 'single' ? 'single' : 'world');
    const renderDeep = () => {
        if (!draft.deep) return;
        q('[data-deep]').innerHTML = deepHtml(draft.deep.items, worldOrSelf());
        renumber();
        updatePreview();
    };
    /** The list a control belongs to: a cast member's lines, or the character's / the world's. */
    const listOf = el => {
        const box = el.closest('[data-member]');
        const member = box && draft.cast[Number(box.dataset.member)];
        return {
            items: member ? member.deep.items : draft.deep.items,
            group: member ? 'member' : worldOrSelf(),
            about: member ? member.name : '',
            render: () => {
                if (!member) return renderDeep();
                // Only this person's lines, so the others stay as they were opened
                if (!box.isConnected) return renderCast();
                box.querySelector('[data-mdeep]').innerHTML = deepHtml(member.deep.items, 'member');
                box.querySelector('[data-used]').textContent = usedText(member.deep.items);
                updatePreview();
            },
        };
    };
    const itemAt = el => Number(el.closest('[data-ditem]').dataset.ditem);
    const redo = async (btn, index) => {
        const hint = btn.parentElement.querySelector('[data-dhint]').value;
        const { items, group, about, render } = listOf(btn);
        const item = items[index];
        btn.disabled = true;
        btn.textContent = '쓰는 중…';
        const next = await guarded('redo', () => redoItem(items, index, hint, { chat: mode === 'chat', group, about }));
        // The list can change while the answer is on its way
        const at = items.indexOf(item);
        if (next && at !== -1) {
            items[at] = next;
            render();
        } else {
            btn.disabled = false;
            btn.textContent = '다시 시키기';
        }
    };
    root.addEventListener('input', e => {
        const t = e.target;
        if (t.dataset.df) {
            const { items } = listOf(t);
            const it = items[itemAt(t)];
            const row = t.closest('[data-ditem]');
            if (t.dataset.df === 'use') it.use = t.checked;
            else {
                it[t.dataset.df] = t.value;
                // Rewritten by hand: it is the user's line now, and they mean it to be used
                if (it.from !== 'mine') Object.assign(it, { from: 'mine', use: true });
                row.querySelector('[data-df="use"]').checked = it.use;
                row.querySelector('[data-dsource]').innerHTML = sourceHtml(it);
            }
            row.classList.toggle('is-off', !it.use);
            const used = t.closest('[data-member]')?.querySelector('[data-used]');
            if (used) used.textContent = usedText(items);
        } else if ('dhint' in t.dataset) return;
        else if (t.dataset.layer) draft.layers[t.dataset.layer] = t.value;
        else if ('cf' in t.dataset) draft.changes[Number(t.closest('[data-change]').dataset.change)] = t.value;
        else if (t.dataset.world) draft.world[t.dataset.world] = t.value;
        else if (t.dataset.mf || t.dataset.mp) {
            const el = t.closest('[data-member]');
            const m = draft.cast[Number(el.dataset.member)];
            if (t.dataset.mf === 'aliases') m.aliases = t.value.split(/[,，、/]/).map(x => x.trim()).filter(Boolean);
            else if (t.dataset.mf) m[t.dataset.mf] = t.value;
            else {
                m.pair ??= { a: '', b: '', lean: 50 };
                m.pair[t.dataset.mp] = t.dataset.mp === 'lean' ? Number(t.value) : t.value;
            }
            if (t.dataset.mf === 'name') el.querySelector('[data-member-name]').textContent = t.value || '새 인물';
            if (t.dataset.mf === 'role') el.querySelector('[data-member-role]').textContent = t.value;
        }
        else if (t.dataset.rf) draft.relations[Number(t.closest('[data-rel]').dataset.rel)][t.dataset.rf] = t.value;
        else if (t.hasAttribute('data-base-crack')) draft.base_crack = Number(t.value);
        else if (t.dataset.pf) {
            const p = draft.pairs[Number(t.closest('[data-pair]').dataset.pair)];
            p[t.dataset.pf] = t.dataset.pf === 'lean' ? Number(t.value) : t.value;
        } else return;
        updateCounts();
    });
    root.addEventListener('change', updatePreview);
    root.addEventListener('keydown', e => {
        // Enter would press the popup's save button
        if (e.key !== 'Enter' || !('dhint' in e.target.dataset)) return;
        e.preventDefault();
        e.stopPropagation();
        e.target.parentElement.querySelector('[data-dredo-go]').click();
    });
    root.addEventListener('click', async e => {
        if (e.target.closest('[data-dadd]')) {
            const { items, render } = listOf(e.target);
            items.push({ part: e.target.closest('[data-dadd]').dataset.dadd, when: '', text: '', from: 'mine', quote: '', use: true });
            render();
        } else if (e.target.closest('[data-dall]')) {
            const { items, render } = listOf(e.target);
            for (const it of items) it.use = true;
            render();
        } else if (e.target.closest('[data-ddel]')) {
            const { items, render } = listOf(e.target);
            items.splice(itemAt(e.target), 1);
            render();
        } else if (e.target.closest('[data-dredo-go]')) {
            await redo(e.target.closest('[data-dredo-go]'), itemAt(e.target));
        } else if (e.target.closest('[data-dredo]')) {
            const box = e.target.closest('[data-ditem]').querySelector('.lmc-ditem-redo');
            box.style.display = box.style.display === 'none' ? '' : 'none';
            if (!box.style.display) box.querySelector('input').focus();
        } else if (e.target.closest('[data-add-pair]')) {
            if (draft.pairs.length < LIMITS.max_pairs) draft.pairs.push(emptyPair());
            renderPairs();
        } else if (e.target.closest('[data-del-pair]')) {
            draft.pairs.splice(Number(e.target.closest('[data-pair]').dataset.pair), 1);
            renderPairs();
        } else if (e.target.closest('[data-kind]')) {
            draft.kind = e.target.closest('[data-kind]').dataset.kind;
            renderDeep();
            applyKind();
            updatePreview();
        } else if (e.target.closest('[data-add-member]')) {
            if (draft.cast.length < LIMITS.max_cast) draft.cast.push(emptyMember(!!draft.deep));
            renderCast();
        } else if (e.target.closest('[data-del-member]')) {
            draft.cast.splice(Number(e.target.closest('[data-member]').dataset.member), 1);
            renderCast();
        } else if (e.target.closest('[data-add-change]')) {
            if (draft.changes.length < LIMITS.max_changes) draft.changes.push('');
            renderChanges();
        } else if (e.target.closest('[data-del-change]')) {
            draft.changes.splice(Number(e.target.closest('[data-change]').dataset.change), 1);
            renderChanges();
        } else if (e.target.closest('[data-add-rel]')) {
            if (draft.relations.length < LIMITS.max_relations) draft.relations.push(emptyRelation());
            renderRelations();
        } else if (e.target.closest('[data-del-rel]')) {
            draft.relations.splice(Number(e.target.closest('[data-rel]').dataset.rel), 1);
            renderRelations();
        } else if (e.target.closest('[data-apply-rec]')) {
            const n = await setToggles(recommendationChanges(draft.recommend));
            toast(n ? 'success' : 'info', n ? `토글 ${n}개를 바꿨어요.` : '바꿀 토글이 없어요.');
            updateRecDiff();
        }
    });
    q('details.lmc-preview').addEventListener('toggle', updatePreview);
    renderPairs();
    renderRelations();
    renderChanges();
    renderCast();
    renderDeep();
    applyKind();
    updateRecDiff();
}

/** True (with a notice) when the open chat or character is no longer the one a result belongs to. */
function movedAway(where, message = '그사이 다른 채팅으로 옮겨서 분석 결과를 버렸어요. 그 채팅으로 돌아가서 다시 해 주세요.') {
    if (chatIdentity() === where) return false;
    toast('warning', message, '레모나', { timeOut: 9000 });
    return true;
}

function requireInsight() {
    if (getSettings().insight_module) return true;
    toast('info', '캐해 기능이 꺼져 있어요. 서랍 🧠 캐릭터 해석에서 「캐해 기능 쓰기」를 켜 주세요.');
    return false;
}

function requireActive() {
    const reason = inactiveReason();
    if (!reason) return true;
    toast('info', reason === 'off' ? '레모나 도우미가 꺼져 있어요. 확장 패널에서 켜 주세요.' : '레모나 프리셋이 아니라서 쉬고 있어요. 확장 패널에서 "레모나 프리셋에서만 켜기"를 끄면 다른 프리셋에서도 쓸 수 있어요.');
    return false;
}

/** Every line of a reading that can be ticked, whoever it is about. */
function profileLines(p) {
    const parts = PART_GROUPS[p.kind === 'single' ? 'single' : 'world'];
    const own = p.kind === 'multi' ? [] : (p.deep?.items ?? []).filter(i => parts.some(x => x.key === i.part));
    return p.kind === 'single' ? own : [...own, ...p.cast.flatMap(m => m.deep?.items ?? [])];
}

/** One notice that follows the analysis from step to step. */
function stepToast(name) {
    let pending = null;
    const clear = () => pending && toastr.clear(pending);
    return {
        clear,
        show: text => {
            clear();
            pending = toast('info', `${name}: ${text}`, '레모나', { timeOut: 0, extendedTimeOut: 0 });
        },
    };
}

/**
 * @param {{ kind?: string, prev?: any }} [opts] kind: analyse as this card kind instead of letting the model decide.
 *   prev: the reading on screen, whose hand-written lines are kept (the saved one by default)
 */
export async function runAnalysis({ kind = null, prev = null } = {}) {
    if (!requireActive()) return;
    const cur = requireCharacter();
    if (!cur) return;
    if (!requireInsight()) return;
    const where = chatIdentity();
    const result = await guarded('analyze', async () => {
        const steps = stepToast(cur.char.name);
        try {
            return await analyzeDeep({ kind, prev: prev ?? loadProfile(), onStep: steps.show });
        } finally {
            steps.clear();
        }
    });
    if (result && movedAway(where)) return;
    if (result) {
        const found = profileLines(result);
        const sure = found.filter(i => i.use).length;
        const what = `${KIND_LABELS[result.kind]}${result.cast.length ? ` · 인물 ${result.cast.length}명` : ''} · 근거 있는 줄 ${sure}개, 추측 ${found.length - sure}개${result.lore?.used ? ` · 로어북 ${result.lore.used}개 항목` : ''}`;
        toast('success', `분석 완료 (${what}). 내용을 확인하고 저장해 주세요.`);
        await openEditor(result, true);
    }
}

/** Re-reads the character through this chat and opens the result as this chat's version. */
export async function runChatAnalysis({ prev = null } = {}) {
    if (!requireActive()) return;
    const cur = requireCharacter();
    if (!cur) return;
    if (!requireInsight()) return;
    const where = chatIdentity();
    const result = await guarded('analyze', async () => {
        const steps = stepToast(cur.char.name);
        steps.show('지금 모습을 채팅에서 읽는 중…');
        try {
            prev ??= loadChatProfile() ?? loadProfile();
            return await analyzeDeep({ chat: true, kind: prev?.kind ?? null, prev, onStep: steps.show });
        } finally {
            steps.clear();
        }
    });
    if (result && movedAway(where)) return;
    if (result) {
        toast('success', result.changes.length ? `달라진 점 ${result.changes.length}개를 찾았어요. 확인하고 저장해 주세요.` : '카드와 크게 달라진 점은 없었어요. 확인하고 저장해 주세요.');
        await openEditor(result, true, 'chat');
    }
}

/**
 * @param {any} [initial] profile to show instead of the saved one
 * @param {boolean} [unsaved]
 * @param {'card'|'chat'|null} [mode] which version; by default this chat's if it has one
 */
export async function openEditor(initial = null, unsaved = false, mode = null) {
    if (!requireActive() || !requireInsight()) return;
    const cur = await ensureFullCharacter();
    if (!cur) return requireCharacter();
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    const RE_ANALYZE = POPUP_RESULT.CUSTOM1;
    const DELETE = POPUP_RESULT.CUSTOM2;
    const SWITCH = POPUP_RESULT.CUSTOM3;
    const chatSaved = loadChatProfile();
    // The popup can stay open while the chat underneath changes (a background-reply notification, say)
    const where = chatIdentity();
    mode ??= chatSaved ? 'chat' : 'card';
    const base = initial ?? (mode === 'chat' ? chatSaved : loadProfile()) ?? normalizeProfile({});
    const draft = {
        // An empty editor starts in the new shape; a reading saved before v2.7 keeps its own boxes
        deep: base.deep ? { items: base.deep.items.map(i => ({ ...i })) } : isProfileEmpty(base) || base.cast.some(m => m.deep) ? { items: [] } : null,
        layers: { ...base.layers },
        pairs: base.pairs.map(p => ({ ...p })),
        relations: (base.relations ?? []).map(r => ({ ...r })),
        changes: [...(base.changes ?? [])],
        kind: base.kind ?? 'single',
        cast: (base.cast ?? []).map(m => ({ ...m, aliases: [...m.aliases], pair: m.pair ? { ...m.pair } : null, deep: m.deep ? { items: m.deep.items.map(i => ({ ...i })) } : null })),
        world: { stance: base.world?.stance ?? '', npc_rule: base.world?.npc_rule ?? '' },
        based_on: base.based_on,
        base_crack: base.base_crack,
        recommend: base.recommend,
        lore: base.lore,
    };
    let dirty = unsaved;
    const other = mode === 'chat' ? { text: '카드 버전 보기', icon: 'fa-id-card' } : chatSaved ? { text: '이 채팅 버전 보기', icon: 'fa-comments' } : null;

    const popup = new Popup(editorHtml(draft, cur.char.name, unsaved, mode), POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        okButton: '저장',
        cancelButton: '닫기',
        customButtons: [
            { text: mode === 'chat' ? '채팅 다시 읽기' : '다시 분석', icon: 'fa-wand-magic-sparkles', result: RE_ANALYZE },
            ...(other ? [{ ...other, result: SWITCH }] : []),
            { text: mode === 'chat' ? '이 채팅 버전 삭제' : '삭제', icon: 'fa-trash-can', result: DELETE },
        ],
        onOpen: p => {
            bindEditor(p.content, draft, mode);
            p.content.addEventListener('input', () => (dirty = true));
            // Kind chips, add and delete buttons change the draft without an input event
            p.content.addEventListener('click', e => {
                if (e.target.closest('[data-dadd], [data-dall], [data-ddel], [data-dredo-go], [data-kind], [data-add-pair], [data-del-pair], [data-add-rel], [data-del-rel], [data-add-member], [data-del-member], [data-add-change], [data-del-change]')) dirty = true;
            });
        },
        onClosing: async p => {
            if (p.result === POPUP_RESULT.AFFIRMATIVE) {
                if (draft.pairs.some(x => (x.a || x.b) && !(x.a && x.b))) toast('warning', 'A와 B를 둘 다 적지 않은 가치 쌍은 저장되지 않아요.');
                const lines = profileLines(draft).filter(x => x.text.trim());
                if (draft.deep && lines.length) {
                    if (lines.some(x => ['react', 'people', 'tension'].includes(x.part) && !x.when.trim())) toast('warning', '상황이나 이름을 안 적은 줄은 저장되지 않아요.');
                    if (!lines.some(x => x.use)) toast('warning', '「넣기」를 켠 줄이 없어서, 저장해도 프롬에는 캐해 내용이 안 들어가요.');
                }
                if (draft.relations.some(x => (x.who || x.shows) && !(x.who && x.shows))) toast('warning', '이름과 내용을 둘 다 적지 않은 사람은 저장되지 않아요.');
                return true;
            }
            if (p.result === DELETE) {
                const msg = mode === 'chat' ? '이 채팅 버전을 지우고 카드 버전으로 돌아갈까요?' : `${esc(cur.char.name)}의 카드 버전 캐해를 삭제할까요? (채팅 버전은 그대로 남아요)`;
                return (await Popup.show.confirm('캐릭터 해석 삭제', msg)) === POPUP_RESULT.AFFIRMATIVE;
            }
            if (dirty && p.result !== RE_ANALYZE) return (await Popup.show.confirm('저장하지 않고 닫기', '저장하지 않은 내용이 있어요. 닫을까요?')) === POPUP_RESULT.AFFIRMATIVE;
            return true;
        },
    });

    const result = await popup.show();
    if ([POPUP_RESULT.AFFIRMATIVE, DELETE, RE_ANALYZE, SWITCH].includes(result) && movedAway(where, '편집 창을 연 뒤에 채팅이 바뀌어서 아무것도 저장하지 않았어요. 그 채팅으로 돌아가서 다시 해 주세요.')) return;
    if (result === POPUP_RESULT.AFFIRMATIVE) {
        await guarded('save', async () => {
            if (mode === 'chat') {
                saveChatProfile(draft);
                toast('success', '이 채팅 버전으로 저장했어요. 다음 답변부터 이 채팅에만 적용돼요.');
            } else {
                await saveProfile(draft);
                toast('success', chatSaved ? '카드 버전을 저장했어요. 이 채팅은 채팅 버전을 계속 써요.' : '저장했어요. 다음 답변부터 적용돼요.');
            }
        });
    } else if (result === DELETE) {
        if (mode === 'chat') {
            deleteChatProfile();
            toast('info', '이 채팅 버전을 지웠어요. 이제 카드 버전을 써요.');
        } else {
            await deleteProfile();
            toast('info', '카드 버전을 삭제했어요.');
        }
    } else if (result === RE_ANALYZE) {
        const prev = normalizeProfile(draft);
        await (mode === 'chat' ? runChatAnalysis({ prev }) : runAnalysis({ kind: draft.kind, prev }));
    } else if (result === SWITCH) {
        await openEditor(null, false, mode === 'chat' ? 'card' : 'chat');
    }
    refreshInjection();
    updateStatus();
}

// ================================================================ toggle helper

function healthHtml(items, okText) {
    if (!items.length) return okText ? `<div class="lmc-health lmc-health-ok"><i class="fa-solid fa-circle-check"></i><span>${okText}</span></div>` : '';
    return items
        .map(h => `<div class="lmc-health lmc-health-${h.level}"><i class="fa-solid ${h.level === 'warn' ? 'fa-triangle-exclamation' : 'fa-circle-info'}"></i><span>${esc(h.text)}</span></div>`)
        .join('');
}

function staleHtml(set) {
    return `<div class="lmc-stale"><span>이 캐릭터의 세트는 <b>${esc(set.preset)}</b>에서 저장한 거라 지금은 쉬고 있어요.</span><button type="button" class="lmc-btn lmc-btn-lemon" data-migrate><i class="fa-solid fa-right-left"></i> 지금 버전으로 옮기기</button></div>`;
}

/** Rows for describeChanges(): what goes on, what goes off. */
function diffRows(diff) {
    return diff.map(d => `<div class="lmc-diff-row ${d.startsWith('켜기') ? 'is-on' : 'is-off'}">${esc(d)}</div>`).join('');
}

/** v2.4: shows what moving an older preset's set would switch, then moves it. */
let migrating = false; // the notice can be pressed twice
export async function openMigrate() {
    if (migrating || !requireActive()) return false;
    const plan = migrationPlan();
    if (!plan) {
        toast('info', '옮길 옛 토글 세트가 없어요.');
        return false;
    }
    const where = chatIdentity();
    const to = currentPresetName();
    const diff = describeChanges(plan.changes);
    const notes = [
        plan.gone ? `지금 버전에 없는 토글 ${plan.gone}개는 빼요.` : '',
        plan.fresh ? `그때 없던 토글 ${plan.fresh}개는 지금 상태로 둬요.` : '',
        '옮긴 뒤에는 이 버전용 세트로 저장돼요. 세트를 지우면 원래 토글로 돌아가요.',
    ].filter(Boolean);
    const body = `
        <div class="lmc-move"><span>${esc(plan.from)}</span><i class="fa-solid fa-arrow-right" aria-hidden="true"></i><b>${esc(to)}</b></div>
        <div class="lmc-diff">${diff.length ? diffRows(diff) : '<p class="lmc-hint">켜고 끌 토글이 없어요. 지금 토글 그대로 이 버전용으로 저장해요.</p>'}</div>
        <ul class="lmc-notes">${notes.map(n => `<li>${n}</li>`).join('')}</ul>`;
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    migrating = true;
    const result = await new Popup(popupFrame('토글 세트 옮기기', esc(currentCharacter()?.char.name ?? ''), body, 'lmc-migrate'), POPUP_TYPE.CONFIRM, '', {
        allowVerticalScrolling: true,
        leftAlign: true,
        okButton: '옮기기',
        cancelButton: '나중에',
    })
        .show()
        .finally(() => (migrating = false));
    if (result !== POPUP_RESULT.AFFIRMATIVE) return false;
    if (chatIdentity() !== where || currentPresetName() !== to) {
        toast('warning', '그사이 채팅이나 프리셋이 바뀌어서 옮기지 않았어요.');
        return false;
    }
    const ok = await guarded('toggles-save', migrateSet);
    if (ok) toast('success', '토글 세트를 지금 버전으로 옮겼어요.');
    updateStatus();
    return !!ok;
}

function togglesHtml() {
    if (!detectLemona()) {
        return popupFrame('레모나 토글', '', '<div class="lmc-empty-big"><span class="lmc-slice lmc-slice-dim" aria-hidden="true"></span><p>지금 채팅 완성 프리셋이 레모나가 아니에요.<br>레모나 프리셋을 고른 뒤 다시 열어 주세요.</p></div>', 'lmc-toggles');
    }
    const { groups, optional } = readToggles();
    const cur = currentCharacter();
    const saved = cur ? readCharData().toggles : null;
    const stale = cur ? staleSet() : null;
    const rec = cur && getSettings().insight_module ? loadProfile()?.recommend : null;
    const groupRows = groups
        .map(g => {
            const on = g.options.filter(o => o.enabled);
            const chips = g.options
                .map(o => `<button type="button" class="lmc-seg${o.enabled ? ' is-on' : ''}" aria-pressed="${o.enabled}" data-seg-group="${esc(g.label)}" data-seg-id="${esc(o.id)}">${esc(o.label)}</button>`)
                .join('');
            const offChip = `<button type="button" class="lmc-seg lmc-seg-off${on.length === 0 ? ' is-on' : ''}" aria-pressed="${on.length === 0}" data-seg-group="${esc(g.label)}" data-seg-id="">끔</button>`;
            return `
            <div class="lmc-group${on.length > 1 ? ' is-conflict' : ''}">
                <div class="lmc-group-label">${esc(g.icon)} ${esc(g.label)}${on.length > 1 ? `<span class="lmc-pill lmc-pill-warn">${on.length}개 켜짐</span>` : ''}</div>
                <div class="lmc-segs">${chips}${offChip}</div>
            </div>`;
        })
        .join('');
    const auto = getSettings().model_auto_toggle ? modelToggleIds() : new Set();
    const optRows = optional
        .map(
            o => `
            <label class="lmc-opt${o.enabled ? ' is-on' : ''}">
                <span class="lmc-opt-name">${esc(o.name)}${auto.has(o.id) ? '<span class="lmc-pill lmc-pill-auto">모델 따라 자동</span>' : ''}</span>
                <span class="lmc-switch lmc-switch-sm"><input type="checkbox" data-opt="${esc(o.id)}" ${o.enabled ? 'checked' : ''} /><i aria-hidden="true"></i></span>
            </label>`,
        )
        .join('');
    const charBlock = cur
        ? `<section class="lmc-sec lmc-sec-char">
            <h4><i class="fa-solid fa-user"></i> ${esc(cur.char.name)} 전용 세트</h4>
            ${stale ? staleHtml(stale) : ''}
            <p class="lmc-hint">${stale ? '지금 토글을 새로 저장하면 옛 세트를 덮어써요.' : saved ? '저장된 세트가 있어요. 이 캐릭터 채팅을 열면 자동으로 적용되고, 세트가 없는 캐릭터로 옮기면 원래 토글로 돌아가요.' : '저장된 세트가 없어요. 지금 토글을 이 캐릭터용으로 저장해 두면 다음부터 자동으로 바뀌어요.'} 🔷 Argon·🔶 Carbon·🟣 Neon·⚪ Hydrogen·🎈 Helium 호환은 세트에 넣지 않고 모델을 따라가요.</p>
            <div class="lmc-btn-row">
                <button type="button" class="lmc-btn lmc-btn-lemon" data-save-char><i class="fa-solid fa-floppy-disk"></i> 지금 토글 저장</button>
                ${saved ? '<button type="button" class="lmc-btn lmc-btn-ghost" data-clear-char><i class="fa-solid fa-eraser"></i> 세트 지우기</button>' : ''}
                ${rec ? `<button type="button" class="lmc-btn lmc-btn-leaf" data-apply-rec title="${esc(recommendSummary(rec).join(' · '))}"><i class="fa-solid fa-wand-magic-sparkles"></i> 캐해 추천 적용</button>` : ''}
            </div>
        </section>`
        : '';
    const body = `
        ${healthHtml(healthCheck(), '토글 구성에 문제 없어요.')}
        <section class="lmc-sec">
            <h4>택1</h4>
            ${groupRows}
        </section>
        <section class="lmc-sec">
            <h4>선택 항목 <small>${optional.filter(o => o.enabled).length}개 켜짐</small></h4>
            <div class="lmc-opts">${optRows}</div>
        </section>
        ${charBlock}`;
    return popupFrame('레모나 토글', '바꾸면 Prompt Manager에도 바로 반영돼요', body, 'lmc-toggles');
}

export async function openToggles() {
    if (!requireActive()) return;
    const { Popup, POPUP_TYPE } = ctx();
    let popup;
    const render = () => {
        if (!popup?.content) return;
        const top = popup.content.scrollTop;
        popup.content.innerHTML = togglesHtml();
        popup.content.scrollTop = top;
    };
    popup = new Popup(togglesHtml(), POPUP_TYPE.TEXT, '', {
        wide: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        okButton: '닫기',
        onOpen: p => {
            p.content.addEventListener('change', async e => {
                const t = e.target;
                if (!t.dataset.opt) return;
                await setToggles({ [t.dataset.opt]: t.checked });
                render();
            });
            p.content.addEventListener('click', async e => {
                const seg = e.target.closest('[data-seg-group]');
                if (seg) {
                    await selectInGroup(seg.dataset.segGroup, seg.dataset.segId || null);
                } else if (e.target.closest('[data-migrate]')) {
                    await openMigrate();
                } else if (e.target.closest('[data-save-char]')) {
                    if (await guarded('toggles-save', saveTogglesForCharacter)) toast('success', '이 캐릭터용 토글 세트를 저장했어요.');
                } else if (e.target.closest('[data-clear-char]')) {
                    const back = await guarded('toggles-clear', clearTogglesForCharacter);
                    toast('info', back ? `저장된 토글 세트를 지우고 원래 토글로 되돌렸어요 (${back}개).` : '저장된 토글 세트를 지웠어요.');
                } else if (e.target.closest('[data-apply-rec]')) {
                    const n = await setToggles(recommendationChanges(loadProfile()?.recommend));
                    toast(n ? 'success' : 'info', n ? `토글 ${n}개를 바꿨어요.` : '이미 추천과 같아요.');
                } else return;
                render();
            });
        },
    });
    await popup.show();
    updateStatus();
}

// ================================================================ ban-check popup

/** Shows each rewritten sentence next to its original; resolves to the picked ones (null = cancelled). */
export async function reviewFixes(edits) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    const rows = edits
        .map(
            (e, i) => `
            <label class="lmc-fix">
                <span class="lmc-fix-head"><input type="checkbox" data-fix="${i}" checked /><span>${esc(e.why.join(' · '))}</span></span>
                <span class="lmc-fix-line is-before"><small>전</small><span>${esc(e.before)}</span></span>
                <span class="lmc-fix-line is-after"><small>후</small><span>${esc(e.after)}</span></span>
            </label>`,
        )
        .join('');
    let picked = new Set(edits.keys());
    const popup = new Popup(popupFrame('고친 문장 고르기', '체크한 문장만 바꿔요', `<div class="lmc-fixes">${rows}</div>`, 'lmc-review'), POPUP_TYPE.CONFIRM, '', {
        wide: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        okButton: '고른 문장 바꾸기',
        cancelButton: '취소',
        onOpen: p => {
            p.content.addEventListener('change', () => {
                picked = new Set([...p.content.querySelectorAll('[data-fix]:checked')].map(x => Number(x.dataset.fix)));
            });
        },
    });
    return (await popup.show()) === POPUP_RESULT.AFFIRMATIVE ? picked : null;
}

/** The words the checker leaves alone, in the drawer. */
function skipListHtml() {
    const list = Array.isArray(getSettings().bans_skip) ? getSettings().bans_skip : [];
    if (!list.length) return '<p class="lmc-hint">잘못 잡힌 단어는 답의 금지어 배지를 눌러 "넘어가기"로 뺄 수 있어요.</p>';
    return `<div class="lmc-list-head">넘어가는 단어 (누르면 다시 검사해요)</div><div class="lmc-skips">${list.map(w => `<button type="button" class="lmc-skip" data-unskip="${esc(w)}" aria-label="${esc(w)} 다시 검사하기">${esc(w)} <i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`).join('')}</div>`;
}

export async function openBanReport(mesId) {
    const m = ctx().chat?.[mesId];
    const scan = scanMessage(mesId);
    if (!m || !scan) return;
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    const FIX = POPUP_RESULT.CUSTOM1;
    const UNDO = POPUP_RESULT.CUSTOM2;
    const SKIP = POPUP_RESULT.CUSTOM3;
    let skipped = '';
    const rows = scan.issues.length
        ? scan.issues
              .map(i => {
                  let ctxHtml;
                  if (i.type === 'structure') {
                      ctxHtml = esc(i.text);
                  } else {
                      const from = Math.max(0, i.index - 22);
                      const to = Math.min(m.mes.length, i.index + i.length + 22);
                      const flat = s => esc(s.replace(/\s+/g, ' '));
                      ctxHtml = `${from > 0 ? '…' : ''}${flat(m.mes.slice(from, i.index))}<mark class="lmc-ban lmc-ban-${i.type}">${flat(m.mes.slice(i.index, i.index + i.length))}</mark>${flat(m.mes.slice(i.index + i.length, to))}${to < m.mes.length ? '…' : ''}`;
                  }
                  return `
                  <li class="lmc-issue lmc-issue-${i.type}">
                      <div class="lmc-issue-head"><span class="lmc-tag lmc-tag-${i.type}">${TYPE_LABEL[i.type]}</span><b>${esc(i.type === 'structure' ? i.word : i.text)}</b>${skippable(i) ? `<button type="button" class="lmc-skip-btn" data-skip="${esc(i.word)}" title="이 단어는 표시도 고치기도 안 해요">넘어가기</button>` : ''}${i.note ? `<small>${esc(i.note)}</small>` : ''}</div>
                      <div class="lmc-issue-ctx">${ctxHtml}</div>
                  </li>`;
              })
              .join('')
        : '';
    const fixable = fixableIssues(scan.issues).length;
    const counts = {};
    for (const i of scan.issues) counts[i.type] = (counts[i.type] ?? 0) + 1;
    const summary = Object.entries(counts)
        .map(([t, n]) => `<span class="lmc-tag lmc-tag-${t}">${TYPE_LABEL[t]} ${n}</span>`)
        .join('');
    const buttons = [];
    if (fixable) buttons.push({ text: `AI로 고치기 (${fixable})`, icon: 'fa-wand-magic-sparkles', result: FIX });
    if (undoText(m)) buttons.push({ text: '고치기 전으로', icon: 'fa-rotate-left', result: UNDO });
    const body = scan.issues.length
        ? `<div class="lmc-tags">${summary}</div>
           <ul class="lmc-issues">${rows}</ul>
           <p class="lmc-hint">기준은 지금 프리셋의 「🚫 금지단어」와 켜 둔 🌐 언어 · 🇺🇸🇯🇵🇨🇳 클리셰 토글이에요. 뻔한 표현은 한 답에 1개까지 괜찮아요. 소유 표현은 사물 얘기일 수도 있어서, 양자택일 질문 · 유저 말 되받기는 일부러 쓴 것일 수도 있어서 표시만 하고 고치지 않아요. 영어 · 일본어 · 중국어 답에서는 금지단어의 그 나라 말 표현도 찾아요.</p>`
        : '<div class="lmc-empty-big"><span class="lmc-slice" aria-hidden="true"></span><p>이 답은 깨끗해요!</p></div>';
    const result = await new Popup(popupFrame('금지어 검사', `#${mesId} 답변`, body, 'lmc-report'), POPUP_TYPE.TEXT, '', {
        wide: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        okButton: '닫기',
        customButtons: buttons,
        onOpen: p => {
            p.content.addEventListener('click', e => {
                const b = e.target.closest('[data-skip]');
                if (!b) return;
                skipped = b.dataset.skip;
                p.complete(SKIP);
            });
        },
    }).show();
    if (result === SKIP && skipped) {
        skipWord(skipped);
        saveSettings();
        decorateRecent(openBanReport);
        updateStatus();
        toast('info', `이제 "${skipped}"은(는) 넘어가요. 서랍 🚫 금지어 검수에서 되돌릴 수 있어요.`);
        await openBanReport(mesId);
    } else if (result === FIX) await fixMessage(mesId, { review: reviewFixes });
    else if (result === UNDO && (await undoFix(mesId))) toast('info', '고치기 전으로 되돌렸어요.');
}

export function lastReplyId() {
    const { chat } = ctx();
    for (let i = (chat?.length ?? 0) - 1; i >= 0; i--) if (chat[i] && !chat[i].is_user && !chat[i].is_system) return i;
    return -1;
}

// ================================================================ settings drawer

function settingsHtml() {
    const insight = card(
        '🧠',
        '캐릭터 해석',
        '말투 · 상황별 반응 · 다인 · 시뮬 · RPG',
        `${switchRow('lmc_insight_module', '캐해 기능 쓰기', '끄면 분석도, 캐해 넣기도, MVU 추적도 안 해요')}
        <p id="lmc_insight_off" class="lmc-off-note" style="display:none">캐해 기능이 꺼져 있어요. 프롬프트에 캐해를 넣지 않고 분석 버튼도 숨겨요. 저장해 둔 캐해는 지우지 않아요.</p>
        <div id="lmc_insight_body">
        <div class="lmc-btn-row">
            <button type="button" id="lmc_analyze" class="lmc-btn lmc-btn-lemon"><i class="fa-solid fa-wand-magic-sparkles"></i> <span>카드 분석</span></button>
            <button type="button" id="lmc_analyze_chat" class="lmc-btn lmc-btn-leaf"><i class="fa-solid fa-comments"></i> <span>채팅 반영 분석</span></button>
            <button type="button" id="lmc_edit" class="lmc-btn lmc-btn-ghost"><i class="fa-solid fa-pen-to-square"></i> 편집 열기</button>
        </div>
        <p id="lmc_long_hint" class="lmc-long-hint" style="display:none"></p>
        ${selectRow('lmc_passes', '분석 방식', '<option value="deep">제대로 (API 3번)</option><option value="quick">빠르게 (API 1번)</option>')}
        ${switchRow('lmc_insight_enabled', '답변 생성 때 넣기', '레모나에선 「👤 현실적·캐해」 바로 뒤')}
        ${switchRow('lmc_insight_think', '추론에 캐해 확인 줄', '기본 꺼짐. v8.0 추론이 이미 캐릭터를 짚어요')}
        ${switchRow('lmc_think_carbon_off', 'Carbon에선 확인 줄 빼기', '🔶 Carbon 호환은 짧게 생각하라고 해요')}
        ${numberRow('lmc_insight_depth', '다른 프리셋일 때 깊이', 0, 20, 1, '「레모나에서만」을 껐을 때만 써요')}
        <div class="lmc-subhead"><i class="fa-solid fa-users"></i> 다인봇 · 시뮬봇 · RPG봇</div>
        ${switchRow('lmc_cast_scene', '장면에 나온 인물만 자세히', '이름이 최근 메시지에 나온 인물만 넣고 나머지는 이름만')}
        ${numberRow('lmc_cast_scan', '장면 판단에 보는 메시지 수', 1, 20, 1, '최근 메시지부터')}
        <div class="lmc-subhead"><i class="fa-solid fa-comments"></i> 긴 채팅</div>
        ${switchRow('lmc_soft_long', '긴 채팅에선 카드 버전 옅게', '채팅 버전이 없을 때 깊은 동기만 넣고 말투·행동은 채팅을 따라요')}
        ${numberRow('lmc_long_chat', '긴 채팅 기준 (AI 답변 수)', 5, 500, 5, '이만큼 넘으면 옅게 넣어요')}
        ${numberRow('lmc_chat_budget', '채팅 반영 분석이 읽는 글자 수', 4000, 80000, 2000, '최근 메시지부터')}
        <div class="lmc-subhead"><i class="fa-solid fa-book-atlas"></i> 로어북</div>
        ${switchRow('lmc_lore_enabled', '로어북도 같이 분석', '캐릭터·채팅 로어북의 켜진 항목. 변수·상태창 항목은 빼요')}
        ${switchRow('lmc_lore_global', '전역 로어북도 넣기', '전역·페르소나 로어북까지 읽어요')}
        ${numberRow('lmc_lore_budget', '로어북 최대 글자 수', 2000, 60000, 1000, '넘치면 캐릭터 이름이 나오는 항목부터 넣어요')}
        </div>`,
        true,
    );
    const toggles = card(
        '🎛️',
        '토글 도우미',
        '택1 · 캐릭터별 세트',
        `<div class="lmc-btn-row"><button type="button" id="lmc_toggles" class="lmc-btn lmc-btn-lemon"><i class="fa-solid fa-sliders"></i> 토글 열기</button></div>
        <div id="lmc_stale"></div>
        ${switchRow('lmc_toggles_auto', '캐릭터별 세트 자동 적용', '세트가 없는 캐릭터는 원래 토글로 되돌려요')}
        ${switchRow('lmc_keep_reload', '같은 프리셋을 다시 불러와도 토글 유지', '연결 프로필을 바꿔도 내 토글이 그대로예요')}
        ${switchRow('lmc_model_auto', '모델 따라 🔷/🔶/🟣/⚪/🎈 자동 전환', 'Argon이면 🔷, Carbon이면 🔶, Neon이면 🟣, Hydrogen이면 ⚪, Helium이면 🎈만 켜요')}
        ${switchRow('lmc_model_other_off', '다른 모델이면 모델 토글 다 끄기', 'Claude, 3.8 Flash처럼 다른 모델이 분명할 때만')}
        <div class="lmc-subhead"><i class="fa-solid fa-brain"></i> 추론 단계 (Gemini 4)</div>
        ${switchRow('lmc_model_reasoning', '모델 따라 추론 단계도 바꾸기', '아래에서 모델마다 고른 단계로 바꿔요')}
        <div id="lmc_reasoning_picks">${MODEL_FAMILIES.map(f => selectRow(`lmc_reason_${f}`, `${MODEL_LABEL[f]}`, reasoningOptions(f), REASONING_DESC[f])).join('')}</div>
        ${switchRow('lmc_reasoning_send', '요청에 직접 넣기', 'OpenRouter · 사용자 지정(OpenAI 호환) 연결일 때 고른 단계를 요청에 넣어요. 직접 적은 추가 파라미터가 있으면 그게 우선이에요')}
        <p class="lmc-hint" id="lmc_reasoning_reach"></p>`,
    );
    const bans = card(
        '🚫',
        '금지어 검수',
        '형광펜 · 문제 문장만 고치기',
        `${switchRow('lmc_bans_enabled', '답마다 검사해서 배지 띄우기')}
        ${switchRow('lmc_bans_highlight', '본문에 형광펜')}
        ${switchRow('lmc_bans_auto', '새 답 자동 고치기', 'API 호출이 늘어요. 비교 창 없이 바로 바꾸고, 되돌릴 수 있어요')}
        <div class="lmc-legend"><span><i class="lmc-sw-ban"></i>금지어</span><span><i class="lmc-sw-res"></i>제한어</span><span><i class="lmc-sw-pos"></i>소유 표현</span></div>
        <div class="lmc-btn-row"><button type="button" id="lmc_bans_last" class="lmc-btn lmc-btn-ghost"><i class="fa-solid fa-magnifying-glass"></i> 마지막 답 검사</button></div>
        <div id="lmc_skip_list" class="lmc-list"></div>`,
    );
    const repeat = card(
        '🔁',
        '반복 끊기',
        '이 채팅의 버릇을 다음 답에서 피하기 <b id="lmc_repeat_count" class="lmc-ask-count" style="display:none"></b>',
        `${switchRow('lmc_repeat_enabled', '반복 표현 피하게 하기')}
        ${numberRow('lmc_repeat_window', '살펴볼 최근 답 수', 3, 20)}
        ${numberRow('lmc_repeat_min', '몇 번부터 반복으로', 2, 10)}
        <div id="lmc_repeat_list" class="lmc-list"></div>
        <div class="lmc-btn-row">
            <button type="button" id="lmc_habits_ai" class="lmc-btn lmc-btn-lemon"><i class="fa-solid fa-magnifying-glass-plus"></i> <span>AI로 버릇 찾기</span></button>
            <button type="button" id="lmc_habits_clear" class="lmc-btn lmc-btn-ghost"><i class="fa-solid fa-broom"></i> 목록 지우기</button>
        </div>`,
    );
    const mvu = card(
        '📊',
        'MVU 연동',
        '가면 균열 · 가치 기울기',
        `${switchRow('lmc_mvu', 'MVU 변수로 추적', '<code>stat_data.캐해</code>')}
        ${switchRow('lmc_mvu_rules', '변수 갱신 규칙 넣기')}
        ${switchRow('lmc_mvu_format', '변수 출력 형식도 넣기', 'MVU 카드가 아닐 때만 켜요')}
        ${numberRow('lmc_mvu_delta', '한 턴 최대 변화량', 1, 50)}`,
    );
    const api = card(
        '🔌',
        '보조 API',
        '분석 · 고치기 · 버릇 찾기용',
        `<p class="lmc-hint">연결 프로필을 고르면 본 채팅과 다른(싼) 모델로 돌릴 수 있어요.</p>
        ${selectRow('lmc_api_profile', '연결 프로필')}
        ${numberRow('lmc_api_tokens', '응답 길이 (토큰)', 0, 16000, 100, '0 = 자동 (8192, 생각하는 모델도 넉넉하게)')}
        ${selectRow('lmc_lang', '분석 결과 언어', '<option value="preset">프리셋 서술 언어에 맞춤</option><option value="ko">한국어</option><option value="en">영어</option><option value="card">카드와 같은 언어</option>')}`,
    );

    return `
    <div id="lmc_settings" class="extension_settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b class="lmc-drawer-title"><span class="lmc-slice lmc-slice-xs" aria-hidden="true"></span>레모나 도우미</b>
                <span id="lmc_head_state" class="lmc-head-state"></span>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="lmc-ui lmc-panel">
                    <div class="lmc-hero">
                        <span class="lmc-slice" aria-hidden="true"></span>
                        <div class="lmc-hero-text">
                            <div class="lmc-hero-title">레모나 도우미 <span class="lmc-pill">v${VERSION}</span></div>
                            <div class="lmc-hero-sub" id="lmc_mode_line"></div>
                        </div>
                        <button type="button" id="lmc_enabled" class="lmc-switch lmc-switch-lg lmc-switch-btn" role="switch" aria-checked="false" aria-label="레모나 도우미 전체 켜기·끄기" title="레모나 도우미 전체 켜기·끄기"><i aria-hidden="true"></i></button>
                    </div>
                    ${switchRow('lmc_lemona_only', '레모나 프리셋에서만 켜기', '다른 프리셋을 쓰면 알아서 쉬어요')}

                    <div id="lmc_sleep" class="lmc-sleep"></div>

                    <div id="lmc_body" class="lmc-body">
                        <div class="lmc-status">
                            <span class="lmc-stat"><small>캐릭터</small><b id="lmc_st_char"></b></span>
                            <span class="lmc-stat"><small>프리셋</small><b id="lmc_st_preset"></b></span>
                            <span class="lmc-stat"><small>캐해</small><b id="lmc_st_insight"></b></span>
                            <span class="lmc-stat"><small>MVU</small><b id="lmc_st_mvu"></b></span>
                        </div>
                        <div id="lmc_health"></div>
                        ${insight}${toggles}${bans}${repeat}${mvu}${api}
                        <p class="lmc-foot">슬래시 커맨드 <code>/lemona</code> analyze · edit · toggles · check · fix · habits · show · health · on · off</p>
                    </div>
                </div>
            </div>
        </div>
    </div>`;
}

function fillProfiles() {
    const s = getSettings();
    const $sel = $('#lmc_api_profile');
    const profiles = listProfiles();
    $sel.empty().append('<option value="">본 채팅과 같은 API</option>');
    for (const p of profiles) $sel.append($('<option></option>').val(p.id).text(p.name));
    if (s.api_profile && !profiles.some(p => p.id === s.api_profile)) $sel.append($('<option></option>').val(s.api_profile).text('(찾을 수 없는 프로필)'));
    $sel.val(s.api_profile);
}

/** Turns the extension on or off (or "Lemona only") and brings every surface in line. */
function setMasterSwitch(on) {
    $('#lmc_enabled').attr('aria-checked', String(on)).toggleClass('is-on', on);
}

export function setPower(patch) {
    Object.assign(getSettings(), patch);
    saveSettings();
    if ('enabled' in patch) setMasterSwitch(!!getSettings().enabled);
    if ('lemona_only' in patch) $('#lmc_lemona_only').prop('checked', !!getSettings().lemona_only);
    applyActiveState({ announce: true });
}

let lastActive = null;
/**
 * Re-applies everything that depends on being active: prompts, chat marks, menu items, panel.
 * With `announce`, tells the user when the state actually changed.
 */
export function applyActiveState({ announce = false } = {}) {
    const active = isActive();
    const changed = lastActive !== null && lastActive !== active;
    lastActive = active;
    refreshInjection();
    decorateRecent(openBanReport);
    updateMenu();
    updateStatus();
    if (announce && changed) {
        const reason = inactiveReason();
        if (active) toast('success', '레모나 도우미가 다시 일해요.', '🍋 레모나');
        else if (reason === 'off') toast('info', '레모나 도우미를 껐어요. 프롬프트에 아무것도 넣지 않고 검사도 쉬어요.', '🍋 레모나');
        else toast('info', '레모나 프리셋이 아니라서 레모나 도우미가 쉬어요.', '🍋 레모나');
    }
}

/** Cheap check for places that run often: re-applies only when active/inactive actually flipped. */
export function syncActiveState() {
    if (isActive() !== lastActive) applyActiveState({ announce: true });
}

function bindSettings() {
    const s = getSettings();
    const after = () => {
        saveSettings();
        refreshInjection();
        decorateRecent(openBanReport);
        updateStatus();
    };
    const check = (id, key) =>
        $(id)
            .prop('checked', !!s[key])
            .on('change', function () {
                s[key] = $(this).prop('checked');
                after();
            });
    const num = (id, key, lo, hi) =>
        $(id)
            .val(s[key])
            .on('change', function () {
                const n = Number($(this).val());
                s[key] = Number.isFinite(n) ? clamp(Math.round(n), lo, hi) : defaultSettings[key];
                $(this).val(s[key]);
                after();
            });
    const sel = (id, key) =>
        $(id)
            .val(s[key])
            .on('change', function () {
                s[key] = String($(this).val() ?? '');
                after();
            });

    // A plain button, not a checkbox: nothing in SillyTavern's or a theme's checkbox styling can swallow the tap
    setMasterSwitch(!!s.enabled);
    $('#lmc_enabled').on('click', e => {
        e.preventDefault();
        e.stopPropagation();
        setPower({ enabled: !getSettings().enabled });
    });
    $('#lmc_lemona_only')
        .prop('checked', !!s.lemona_only)
        .on('change', function () {
            setPower({ lemona_only: $(this).prop('checked') });
        });

    check('#lmc_insight_enabled', 'insight_enabled');
    $('#lmc_insight_module')
        .prop('checked', !!s.insight_module)
        .on('change', function () {
            s.insight_module = $(this).prop('checked');
            saveSettings();
            toast('info', s.insight_module ? '캐해 기능을 켰어요.' : '캐해 기능을 껐어요. 다음 답변부터 캐해가 들어가지 않아요.', '🍋 레모나');
            applyActiveState();
        });
    check('#lmc_insight_think', 'insight_think_line');
    check('#lmc_think_carbon_off', 'insight_think_carbon_off');
    num('#lmc_insight_depth', 'insight_fallback_depth', 0, 20);
    check('#lmc_toggles_auto', 'toggles_auto_apply');
    check('#lmc_keep_reload', 'toggles_keep_on_reload');
    check('#lmc_lore_enabled', 'lore_enabled');
    check('#lmc_soft_long', 'insight_soft_long');
    check('#lmc_cast_scene', 'cast_scene_only');
    num('#lmc_cast_scan', 'cast_scan_messages', 1, 20);
    num('#lmc_long_chat', 'insight_long_chat', 5, 500);
    num('#lmc_chat_budget', 'chat_budget', 4000, 80000);
    check('#lmc_lore_global', 'lore_include_global');
    num('#lmc_lore_budget', 'lore_budget', 2000, 60000);
    for (const [id, key] of [['#lmc_model_auto', 'model_auto_toggle'], ['#lmc_model_other_off', 'model_other_off'], ['#lmc_model_reasoning', 'model_auto_reasoning'], ['#lmc_reasoning_send', 'model_reasoning_send']]) {
        $(id)
            .prop('checked', !!s[key])
            .on('change', async function () {
                s[key] = $(this).prop('checked');
                saveSettings();
                if (s.model_auto_toggle) await syncModelToggles({ force: true });
                updateStatus();
            });
    }
    // v2.2: one thinking level per Gemini 4 model
    for (const f of MODEL_FAMILIES) {
        $(`#lmc_reason_${f}`)
            .val(reasoningPick(f, s))
            .on('change', async function () {
                s.model_reasoning = { ...(s.model_reasoning ?? {}), [f]: String($(this).val() ?? '') };
                saveSettings();
                if (s.model_auto_toggle && s.model_auto_reasoning) await syncModelToggles({ force: true });
                updateStatus();
            });
    }
    check('#lmc_bans_enabled', 'bans_enabled');
    check('#lmc_bans_highlight', 'bans_highlight');
    check('#lmc_bans_auto', 'bans_auto_fix');
    check('#lmc_repeat_enabled', 'repeat_enabled');
    num('#lmc_repeat_window', 'repeat_window', 3, 20);
    num('#lmc_repeat_min', 'repeat_min_count', 2, 10);
    check('#lmc_mvu', 'mvu_enabled');
    check('#lmc_mvu_rules', 'mvu_inject_rules');
    check('#lmc_mvu_format', 'mvu_inject_format');
    num('#lmc_mvu_delta', 'mvu_max_delta', 1, 50);
    num('#lmc_api_tokens', 'api_max_tokens', 0, 16000);
    sel('#lmc_lang', 'output_language');
    sel('#lmc_passes', 'insight_passes');
    fillProfiles();
    sel('#lmc_api_profile', 'api_profile');
    $('#lmc_settings .inline-drawer-toggle').on('click', () => {
        fillProfiles();
        updateStatus();
    });

    $('#lmc_sleep').on('click', '[data-lmc-act]', function () {
        const act = $(this).data('lmc-act');
        if (act === 'turn-on') setPower({ enabled: true });
        else if (act === 'everywhere') setPower({ lemona_only: false });
    });
    $('#lmc_analyze').on('click', () => runAnalysis());
    $('#lmc_analyze_chat').on('click', () => runChatAnalysis());
    $('#lmc_edit').on('click', () => openEditor());
    $('#lmc_toggles').on('click', () => openToggles());
    $('#lmc_stale').on('click', '[data-migrate]', () => openMigrate());
    $('#lmc_skip_list').on('click', '[data-unskip]', function () {
        unskipWord(String($(this).attr('data-unskip')));
        after();
    });
    $('#lmc_bans_last').on('click', () => {
        const id = lastReplyId();
        if (id < 0) return toast('info', '검사할 AI 답변이 없어요.');
        openBanReport(id);
    });
    $('#lmc_habits_ai').on('click', async () => {
        if (!requireActive()) return;
        await analyzeHabits();
        refreshInjection();
    });
    $('#lmc_habits_clear').on('click', () => {
        state.habitsDropped = 0;
        setHabits([]);
        refreshInjection();
    });
    $('#lmc_repeat_list').on('click', '[data-del-habit]', function () {
        const list = getHabits();
        list.splice(Number($(this).data('del-habit')), 1);
        setHabits(list);
        refreshInjection();
    });
    $('#lmc_repeat_list').on('click', '[data-pick]', function () {
        const [where, i] = String($(this).attr('data-row')).split(':');
        const item = shownRepeats[where]?.[Number(i)];
        if (!item) return;
        decideRepeat(item, String($(this).attr('data-pick')));
        refreshInjection();
        updateStatus();
    });
    $('#lmc_repeat_list').on('click', '[data-undecide]', function () {
        const r = traitRecords().filter(x => x.pick)[Number($(this).attr('data-undecide'))];
        if (!r) return;
        undecide(r.kind, r.key);
        refreshInjection();
        updateStatus();
    });
    $('#lmc_repeat_list').on('click', '[data-check-traits]', async () => {
        if (!requireActive()) return;
        await checkTraits();
        refreshInjection();
        updateStatus();
    });
}

// ---------------------------------------------------------------- repeat list

const REPEAT_TAG = { opening: '첫 문장', closing: '끝 문장', question: '끝맺음', move: '비슷한 버릇', habit: 'AI 버릇' };
let shownRepeats = { ask: [], avoid: [] }; // the rows on screen, so a button press finds its item

/** v2.6: a repeat the card may explain, with where it is written and the two answers. */
function askRow(r, i) {
    const quote = r.trait?.quote ? `${r.trait.quote.slice(0, 90)}${r.trait.quote.length > 90 ? '…' : ''}` : '';
    const from = r.trait ? `<small><b>${esc(["카드", "캐해"].includes(r.trait.source) ? r.trait.source : `카드 ${r.trait.source}`)}</b> ${quote ? `“${esc(quote)}”` : '같은 말이 있어요'}</small>` : '';
    const ai = r.ai ? `<small><b>AI 확인</b> ${r.ai === 'trait' ? '캐릭터 특성' : '글버릇'}${r.why ? ` · ${esc(r.why)}` : ''}</small>` : '';
    return `
    <div class="lmc-item lmc-ask">
        <div class="lmc-ask-top"><span class="lmc-tag${r.kind === 'habit' ? ' lmc-tag-ai' : ''}">${REPEAT_TAG[r.kind] ?? `${r.count}회`}</span><span class="lmc-item-text">${esc(r.kind === 'habit' ? r.habit : r.phrase)}${from}${ai}</span></div>
        <div class="lmc-ask-btns">
            <button type="button" class="lmc-btn lmc-btn-ghost" data-pick="keep" data-row="ask:${i}">특성이니 두기</button>
            <button type="button" class="lmc-btn lmc-btn-ghost" data-pick="avoid" data-row="ask:${i}">반복으로 보고 피하기</button>
        </div>
    </div>`;
}

function avoidRow(r, i) {
    if (r.kind === 'habit') {
        return `<div class="lmc-item"><span class="lmc-tag lmc-tag-ai">AI 버릇</span><span class="lmc-item-text">${esc(r.habit)}${r.example ? `<small>“${esc(r.example)}”</small>` : ''}</span><button type="button" class="lmc-icon-btn" title="지우기" aria-label="이 버릇 지우기" data-del-habit="${r.index}"><i class="fa-solid fa-xmark"></i></button></div>`;
    }
    const keep = r.key ? `<button type="button" class="lmc-icon-btn" title="캐릭터 특성이니 두기" aria-label="캐릭터 특성이니 두기" data-pick="keep" data-row="avoid:${i}"><i class="fa-solid fa-xmark"></i></button>` : '';
    return `<div class="lmc-item"><span class="lmc-tag">${REPEAT_TAG[r.kind] ?? `${r.count}회`}</span><span class="lmc-item-text">${esc(r.phrase)}${r.kind === 'move' ? `<small>최근 답 ${r.count}개에 나왔어요</small>` : ''}</span>${keep}</div>`;
}

function renderRepeats(cur) {
    const on = !!getSettings().repeat_enabled;
    if (cur) pruneHabits();
    const found = on && cur ? reviewRepeats() : { avoid: [], ask: [] };
    const habits = cur ? reviewHabits() : { send: [], ask: [] };
    const ask = [...found.ask, ...habits.ask];
    const avoid = [...habits.send, ...found.avoid];
    shownRepeats = { ask, avoid };
    const decided = cur ? traitRecords().filter(r => r.pick) : [];
    const idle = breakerIdle();
    const open = !!$('#lmc_repeat_list details').prop('open');
    const html = [];
    if (ask.length) {
        html.push(`<div class="lmc-list-head">캐릭터 특성일까요? 골라 주세요</div><p class="lmc-hint">카드 때문에 나올 수밖에 없는 말일 수 있어요. 고르기 전에는 피하게 하지 않아요.</p>${ask.map(askRow).join('')}`);
    }
    if (avoid.length) {
        const note = idle === 'off' ? '「반복 표현 피하게 하기」를 켜야 AI에게 알려요.' : idle === 'preset' ? '프리셋의 「🧹 반복 끊기」가 켜져 있는 동안은 보내지 않아요.' : '';
        html.push(`<div class="lmc-list-head">다음 답에서 피할 것</div>${note ? `<p class="lmc-hint">${note}</p>` : ''}${avoid.map(avoidRow).join('')}`);
    }
    if (found.ask.length || found.avoid.some(r => r.key && !r.picked)) {
        const busy = state.busy.has('traits');
        html.push(`<div class="lmc-btn-row"><button type="button" class="lmc-btn lmc-btn-leaf${busy ? ' is-busy' : ''}" data-check-traits${busy ? ' disabled' : ''}><i class="fa-solid fa-user-check"></i> ${busy ? '확인 중…' : '특성인지 AI로 한 번 더 확인'}</button></div>`);
    }
    if (!html.length) html.push(`<p class="lmc-empty">${ctx().groupId ? '그룹에서는 답할 차례인 멤버의 답끼리만 비교해요. 1:1 채팅에서 고른 것도 그대로 지켜요.' : on ? '지금은 피할 반복이 없어요.' : '꺼져 있어요. 켜면 최근 답에서 반복을 찾아요.'}</p>`);
    if (state.habitsDropped) html.push(`<p class="lmc-hint">최근 답에 더는 안 보여서 AI 버릇 ${state.habitsDropped}개를 뺐어요.</p>`);
    if (decided.length) {
        const rows = decided.map((r, i) => `<div class="lmc-item"><span class="lmc-tag${r.pick === 'keep' ? ' lmc-tag-ai' : ''}">${r.pick === 'keep' ? '특성' : '반복'}</span><span class="lmc-item-text">${esc(r.label)}</span><button type="button" class="lmc-icon-btn" title="고른 것 되돌리기" aria-label="고른 것 되돌리기" data-undecide="${i}"><i class="fa-solid fa-rotate-left"></i></button></div>`);
        html.push(`<details class="lmc-decided"${open ? ' open' : ''}><summary>이 캐릭터에서 고른 것 ${decided.length}개</summary>${rows.join('')}</details>`);
    }
    $('#lmc_repeat_list').html(html.join(''));
    $('#lmc_repeat_count').text(`고를 것 ${ask.length}`).toggle(ask.length > 0);
}

function sleepHtml(reason) {
    if (reason === 'off') {
        return `
        <span class="lmc-slice lmc-slice-dim" aria-hidden="true"></span>
        <div class="lmc-sleep-text"><b>꺼져 있어요</b><small>프롬프트에 아무것도 넣지 않고, 답 검사도 하지 않아요.</small></div>
        <button type="button" class="lmc-btn lmc-btn-lemon" data-lmc-act="turn-on"><i class="fa-solid fa-power-off"></i> 켜기</button>`;
    }
    return `
    <span class="lmc-slice lmc-slice-dim" aria-hidden="true"></span>
    <div class="lmc-sleep-text"><b>쉬는 중이에요</b><small>지금 프리셋이 레모나가 아니에요. 레모나로 바꾸면 알아서 다시 일해요.</small></div>
    <button type="button" class="lmc-btn lmc-btn-ghost" data-lmc-act="everywhere">다른 프리셋에서도 켜기</button>`;
}

export function updateStatus() {
    if (!$('#lmc_settings').length) return;
    const s = getSettings();
    const reason = inactiveReason();
    const active = reason === null;
    const lemona = detectLemona();
    const cur = currentCharacter();

    $('#lmc_head_state')
        .text(active ? '켜짐' : reason === 'off' ? '꺼짐' : '쉬는 중')
        .attr('data-state', active ? 'on' : reason === 'off' ? 'off' : 'rest');
    $('#lmc_mode_line').text(active ? (lemona ? '레모나 프리셋에서 일하는 중' : '다른 프리셋에서 일반 모드로 일하는 중') : reason === 'off' ? '꺼져 있어요' : '레모나 프리셋이 아니라 쉬는 중');
    $('#lmc_settings .lmc-panel').attr('data-active', String(active));
    setMasterSwitch(!!s.enabled);
    $('#lmc_lemona_only').prop('checked', !!s.lemona_only);
    $('#lmc_sleep').html(active ? '' : sleepHtml(reason)).toggle(!active);
    $('#lmc_body').toggle(active);
    if (!active) return;

    const setStat = (id, text, tone) => $(id).text(text).attr('data-tone', tone);
    const group = !!ctx().groupId;
    setStat('#lmc_st_char', cur ? cur.char.name : group ? '그룹' : '없음', cur || group ? 'ok' : 'none');
    $('#lmc_st_char').attr('title', cur ? cur.char.name : '');
    const moduleOn = !!s.insight_module;
    $('#lmc_insight_body').toggle(moduleOn);
    $('#lmc_insight_off').toggle(!moduleOn);
    $('#lmc_insight_module').prop('checked', moduleOn);
    setStat('#lmc_st_preset', lemona ? '레모나' : '다른 프리셋', lemona ? 'ok' : 'warn');
    $('#lmc_reasoning_picks, #lmc_reasoning_send').closest('#lmc_reasoning_picks, .lmc-srow').toggleClass('lmc-dim', !s.model_auto_reasoning);
    $('#lmc_reasoning_reach').text(reasoningReachText()).toggle(!!s.model_auto_reasoning && !!reasoningReachText());
    const chatVer = cur ? loadChatProfile() : null;
    const profile = cur ? loadProfile() : null;
    const long = !chatVer && profile && isLongChatOnCard({ source: 'card' }, s);
    const shown = chatVer ?? profile;
    const kindTag = shown && shown.kind !== 'single' ? ` · ${KIND_SHORT[shown.kind]}` : '';
    const insightText = !cur ? (group ? '멤버마다' : '-') : (chatVer ? '채팅 버전' : profile ? (long && s.insight_soft_long ? '카드 · 옅게' : '카드 버전') : '아직') + kindTag;
    if (moduleOn) setStat('#lmc_st_insight', insightText, !cur ? 'none' : chatVer || (profile && !long) ? 'ok' : 'warn');
    else setStat('#lmc_st_insight', '안 씀', 'none');
    $('#lmc_long_hint')
        .text(long ? `이 채팅은 AI 답변이 ${storyLength()}개예요. 캐릭터가 카드와 달라졌다면 「채팅 반영 분석」으로 지금 모습을 잡아 주세요.` : '')
        .toggle(!!long && moduleOn);
    setStat('#lmc_st_mvu', state.mvu ? '감지됨' : '없음', state.mvu ? 'ok' : 'none');

    $('#lmc_health').html(healthHtml(healthCheck().filter(h => h.level === 'warn')));
    const stale = cur ? staleSet() : null;
    $('#lmc_stale').html(stale ? staleHtml(stale) : '');
    $('#lmc_skip_list').html(skipListHtml());
    const busyBtn = (id, key, idle, busy) => {
        const $b = $(id);
        $b.prop('disabled', state.busy.has(key)).toggleClass('is-busy', state.busy.has(key));
        $b.find('span').text(state.busy.has(key) ? busy : idle);
    };
    busyBtn('#lmc_analyze', 'analyze', '카드 분석', '분석 중…');
    busyBtn('#lmc_analyze_chat', 'analyze', '채팅 반영 분석', '분석 중…');
    busyBtn('#lmc_habits_ai', 'habits', 'AI로 버릇 찾기', '찾는 중…');

    renderRepeats(cur);
}

export function mountSettings() {
    $('#extensions_settings2').append(settingsHtml());
    bindSettings();
    lastActive = isActive();
    updateStatus();
}

// ================================================================ wand menu

const MENU_FEATURES = ['lmc_menu_analyze', 'lmc_menu_edit', 'lmc_menu_toggles', 'lmc_menu_check'];

function updateMenu() {
    const active = isActive();
    for (const id of MENU_FEATURES) $(`#${id}`).toggle(active);
    const insight = active && !!getSettings().insight_module;
    $('#lmc_menu_analyze, #lmc_menu_edit').toggle(insight);
    const on = !!getSettings().enabled;
    $('#lmc_menu_power span').text(on ? '레모나 도우미 끄기' : '레모나 도우미 켜기');
}

export function addMenuButtons() {
    const $menu = $('#extensionsMenu');
    if (!$menu.length) return;
    const item = (id, icon, label, fn) =>
        $(`<div id="${id}" class="list-group-item flex-container flexGap5 interactable" tabindex="0"><div class="fa-solid ${icon} extensionsMenuExtensionButton"></div><span>${label}</span></div>`).on('click', fn);
    $menu.append(item('lmc_menu_analyze', 'fa-masks-theater', '캐해 분석', () => runAnalysis()));
    $menu.append(item('lmc_menu_edit', 'fa-pen-to-square', '캐해 편집', () => openEditor()));
    $menu.append(item('lmc_menu_toggles', 'fa-sliders', '레모나 토글', () => openToggles()));
    $menu.append(
        item('lmc_menu_check', 'fa-ban', '마지막 답변 금지어 검사', () => {
            const id = lastReplyId();
            if (id >= 0) openBanReport(id);
        }),
    );
    $menu.append(item('lmc_menu_power', 'fa-lemon', '레모나 도우미 끄기', () => setPower({ enabled: !getSettings().enabled })));
    updateMenu();
}

export { applyCharacterToggles, decorateRecent };
