import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { showResponsivePage } from '../src/ui/shell.js';
import { installGlobals } from './helpers/globals.mjs';

const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles/foundation.css', import.meta.url), 'utf8');
const shellCss = readFileSync(new URL('../styles/shell.css', import.meta.url), 'utf8');
const homeCss = readFileSync(new URL('../styles/home.css', import.meta.url), 'utf8');
const aiCss = readFileSync(new URL('../styles/ai.css', import.meta.url), 'utf8');
const toolsCss = readFileSync(new URL('../styles/tools.css', import.meta.url), 'utf8');

test('the replacement field is labelled and linked to its mode-specific hint', () => {
    assert.match(markup, /<label[^>]*id="blai-modal-sub-rep-label"[^>]*for="blai-modal-sub-rep"/u);
    assert.match(markup, /<textarea[^>]*id="blai-modal-sub-rep"[^>]*aria-describedby="blai-modal-sub-rep-hint"/u);
    assert.match(markup, /id="blai-modal-sub-rep-hint"[^>]*aria-live="polite"/u);
    assert.doesNotMatch(markup, /留空则只使用规则集提示词/u);
});

test('desktop and mobile share compact titles and a single save action inside Rules', t => {
    const pages = [['overview', '规则'], ['ai', 'AI'], ['clean', '净化'], ['tools', '设置']];
    const buttons = [...markup.matchAll(/data-page-target="(\w+)"><svg[^>]*>.*?<\/svg><span>([^<]+)<\/span>/gu)];
    assert.deepEqual(buttons.map(([, key, text]) => [key, text]), [...pages, ...pages]);
    assert.match(markup, /id="blai-responsive-title"[^>]*>规则<\/strong>/u);
    const fields = {};
    t.after(installGlobals({ $: () => ({
        length: 1,
        find: selector => ({
            each() {},
            text(value) { fields[selector] = value; },
            prop(name, value) { fields[selector + '.' + name] = value; },
        }),
    }) }));
    for (const [key, text] of [...pages, pages[0]]) {
        showResponsivePage(key);
        assert.equal(fields['[data-title], #blai-responsive-title'], text);
    }
    const overview = markup.slice(markup.indexOf('data-page="overview"'), markup.indexOf('data-page="ai"'));
    assert.equal(markup.match(/id="blai-preset-save"/gu)?.length, 1);
    assert.match(overview, /blai-preset-bar[\s\S]*id="blai-preset-save-state"[\s\S]*id="blai-preset-save"[^>]*>.*保存规则集<\/button>/u);
    assert.doesNotMatch(markup, /blai-responsive-description/u);
    const tour = readFileSync(new URL('../src/ui/tour.js', import.meta.url), 'utf8');
    assert.doesNotMatch(tour, /首页|工具页/u);
});

const aiPage = markup.slice(markup.indexOf('data-page="ai"'), markup.indexOf('data-page="clean"'));

test('the rules toolbar labels enabled counts separately from AI readiness and local inspection', () => {
    assert.match(markup, /id="blai-ai-rule-count">0<\/b> 个 AI 项已开启/u);
    assert.match(markup, /<button [^>]*id="blai-check-ai-rules"[^>]*>检查最近回复<\/button>/u);
    assert.doesNotMatch(markup, /AI 启用中/u);
});

test('local rule updates have a collapsed summary and two explicit actions', () => {
    const details = markup.match(/<details id="blai-builtin-update"[^>]*hidden>[\s\S]*?<\/details>/u)?.[0];
    assert.match(details, /<summary id="blai-builtin-summary">/u);
    assert.match(details, /id="blai-builtin-backup-update">另存当前配置并更新/u);
    assert.match(details, /id="blai-builtin-restore">恢复推荐配置/u);
});

test('API presets have one toolbar above the AI columns with a named save action and separate live state', () => {
    const bar = aiPage.match(/<section [^>]*aria-labelledby="blai-ai-api-preset-title">([\s\S]*?)<\/section>/u)?.[1];
    assert.ok(bar && aiPage.indexOf(bar) < aiPage.indexOf('blai-ai-connection-title'));
    assert.deepEqual([...bar.matchAll(/<button [^>]*id="blai-ai-api-preset-(\w+)"/gu)].map(match => match[1]),
        ['new', 'edit', 'delete', 'save']);
    assert.match(bar, /id="blai-ai-api-preset-state"[^>]*role="status"/u);
    assert.match(bar, /id="blai-ai-api-preset-save"[^>]*>[\s\S]*保存预设<\/button>/u);
    assert.doesNotMatch(bar, /<label[^>]*>(?:(?!<\/label>)[\s\S])*<button/u);
});

const modals = [
    { id: 'blai-ai-generation-modal', card: 'blai-ai-generation-modal-card', title: 'blai-ai-generation-modal-title' },
    { id: 'blai-rule-edit-modal', card: 'blai-edit-modal-card', title: 'blai-edit-modal-title' },
    { id: 'blai-risk-confirm-modal', card: 'blai-risk-confirm-card', title: 'blai-risk-confirm-title' },
    { id: 'blai-risk-info-modal', card: 'blai-risk-info-card', title: 'blai-risk-info-title' },
    { id: 'blai-ai-prompt-modal', card: 'blai-ai-prompt-modal-card', title: 'blai-ai-prompt-modal-title' },
    { id: 'blai-rule-transfer-modal', card: 'blai-transfer-content', title: 'blai-transfer-title' },
    { id: 'blai-preset-import-choice-modal', card: 'blai-import-choice-card', title: 'blai-import-choice-title' },
    { id: 'blai-rule-search-modal', card: 'blai-rule-search-card', title: 'blai-rule-search-title' },
    { id: 'blai-scope-tag-editor-modal', card: 'blai-scope-tag-editor-card', title: 'blai-scope-tag-editor-title' },
    { id: 'blai-diff-modal', card: 'blai-diff-modal-card', title: 'blai-diff-modal-title' },
    { id: 'blai-diff-related-modal', card: 'blai-diff-related-card', title: 'blai-diff-related-title' },
    { id: 'blai-subrule-edit-modal', card: 'blai-subrule-modal-card', title: 'blai-subrule-modal-title' },
];

function readCardTag(card) {
    const match = markup.match(new RegExp(`<div[^>]*class="[^"]*${card}[^"]*"[^>]*>`));
    assert.ok(match, `missing modal card ${card}`);
    return match[0];
}

test('ruleset instructions start open with a compact editor and an independent fullscreen action', () => {
    assert.match(markup, /id="blai-ai-prompt-toggle"[^>]*aria-controls="blai-ai-prompt"[^>]*aria-expanded="true"/u);
    assert.match(markup, /id="blai-ai-prompt"[^>]*rows="3"[^>]*aria-labelledby="blai-ai-prompt-title"/u);
    assert.match(markup, /id="blai-ai-prompt-expand"[^>]*>.*全屏编辑/u);
});

test('advanced request overrides start collapsed', () => {
    const advanced = aiPage.match(/<details id="blai-ai-request-options" class="blai-ai-request-options">([\s\S]*?)<\/details>/u)[1];
    assert.match(advanced, /<summary[^>]*>[\s\S]*高级请求参数[\s\S]*blai-ai-request-options-state/u);
    for (const id of ['blai-ai-additional-parameters', 'blai-ai-excluded-parameters', 'blai-ai-request-options-error']) {
        assert.ok(advanced.includes('id="' + id + '"'), id);
    }
    assert.doesNotMatch(advanced, /type="number"/u);
});

test('AI controls stay in the page on phones and share the settings cards and switches', () => {
    assert.deepEqual([...aiPage.matchAll(/<h2 id="blai-ai-([\w-]+)-title"/gu)].map(match => match[1]),
        ['api-preset', 'connection', 'rewrite', 'generation', 'request']);
    for (const id of ['enabled', 'auto-trigger-enabled', 'streaming-enabled']) {
        const input = aiPage.slice(aiPage.indexOf('id="blai-ai-' + id + '"'));
        assert.match(input, /^[^>]*>\s*<span class="blai-switch-track"/u);
    }
    assert.match(css, /:is\(\.blai-tools-section, \.blai-clean-section, \.blai-ai-section, \.blai-home-section\)/u);
    assert.match(aiPage, /<header[^>]*>\s*<h2 id="blai-ai-connection-title">API 连接<\/h2>[\s\S]*?id="blai-ai-connection-status"[^>]*role="status"/u);
    assert.match(aiPage, /id="blai-ai-generation-open"[^>]*aria-controls="blai-ai-generation-modal"[^>]*>[\s\S]*?参数说明/u);
    assert.match(markup, /<dl id="blai-ai-generation-modal-body"[^>]*tabindex="0"/u);
    const events = readFileSync(new URL('../src/aiRewrite/settingsEvents.js', import.meta.url), 'utf8');
    assert.doesNotMatch(events, /syncAiResponsiveLayout|aiMobileLayoutMedia|\.appendTo\('#blai-ai-generation-modal-body'\)/u);
    assert.doesNotMatch(aiCss, /\.blai-ai-secondary-column\s*\{[^}]*display:\s*none/u);
});

test('AI fields avoid the legacy mobile select width cap and keep a dropdown indicator', () => {
    assert.doesNotMatch(aiPage, /class="[^"]*\bblai-(?:select-box|input|textarea)\b/u);
    assert.match(aiCss, /\.blai-ai-settings select\s*\{[^}]*appearance:\s*auto/u);
});

test('all generation and request fields explain their effect on hover and focus', () => {
    const section = aiPage.slice(aiPage.indexOf('id="blai-ai-generation-section"'));
    const hints = new Map();
    for (const [, attributes, content] of section.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gu)) {
        const field = content.match(/<input type="number" id="blai-ai-([^"]+)"/u)?.[1];
        if (!field) continue;
        const hint = attributes.match(/title="([^"]+)"/u)?.[1];
        assert.ok(hint?.trim(), field);
        hints.set(field, hint);
    }
    assert.equal(hints.size, 11);
    assert.match(hints.get('max-tokens'), /0.*默认/u);
    assert.match(hints.get('max-retries'), /0.*深度清理.*不自动恢复/u);
    assert.match(hints.get('max-items'), /目标.*按 AI 设置/u);
    assert.match(hints.get('max-context'), /普通改写.*字符/u);
    assert.match(aiCss, /\.blai-ai-control\[title\]:focus-within::after\s*\{[^}]*content:\s*attr\(title\)/u);
});

test('Difference keeps the approved detail viewer structure and direct display controls', () => {
    const modal = markup.slice(markup.indexOf('id="blai-diff-modal"'), markup.indexOf('id="blai-diff-related-modal"'));
    assert.match(modal, /class="blai-diff-title-text">改动明细<\/span>/u);
    assert.match(modal, /class="blai-diff-readonly-tag">只读对比<\/span>/u);
    assert.match(modal, /aria-label="改动明细来源筛选"/u);
    for (const source of ['program', 'ai', 'manual']) {
        assert.match(modal, new RegExp(`data-blai-diff-filter-source="${source}"[^>]*aria-pressed="false"`, 'u'));
    }
    for (const mode of ['sentence', 'snippet', 'full']) {
        assert.match(modal, new RegExp(`data-blai-diff-mode="${mode}"[^>]*aria-pressed="${mode === 'snippet'}"`, 'u'));
    }
    assert.match(modal, /id="blai-diff-nav-summary"/u);
    assert.match(modal, /id="blai-diff-only-matches"[^>]*checked/u);
    assert.doesNotMatch(modal, /净化前文透视|blai-diff-filter-panel|blai-diff-filter-toggle|blai-diff-mode-text/u);
    assert.doesNotMatch(markup, /前文透视/u);
});
test('every modal card declares an accessible labelled dialog', () => {
    assert.equal((markup.match(/role="dialog"/gu) || []).length, modals.length + 3);
    for (const { id, card, title } of modals) {
        assert.match(markup, new RegExp(`id="${id}"`), `missing ${id}`);
        const tag = readCardTag(card);
        assert.match(tag, /role="dialog"/u, `${card} is missing role`);
        assert.match(tag, /aria-modal="true"/u, `${card} is missing aria-modal`);
        assert.match(tag, new RegExp(`aria-labelledby="${title}"`), `${card} is missing aria-labelledby`);
        assert.match(markup, new RegExp(`id="${title}"`), `missing title ${title}`);
    }
});

test('deep clean uses the shared workspace header and theme switch', () => {
    const workspace = markup.split('id="blai-deep-clean-workspace"')[1].split('id="blai-deep-clean-content"')[0];
    assert.match(workspace, /blai-global-header/u);
    assert.match(workspace, /blai-theme-button/u);
    assert.match(workspace, /id="blai-deep-clean-tour-help"/u);
    assert.match(css, /\.blai-deep-clean-panel/u);
});

test('diagnostics reuses the app header, theme and responsive section surfaces', () => {
    const workspace = markup.split('id="blai-diagnostics-workspace"')[1].split('id="blai-diagnostics-workspace-content"')[0];
    assert.match(workspace, /blai-global-header/u);
    assert.match(workspace, /blai-theme-button/u);
    assert.match(workspace, /id="blai-diagnostics-help"[^>]*aria-label="诊断说明"/u);
    assert.match(workspace, /id="blai-diagnostics-workspace-title"[^>]*>诊断中心</u);
    assert.match(css, /\.blai-diagnostics-panel\s*\{[^}]*var\(--blai-panel-line\)/u);
    const diagnostics = readFileSync(new URL('../styles/diagnostics.css', import.meta.url), 'utf8');
    assert.match(diagnostics, /\.blai-diagnostics-log\s*\{[^}]*grid-column:\s*1 \/ -1/u);
    assert.match(diagnostics, /@container blai-diagnostics [^{]*\{\s*[^{}]*\.blai-diagnostics-page\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/u);
    assert.doesNotMatch(diagnostics, /#[a-f0-9]{3,8}\b/iu);
});

test('full workspaces are labelled modal dialogs with a programmatic focus target', () => {
    for (const id of ['blai-purifier-popup', 'blai-deep-clean-workspace', 'blai-diagnostics-workspace']) {
        const tag = markup.match(new RegExp(`<(?:div|section) id="${id}"[^>]*>`));
        assert.ok(tag, `missing ${id}`);
        assert.match(tag[0], /role="dialog"/u);
        assert.match(tag[0], /aria-modal="true"/u);
        assert.match(tag[0], /tabindex="-1"/u);
        assert.match(tag[0], /aria-labelledby="[^"]+"/u);
    }
});

test('icon-only modal controls expose an accessible name', () => {
    const editClose = markup.match(/<button id="blai-edit-cancel-x"[^>]*>/u);
    assert.ok(editClose, 'missing edit close button');
    assert.match(editClose[0], /aria-label="[^"]+"/u);
    assert.match(editClose[0], /blai-modal-close-icon/u);
    assert.doesNotMatch(editClose[0], /style=/u);

    for (const id of [
        'blai-import-choice-close', 'blai-diff-related-close', 'blai-diff-revert-toggle',
        'blai-diff-ai-rewrite', 'blai-diff-search-toggle', 'blai-rule-search-back',
        'blai-rule-search-clear', 'blai-modal-sub-cancel',
    ]) {
        const tag = markup.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`));
        assert.ok(tag, `missing ${id}`);
        assert.match(tag[0], /aria-label="[^"]+"/u, `${id} is missing aria-label`);
    }
});

test('modal selects and the rule risk indicator have visible keyboard outlines', () => {
    const select = css.match(/\.blai-modal-shell select:focus-visible[^{]*\{([^}]*)\}/u);
    const risk = homeCss.match(/\.blai-home-card-risk:focus-visible\s*\{([^}]*)\}/u);
    for (const [name, rule] of [['modal select', select], ['risk indicator', risk]]) {
        assert.match(rule?.[1] ?? '', /(?:^|;)\s*outline:\s*[1-9]\d*px\s+solid\s+(?!transparent\b)\S+/u, name);
    }
});

test('an open modal locks body scrolling', () => {
    assert.match(css, /body\.blai-modal-open\s*\{[^}]*\boverflow:\s*hidden\b/u);
});

test('purification separates scope, tags, protection and deep clean in reading order', () => {
    const panel = markup.slice(markup.indexOf('data-page="clean"'), markup.indexOf('data-page="tools"'));
    assert.deepEqual([...panel.matchAll(/<h2 id="blai-clean-([\w-]+)-title"/gu)].map(match => match[1]),
        ['scope', 'list', 'protection', 'danger']);
    assert.match(panel, /自动保存[\s\S]*role="radiogroup"[^>]*aria-describedby="blai-scope-tags-hint"/u);
    assert.equal(panel.match(/role="radio"/gu).length, 2);
    assert.match(panel, /id="blai-scope-tags-hint"[^>]*aria-live="polite"/u);
    assert.match(panel, /id="blai-scope-tag-total-count"[^>]*aria-live="polite"/u);
    assert.match(panel, /id="blai-clean-danger-title">深度清理[\s\S]*危险操作[\s\S]*class="blai-clean-danger-content"[\s\S]*扫描时不会写入[\s\S]*请先备份[\s\S]*按批保存[\s\S]*不会撤销已保存[\s\S]*id="blai-deep-clean-btn"/u);
});

test('purification uses settings theme switches and lets XML wrap in narrow columns', () => {
    const cleanCss = readFileSync(new URL('../styles/clean.css', import.meta.url), 'utf8');
    for (const id of ['blai-skip-user-toggle', 'blai-ai-protect-comments', 'blai-composer-button-toggle']) {
        assert.match(markup.slice(markup.indexOf('id="' + id + '"')), /^[^>]*>\s*<span class="blai-switch-track"/u);
    }
    assert.match(css, /\.blai-switch-track\s*\{[^}]*background:\s*var\(--accent-color\)/u);
    assert.match(cleanCss, /\.blai-clean-mode-card\.is-active[^{]*\{[^}]*var\(--accent-color\)/u);
    assert.match(cleanCss, /\.blai-clean-tag-code\s*\{[^}]*overflow-wrap:\s*anywhere/u);
    assert.doesNotMatch(cleanCss, /\.blai-clean-group-list\s*\{[^}]*(?:max-height|overflow-y)/u);
});

test('settings use one responsive grid in reading order with diagnostics spanning the last row', () => {
    const panel = markup.slice(markup.indexOf('data-page="tools"'), markup.indexOf('class="bottom-nav"'));
    assert.deepEqual([...panel.matchAll(/<h2 id="blai-tools-([\w-]+)-title"/gu)].map(match => match[1]),
        ['binding', 'integration', 'compatibility', 'legacy', 'diagnostics']);
    assert.doesNotMatch(panel, /blai-tools-(?:primary-column|secondary-column|columns)/u);
    assert.match(toolsCss, /\.blai-tools-page\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*\d+em\),\s*1fr\)\)/u);
    assert.match(toolsCss, /\.blai-tools-diagnostics-section\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/u);
    assert.equal(panel.match(/诊断中心/gu)?.length, 1);
    assert.match(panel, /不会自动读取或附加 API Key/u);
    assert.match(panel, /输入框 AI 改写按钮/u);
    assert.equal(panel.match(/自动保存/gu)?.length, 1);
    for (const id of ['blai-ui-font-scale', 'blai-diff-font-scale', 'blai-diff-limit-input']) {
        assert.ok(panel.includes('for="' + id + '"') && panel.includes('id="' + id + '"'), id);
    }
    assert.match(toolsCss, /\.blai-tools-font-scale-row\s*\{[^}]*flex-wrap:\s*wrap/u);
    assert.doesNotMatch(toolsCss, /font-size:\s*(?:calc\()?9px/u);
});

test('binding actions and disclosure buttons remain separate, with the active ruleset in view', () => {
    assert.match(markup, /当前规则集\s*<strong id="blai-tools-active-preset"/u);
    assert.match(markup, /同一规则集不能同时绑定角色和对话补全预设/u);
    for (const target of ['character', 'chat']) {
        const id = 'blai-tools-' + target;
        const button = markup.match(new RegExp('<button [^>]*id="blai-bind-current-' + target + '[^"]*">([\\s\\S]*?)</button>'))?.[1];
        assert.ok(button?.includes(id + '-context') && button.includes(id + '-action'));
        assert.ok(markup.includes('aria-controls="' + id + '-detail"'));
        assert.ok(markup.includes('id="' + id + '-detail" class="blai-tools-binding-detail" hidden'));
    }
    assert.match(toolsCss, /\.blai-tools-binding-copy\s*\{[^}]*overflow-wrap:\s*anywhere/u);
    assert.match(toolsCss, /#blai-default-toggle\s*\{[^}]*flex-wrap:\s*wrap/u);
});

test('mobile tools stack cleanup and diagnostics buttons below their descriptions', () => {
    const rows = markup.matchAll(/<div class="[^"]*\bblai-tools-action-row\b[^"]*">\s*<div[^>]*>[\s\S]*?<\/div>\s*<button id="([^"]+)"/gu);
    const actions = Array.from(rows, match => match[1]);
    for (const id of ['blai-legacy-composer-cleanup', 'blai-tools-diagnostics-open']) {
        assert.ok(actions.includes(id), id + ' needs a responsive action row');
    }
    const mobileRow = toolsCss.match(/@media\s*\(max-width:\s*600px\)\s*\{\s*#blai-purifier-popup \.blai-tools-action-row\s*\{([^}]*)\}/u);
    assert.match(mobileRow?.[1] ?? '', /flex-direction:\s*column/u);
    assert.match(mobileRow?.[1] ?? '', /align-items:\s*stretch/u);
});

test('the full-screen shell owns its bounds without the retired floating window and model pill', () => {
    assert.doesNotMatch(markup, /blai-responsive-model-pill/u);
    assert.doesNotMatch(shellCss, /#blai-purifier-popup\s*\{|\.blai-global-model-label/u);
    const shell = shellCss.match(/#blai-purifier-popup\.blai-app-shell\s*\{([^}]*)\}/u)?.[1];
    assert.match(shell, /position:\s*fixed/u);
    assert.match(shell, /width:\s*100vw/u);
    assert.match(shell, /\sheight:\s*var\(--doc-height,\s*100dvh\)/u);
    assert.match(shell, /max-height:\s*var\(--doc-height,\s*100dvh\)/u);
    for (const edge of ['top', 'right', 'bottom', 'left']) {
        assert.ok(shell.includes('env(safe-area-inset-' + edge + ', 0px)'), edge);
    }
    assert.match(shell, /display:\s*grid/u);
    assert.match(shell, /z-index:\s*\d+/u);
});

test('mobile navigation shares the scaled 12px text size', () => {
    assert.match(shellCss, /--blai-mobile-type-small:\s*calc\(12px \* var\(--blai-ui-font-scale, 1\)\)/u);
    assert.match(shellCss, /\.bottom-nav \.nav-item\s*\{[^}]*font-size:\s*var\(--blai-mobile-type-small\)/u);
});

test('the rail can scroll and uses a smaller logo on short screens', () => {
    assert.match(shellCss, /\.rail\s*\{[^}]*overflow-y:\s*auto/u);
    const shortLogo = shellCss.match(/@media [^{]*\(max-height:\s*\d+px\)\s*\{[^@]*\.brand img\s*\{[^}]*width:\s*(\d+)px/u);
    assert.ok(Number(shortLogo?.[1]) < 30);
});

test('retired confirmation and batch checkbox styles do not shadow current controls', () => {
    assert.doesNotMatch(css, /\.blai-confirm-|\.blai-warning-callout|\.blai-icon-group|\.blai-square\b/u);
    assert.doesNotMatch(homeCss, /\.blai-square-2px|\.edit-field\b/u);
    assert.match(css, /\.blai-checkbox-label input:checked \+ \.blai-custom-checkbox::after/u);
    assert.match(homeCss, /\.blai-home-selection-indicator/u);
});

test('unreferenced AI component styles stay removed', () => {
    assert.doesNotMatch(aiCss, /blai-ai-rewrite-badge|blai-ai-inline-option|blai-ai-copy-button/u);
});

test('removed Chinese dictionary UI and styles stay absent', () => {
    assert.doesNotMatch(markup, /blai-zh-|简繁转换|OpenCC/u);
    assert.doesNotMatch(toolsCss, /blai-zh-|blai-loading-|blai-tools-opencc|blai-tools-primary-button/u);
});
