import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { isLukerHost, getHostRuntimeLabel } from '../src/integrations/luker.js';
import { getAiRewriteTransport } from '../src/aiRewrite/generation.js';
import { requestAiModelListViaProxy } from '../src/aiRewrite/isolatedRequest.js';
import { bindAiSettingsEvents } from '../src/aiRewrite/settingsEvents.js';
import { aiProviders } from '../src/aiRewrite/providers.js';
import { buildPresetEntry } from '../src/presets/model.js';
import { syncPresetPromptUI } from '../src/presets/view.js';
import { ensureSettingsShape } from '../src/settings/migration.js';
import { snapshotAiCommunicationRequest } from '../src/aiRewrite/communicationMonitor.js';
import { applySavedChatIntegrity } from '../src/deepClean/apply/chat.js';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { deferred } from './helpers/async.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { installDocumentStub, installFakeHost, installRewriteHost, rewriteHosts } from './helpers/host.mjs';

test('Luker detection uses the host global without changing other hosts', () => {
    delete globalThis.Luker;
    assert.equal(isLukerHost(), false);
    assert.equal(getHostRuntimeLabel(), 'SillyTavern Web');
    globalThis.Luker = { getContext() {} };
    assert.equal(isLukerHost(), true);
    assert.equal(getHostRuntimeLabel(), 'Luker');
    delete globalThis.Luker;
});

test('Luker and rule-routed hosts use the native proxy; plain SillyTavern keeps TavernHelper', () => {
    delete globalThis.Luker;
    delete globalThis.CultivationRuleRouter;
    assert.equal(getAiRewriteTransport(), 'tavern-helper-custom-api');
    globalThis.Luker = { getContext() {} };
    assert.equal(getAiRewriteTransport(), 'sillytavern-chat-completions-proxy');
    delete globalThis.Luker;
    globalThis.CultivationRuleRouter = {};
    assert.equal(getAiRewriteTransport(), 'sillytavern-chat-completions-proxy');
    delete globalThis.CultivationRuleRouter;
});

function bindModelSettings(t) {
    t.after(installDocumentStub());
    document.createDocumentFragment = () => ({ children: [], appendChild(option) { this.children.push(option); } });
    document.createElement = tag => ({ ...document.createDocumentFragment(), tagName: tag.toUpperCase() });
    class Option {
        constructor(text, value) { Object.assign(this, { text, value }); }
    }
    const handlers = new Map();
    const fields = new Map();
    const field = selector => {
        if (!fields.has(selector)) fields.set(selector, {
            id: selector.slice(1), options: [], writes: 0,
            get selectedOptions() { return this.options.filter(option => option.value === this.value); },
        });
        return fields.get(selector);
    };
    const $ = (target, node = typeof target === 'string' ? field(target) : target) => ({
        length: 1, 0: node,
        off() { return this; },
        on(type, selector, handler) {
            if (typeof selector === 'function') {
                handlers.set(`${type.split('.')[0]}:${target}`, selector);
                return this;
            }
            for (const event of type.split(' ')) {
                for (const id of selector.split(', ')) handlers.set(`${event}:${id}`, handler);
            }
            return this;
        },
        attr(key, value) { if (arguments.length === 1) return node[key]; node[key] = value; return this; },
        prop(key, value) { return arguments.length === 1 ? node[key] : this.attr(key, value); },
        is() { return node === document.activeElement; },
        text(value) { node.text = value; node.writes++; return this; },
        val(value) { return arguments.length ? this.attr('value', value) : node.value; },
        empty() { node.options = []; node.children = []; return this; },
        append(fragment) {
            for (const child of fragment.children || []) {
                node.children.push(child);
                if (child.tagName === 'OPTGROUP') node.options.push(...child.children);
                else node.options.push(child);
            }
            return this;
        },
        find() { return this; }, remove() { return this; },
        trigger() { document.activeElement = node; return this; },
        toggleClass() { return this; },
    });
    t.after(installGlobals({ $, Option, window: { setTimeout() {} } }));
    bindAiSettingsEvents();
    return {
        field,
        click(selector) { return handlers.get(`click:${selector}`).call(field(selector), { preventDefault() {} }); },
        refresh() { return this.click('#blai-ai-model-fetch'); },
        input(selector, value, type = 'input') {
            const node = field(selector);
            node.value = value;
            document.activeElement = type === 'input' ? node : null;
            return handlers.get(`${type}:${selector}`).call(node, { type });
        },
        get state() { return field('#blai-ai-connection-status')['data-state']; },
        get title() { return field('#blai-ai-model-fetch').title; },
    };
}

test('rules toolbar reflects AI configuration, automatic mode, scope and missing credentials without a request', t => {
    const { ui } = bindSavedSettings(t);
    const label = () => ui.field('#blai-ai-enabled-status').text;
    assert.match(label(), /AI 自动.*<content>/u);
    ui.field('#blai-ai-auto-trigger-enabled').checked = false;
    ui.input('#blai-ai-auto-trigger-enabled', '', 'change');
    assert.match(label(), /AI 手动/u);
    ui.input('#blai-ai-xml-scope', '', 'change');
    assert.match(label(), /整条消息/u);
    ui.input('#blai-ai-additional-parameters', '{');
    assert.match(label(), /请求参数有误/u);
    ui.input('#blai-ai-additional-parameters', '');
    ui.input('#blai-ai-api-key', '');
    assert.match(label(), /API 未配齐/u);
    ui.input('#blai-ai-api-key', 'fixture-key');
    assert.match(label(), /AI 手动/u);
    ui.field('#blai-ai-enabled').checked = false;
    ui.input('#blai-ai-enabled', '', 'change');
    assert.match(label(), /AI 已关闭/u);
});

function bindSavedSettings(t) {
    const previous = { ...getAppContext() };
    t.after(() => initAppContext(previous));
    const { settings } = installFakeHost();
    const api = { baseUrl: 'https://fixture.invalid', apiKey: 'fixture-key', model: 'alpha', modelOptions: [' alpha ', 'alpha', 'beta'] };
    const other = { ...api, model: 'beta', temperature: 0.9 };
    Object.assign(settings.aiRewrite, api, { activeApiPreset: 'test', apiPresets: { test: api, other } });
    settings.activePreset = 'rules';
    settings.presets = { rules: buildPresetEntry(settings.rules, settings.aiRewrite) };
    ensureSettingsShape();
    const ui = bindModelSettings(t);
    return { settings, ui, model: ui.field('#blai-ai-model'), apiSelect: ui.field('#blai-ai-api-preset'), badge: ui.field('#blai-preset-save-state') };
}

test('collapsing and reopening the prompt preserves the draft and ruleset save state', t => {
    const { ui, badge, settings } = bindSavedSettings(t);
    const prompt = ui.field('#blai-ai-prompt');
    const toggle = ui.field('#blai-ai-prompt-toggle');
    ui.input('#blai-ai-prompt', 'draft');
    for (const hidden of [true, false]) {
        ui.click('#blai-ai-prompt-toggle');
        assert.equal(toggle['aria-expanded'], String(!hidden));
        assert.equal(prompt.hidden, hidden);
        assert.equal(settings.aiRewrite.promptTemplate, 'draft');
        assert.equal(badge.text, '未保存');
    }
});

test('prompt, timeout and sampling edits update their own save indicators without rebuilding model or API options', t => {
    const { settings, ui, model, apiSelect, badge } = bindSavedSettings(t);
    const [api] = apiSelect.selectedOptions;
    const options = model.options;
    const validation = ui.field('#blai-ai-request-options-error');
    const validations = validation.writes;
    const state = ui.field('#blai-ai-api-preset-state');
    assert.equal(state.text, '已保存');
    const original = settings.aiRewrite.promptTemplate;
    ui.input('#blai-ai-prompt', 'edited');
    assert.equal(badge.text, '未保存');
    assert.equal(api.text, 'test');
    ui.input('#blai-ai-prompt', original);
    assert.equal(badge.text, '已保存');
    ui.input('#blai-ai-timeout', '15');
    assert.equal(settings.aiRewrite.timeoutMs, 15000);
    assert.equal(badge.text, '已保存');
    assert.equal(api.text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.input('#blai-ai-timeout', '120');
    ui.input('#blai-ai-temperature', '1.2');
    assert.equal(badge.text, '已保存');
    assert.equal(api.text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.input('#blai-ai-temperature', '0.3');
    assert.equal(badge.text, '已保存');
    assert.equal(api.text, 'test');
    assert.equal(state.text, '已保存');
    assert.equal(validation.writes, validations);
    assert.equal(model.options, options);
    assert.equal(apiSelect.selectedOptions[0], api);
    settings.aiRewrite.promptTemplate = 'changed rule prompt';
    document.activeElement = null;
    syncPresetPromptUI(settings);
    assert.equal(ui.field('#blai-ai-prompt').value, 'changed rule prompt');
    assert.equal(api.text, 'test');
});

test('generation controls appear once and no longer offer rule-level overrides', () => {
    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    for (const field of ['temperature', 'top-p', 'top-k', 'frequency-penalty', 'presence-penalty', 'repetition-penalty', 'max-tokens',
        'timeout', 'max-retries', 'max-items', 'max-context']) {
        assert.equal(markup.split('id="blai-ai-' + field + '"').length, 2, field);
    }
    assert.doesNotMatch(markup, /规则集覆盖|全部跟随 API|-override"|规则集请求设置/u);
    assert.match(markup, /id="blai-ai-sampling-preview"/u);
    const rules = markup.slice(markup.indexOf('data-page="overview"'), markup.indexOf('data-page="ai"'));
    assert.match(rules, /规则集提示词[\s\S]*id="blai-ai-prompt"/u);
    assert.doesNotMatch(rules, /id="blai-ai-(?:timeout|temperature|max-tokens)"/u);
});

test('API presets own generation limits and switching profiles leaves the rule prompt intact', async t => {
    const { settings, ui, apiSelect, badge } = bindSavedSettings(t);
    const preview = ui.field('#blai-ai-sampling-preview');
    for (const [field, value] of [['max-tokens', 3100], ['timeout', 45], ['max-retries', 0], ['max-items', 14], ['max-context', 3500]]) {
        ui.input('#blai-ai-' + field, String(value), 'change');
        assert.equal(badge.text, '已保存');
    }
    assert.match(preview.text, /Max Tokens 3100/u);
    assert.equal(apiSelect.selectedOptions[0].text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    await ui.click('#blai-ai-api-preset-save');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '已保存');
    const saved = settings.aiRewrite.apiPresets.test;
    assert.equal(saved.maxTokens, 3100);
    assert.equal(saved.timeoutMs, 45000);
    assert.equal(saved.maxRetries, 0);
    assert.equal(saved.maxItemsPerRequest, 14);
    assert.equal(saved.maxContextChars, 3500);
    ui.input('#blai-ai-prompt', 'custom prompt', 'change');
    await ui.input('#blai-ai-api-preset', 'other', 'change');
    assert.equal(settings.aiRewrite.promptTemplate, 'custom prompt');
    assert.equal(badge.text, '未保存');
    assert.match(preview.text, /Max Tokens 接口默认/u);
    assert.equal(ui.field('#blai-ai-timeout').value, 120);
    await ui.input('#blai-ai-api-preset', 'test', 'change');
    assert.equal(ui.field('#blai-ai-timeout').value, 45);
    assert.equal(ui.field('#blai-ai-max-retries').value, 0);
    assert.match(preview.text, /Max Tokens 3100/u);
    ui.input('#blai-ai-additional-parameters', '{"max_tokens":500}');
    assert.match(preview.text, /Max Tokens 500/u);
    ui.input('#blai-ai-excluded-parameters', 'max_tokens');
    assert.match(preview.text, /Max Tokens 接口默认/u);
});

test('committing normalized fields reflects stored values and switching API presets keeps a clean ruleset', async t => {
    const { settings, ui, model, apiSelect, badge } = bindSavedSettings(t);
    ui.input('#blai-ai-timeout', '150', 'change');
    assert.equal(Number(ui.field('#blai-ai-timeout').value), 120);
    ui.input('#blai-ai-temperature', '5', 'change');
    assert.equal(Number(ui.field('#blai-ai-temperature').value), 2);
    ui.input('#blai-ai-prompt', '', 'change');
    assert.equal(ui.field('#blai-ai-prompt').value, settings.aiRewrite.promptTemplate);
    const switching = ui.input('#blai-ai-api-preset', 'other', 'change');
    assert.equal(apiSelect.value, 'test');
    ui.click('#blai-risk-confirm-cancel');
    await switching;
    assert.equal(apiSelect.value, 'test');
    assert.equal(apiSelect.selectedOptions[0].text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.input('#blai-ai-temperature', '0.3');
    assert.equal(badge.text, '已保存');
    ui.input('#blai-ai-api-preset', 'other', 'change');
    assert.equal(badge.text, '已保存');
    assert.equal(apiSelect.selectedOptions[0].text, 'other');
    assert.equal(model.value, 'beta');
    assert.equal(ui.field('#blai-ai-temperature').value, 0.9);
});

test('switching away from an edited API preset only discards edits after confirmation', async t => {
    const { settings, ui, apiSelect } = bindSavedSettings(t);
    ui.input('#blai-ai-temperature', '0.7');
    const switching = ui.input('#blai-ai-api-preset', 'other', 'change');
    assert.equal(settings.aiRewrite.temperature, 0.7);
    assert.match(ui.field('#blai-risk-confirm-text').text, /test.*放弃/u);
    ui.click('#blai-risk-confirm-ok');
    await switching;
    assert.equal(apiSelect.value, 'other');
    assert.equal(settings.aiRewrite.temperature, 0.9);
    assert.equal(settings.aiRewrite.apiPresets.test.temperature, 0.3);
});

test('saving under an existing API name requires explicit approval for that preset', async t => {
    const { settings, ui, apiSelect } = bindSavedSettings(t);
    t.after(installGlobals({ prompt: () => 'other' }));
    const { apiPresets } = settings.aiRewrite;
    for (const answer of ['cancel', 'ok']) {
        const saving = ui.click('#blai-ai-api-preset-new');
        assert.match(ui.field('#blai-risk-confirm-text').text, /other.*覆盖/u);
        assert.equal(apiSelect.value, 'test');
        assert.equal(apiPresets.other.model, 'beta');
        ui.click('#blai-risk-confirm-' + answer);
        await saving;
    }
    assert.equal(apiSelect.value, 'other');
    assert.equal(apiPresets.other.model, 'alpha');
});

test('an API confirmation cannot affect a replaced settings object or target preset', async t => {
    const { settings, ui } = bindSavedSettings(t);
    ui.input('#blai-ai-temperature', '0.7');
    const previous = settings.aiRewrite;
    const switching = ui.input('#blai-ai-api-preset', 'other', 'change');
    settings.aiRewrite = { ...previous };
    ui.click('#blai-risk-confirm-ok');
    await switching;
    assert.equal(previous.activeApiPreset, 'test');
    assert.equal(settings.aiRewrite.activeApiPreset, 'test');

    t.after(installGlobals({ prompt: () => 'other' }));
    const saving = ui.click('#blai-ai-api-preset-new');
    const replacement = { ...previous.apiPresets.other, model: 'updated' };
    settings.aiRewrite.apiPresets.other = replacement;
    ui.click('#blai-risk-confirm-ok');
    await saving;
    assert.equal(settings.aiRewrite.apiPresets.other, replacement);
    assert.equal(settings.aiRewrite.activeApiPreset, 'test');

    const deleting = ui.click('#blai-ai-api-preset-delete');
    settings.aiRewrite.activeApiPreset = 'other';
    ui.click('#blai-risk-confirm-ok');
    await deleting;
    assert.equal(settings.aiRewrite.apiPresets.test.model, 'alpha');
    assert.equal(settings.aiRewrite.activeApiPreset, 'other');
});

test('renaming an API preset keeps edits separate from its saved snapshot until explicit save', t => {
    const { settings, ui, apiSelect, badge } = bindSavedSettings(t);
    const names = [' Copy ', 'other', 'Renamed'];
    t.after(installGlobals({ prompt: () => names.shift() }));
    ui.input('#blai-ai-prompt', 'local prompt');
    ui.input('#blai-ai-temperature', '0.7');
    ui.click('#blai-ai-api-preset-new');
    const { apiPresets } = settings.aiRewrite;
    assert.equal(apiSelect.value, 'Copy');
    assert.equal(apiPresets.test.temperature, 0.3);
    assert.equal(apiPresets.Copy.temperature, 0.7);
    assert.ok(!Object.hasOwn(apiPresets.Copy, 'promptTemplate'));
    ui.input('#blai-ai-model', 'beta', 'change');
    ui.click('#blai-ai-api-preset-edit');
    assert.equal(apiSelect.value, 'Copy');
    ui.click('#blai-ai-api-preset-edit');
    assert.equal(apiSelect.selectedOptions[0].text, 'Renamed');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    assert.equal(apiPresets.Renamed.model, 'alpha');
    assert.ok(!Object.hasOwn(apiPresets, 'Copy'));
    ui.click('#blai-ai-api-preset-save');
    assert.equal(apiSelect.selectedOptions[0].text, 'Renamed');
    assert.equal(apiPresets.Renamed.model, 'beta');
    assert.equal(badge.text, '未保存');
    assert.equal(settings.aiRewrite.promptTemplate, 'local prompt');
});

test('switching API presets with the same connection discards a pending Luker model response', async t => {
    const { settings, ui, apiSelect, model } = bindSavedSettings(t);
    installRewriteHost(t, { luker: true }, getAppContext().getSillyTavernContext());
    const pending = deferred();
    t.mock.method(globalThis, 'fetch', () => pending.promise);
    const refresh = ui.refresh();
    assert.equal(ui.state, 'checking');
    ui.input('#blai-ai-api-preset', 'other', 'change');
    pending.resolve(Response.json({ data: [{ id: 'stale' }] }));
    assert.equal(await refresh, false);
    assert.equal(ui.state, 'idle');
    assert.equal(apiSelect.selectedOptions[0].text, 'other');
    assert.equal(model.value, 'beta');
    assert.deepEqual(settings.aiRewrite.modelOptions, ['alpha', 'beta']);
});

test('the provider selector describes its protocol and the refresh button keeps its place beside both model inputs', () => {
    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../styles/ai.css', import.meta.url), 'utf8');
    assert.match(markup, /<select[^>]*id="blai-ai-provider"[^>]*aria-describedby="blai-ai-provider-protocol"/u);
    assert.match(markup, /id="blai-ai-provider-protocol"[^>]*aria-live="polite"/u);
    const refresh = css.match(/\.blai-ai-model-row \.blai-ai-icon-button\s*\{([^}]*)\}/u)?.[1];
    assert.match(refresh, /grid-area:\s*1\s*\/\s*2/u);
});

test('DeepSeek explains both output modes and the shared format check next to the selector', () => {
    const markup = readFileSync(new URL('../templates/purifier.html', import.meta.url), 'utf8');
    const options = id => [...markup.split('id="blai-ai-' + id + '"')[1].split('</select>')[0].matchAll(/<option value="([^"]+)"/gu)].map(match => match[1]);
    assert.match(markup, /id="blai-ai-thinking-mode"[^>]*aria-describedby="blai-ai-thinking-help"/u);
    assert.deepEqual(options('json-mode'), ['json_object', 'prompt']);
    assert.match(markup, /<select id="blai-ai-json-mode"[^>]*aria-describedby="blai-ai-json-mode-help"/u);
    const help = markup.match(/<small id="blai-ai-json-mode-help">([\s\S]*?)<\/small>/u)?.[1];
    assert.match(help, /JSON Object.*接口/u);
    assert.match(help, /提示词约束 JSON.*文字/u);
    assert.match(help, /两种方式.*检查.*格式/u);
    const css = readFileSync(new URL('../styles/ai.css', import.meta.url), 'utf8');
    assert.equal(help.match(/<span>/gu)?.length, 3);
    assert.deepEqual([...help.matchAll(/<b>([^<]+)<\/b>/gu)].map(match => match[1]), ['JSON Object', '提示词约束 JSON']);
    assert.match(css, /#blai-ai-json-mode-help b\s*\{[^}]*white-space:\s*nowrap\b/u);
    const lines = css.match(/#blai-ai-json-mode-help > span\s*\{([^}]*)\}/u)?.[1];
    assert.match(lines, /display:\s*block\b/u);
    assert.match(lines, /text-wrap:\s*balance\b/u);
});

test('DeepSeek options reset on provider changes, follow API presets and leave rules untouched', async t => {
    const { settings, ui, apiSelect, badge } = bindSavedSettings(t);
    t.after(installGlobals({ prompt: () => 'ds' }));
    const fields = ui.field('.blai-ai-thinking-option');
    assert.equal(fields.hidden, false);
    assert.equal(ui.field('#blai-ai-thinking-mode').value, 'default');
    const stream = ui.field('#blai-ai-streaming-enabled');
    stream.checked = true;
    ui.input('#blai-ai-streaming-enabled', '', 'change');
    const switching = ui.input('#blai-ai-provider', 'deepseek', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    assert.equal(fields.hidden, false);
    assert.equal(stream.checked, false);
    assert.equal(settings.aiRewrite.streamingEnabled, false);
    assert.equal(settings.aiRewrite.preferStableBatch, true);
    const thinking = '#blai-ai-thinking-mode', json = '#blai-ai-json-mode';
    assert.deepEqual(ui.field(thinking).options.map(option => option.value), ['off', 'low', 'high', 'max']);
    assert.equal(ui.field(thinking).value, 'off');
    assert.equal(ui.field(json).value, 'json_object');
    ui.input(thinking, 'high', 'change');
    ui.input(json, 'prompt', 'change');
    stream.checked = true;
    ui.input('#blai-ai-streaming-enabled', '', 'change');
    await ui.click('#blai-ai-api-preset-new');
    const saved = settings.aiRewrite.apiPresets.ds;
    assert.equal(saved.thinkingMode, 'high');
    assert.equal(saved.jsonMode, 'prompt');
    const writes = badge.writes;
    ui.input(thinking, 'max', 'change');
    assert.equal(apiSelect.selectedOptions[0].text, 'ds');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.input(thinking, 'high', 'change');
    assert.equal(apiSelect.selectedOptions[0].text, 'ds');
    ui.input(json, 'json_object', 'change');
    assert.equal(apiSelect.selectedOptions[0].text, 'ds');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.input(json, 'prompt', 'change');
    assert.equal(badge.writes, writes);
    await ui.input('#blai-ai-provider', 'openai', 'change');
    assert.equal(fields.hidden, false);
    assert.equal(ui.field(thinking).disabled, true);
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    assert.equal(settings.aiRewrite.jsonMode, 'json_object');
    assert.equal(settings.aiRewrite.preferStableBatch, false);
    ui.input(thinking, 'low', 'change');
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    await ui.input('#blai-ai-api-preset', 'ds', 'change');
    assert.equal(fields.hidden, false);
    assert.equal(stream.checked, true);
    assert.equal(settings.aiRewrite.preferStableBatch, true);
    assert.equal(ui.field(thinking).value, 'high');
    assert.equal(ui.field(json).value, 'prompt');
    assert.equal(apiSelect.selectedOptions[0].text, 'ds');
});

test('provider picker keeps custom separate and groups each official provider by origin and name', t => {
    const { ui } = bindSavedSettings(t);
    const select = ui.field('#blai-ai-provider');
    assert.deepEqual(select.children.map(node => node.label ?? node.text), ['自定义', '国内', '国外', '第三方']);
    assert.deepEqual(select.children.slice(1).map(group => group.children.map(option => option.text)), [
        ['阿里云百炼（Qwen）', 'DeepSeek', '火山方舟（豆包 Doubao）', 'MiniMax', 'QwenCloud', '月之暗面（Kimi）', '智谱 / Z.AI（GLM）'],
        ['Anthropic', 'Google AI Studio', 'Google Vertex AI', 'OpenAI', 'xAI（Grok）'],
        ['OpenRouter', 'SiliconFlow（硅基流动）'],
    ]);
    assert.deepEqual(select.options.map(option => option.value).sort(), Object.keys(aiProviders).sort());
    for (const option of select.options) assert.equal(option.text, aiProviders[option.value].label);
});

test('restoring a GLM preset selects its domestic provider and retains the international site and effort', async t => {
    const { settings, host } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    t.after(installGlobals({ prompt: () => 'glm' }));
    const ui = bindModelSettings(t);
    const provider = '#blai-ai-provider';
    const site = 'https://api.z.ai/api/paas/v4';
    await ui.input(provider, 'zai', 'change');
    await ui.input('#blai-ai-endpoint', site, 'change');
    ui.input('#blai-ai-model-manual', 'glm-5.2', 'change');
    ui.input('#blai-ai-thinking-mode', 'high', 'change');
    ui.input('#blai-ai-api-key', 'fixture');
    await ui.click('#blai-ai-api-preset-new');
    const change = ui.input(provider, 'openai', 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    assert.equal(settings.aiRewrite.apiKey, '');
    await ui.input('#blai-ai-api-preset', 'glm', 'change');
    const select = ui.field(provider);
    assert.equal(select.value, 'zai');
    assert.ok(select.children.find(group => group.label === '国内').children.includes(select.selectedOptions[0]));
    assert.equal(ui.field('#blai-ai-endpoint').value, site);
    assert.equal(ui.field('#blai-ai-thinking-mode').value, 'high');
    assert.equal(settings.aiRewrite.apiKey, 'fixture');
    assert.equal(settings.aiRewrite.model, 'glm-5.2');
});

test('provider changes require approval to clear connection inputs and leave both saved presets and rules intact', async t => {
    const { settings, ui, apiSelect, model } = bindSavedSettings(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
    const select = ui.field('#blai-ai-provider');
    const url = ui.field('#blai-ai-base-url');
    const key = ui.field('#blai-ai-api-key');
    assert.equal(select.value, 'custom');
    assert.equal(url.readOnly, false);
    ui.input('#blai-ai-temperature', '0.8');
    ui.input('#blai-ai-xml-scope', 'fixture', 'change');
    ui.input('#blai-ai-excluded-parameters', 'presence_penalty');
    ui.input('#blai-ai-additional-parameters', '{');
    ui.click('#blai-ai-api-key-reveal');
    assert.equal(key.type, 'text');
    const original = structuredClone(settings.aiRewrite);
    const cancelled = ui.input('#blai-ai-provider', 'deepseek', 'change');
    assert.match(ui.field('#blai-risk-confirm-text').text, /清空.*API Key/u);
    assert.equal(select.value, 'custom');
    ui.click('#blai-risk-confirm-cancel');
    await cancelled;
    assert.deepEqual(settings.aiRewrite, original);
    assert.equal(url.value, original.baseUrl);
    const confirmed = ui.input('#blai-ai-provider', 'deepseek', 'change');
    ui.click('#blai-risk-confirm-ok');
    await confirmed;
    assert.equal(select.value, 'deepseek');
    assert.equal(url.readOnly, true);
    assert.match(url.value, /^https:\/\/api\.deepseek\.com(\/v1)?$/u);
    assert.deepEqual(settings.aiRewrite, {
        ...original, activeApiPreset: '', providerId: 'deepseek', baseUrl: url.value, apiKey: '', model: '', modelOptions: [],
        excludedParameters: '', additionalParameters: '', thinkingMode: 'off', jsonMode: 'json_object', preferStableBatch: true,
    });
    assert.equal(apiSelect.value, '');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未选择');
    assert.equal(key.type, 'password');
    assert.equal(key.value, '');
    assert.equal(model.hidden, true);
    assert.equal(ui.field('#blai-ai-model-manual').value, '');
    assert.equal(ui.field('#blai-ai-request-options-error').hidden, true);
    assert.equal(ui.state, 'missing');
    const officialUrl = url.value;
    ui.input('#blai-ai-base-url', 'https://other.invalid', 'change');
    assert.equal(settings.aiRewrite.baseUrl, officialUrl);
    assert.equal(url.value, officialUrl);
    for (const [id, api] of [['gemini', 'Gemini Developer API'], ['anthropic', 'Claude API']]) {
        await ui.input('#blai-ai-provider', id, 'change');
        assert.ok(ui.field('#blai-ai-provider-protocol').text.startsWith(api + ' · OpenAI 兼容对话补全'));
        assert.equal(ui.field('.blai-ai-json-option').hidden, id === 'anthropic');
    }
    await ui.input('#blai-ai-provider', 'custom', 'change');
    assert.equal(url.readOnly, false);
    assert.equal(url.value, '');
    await ui.input('#blai-ai-api-preset', 'test', 'change');
    assert.equal(key.value, original.apiKey);
    assert.equal(url.value, original.baseUrl);
    assert.equal(fetch.mock.callCount(), 0);
});

test('late provider confirmation cannot discard a replacement settings object', async t => {
    const { settings, ui } = bindSavedSettings(t);
    const original = settings.aiRewrite;
    const switching = ui.input('#blai-ai-provider', 'openai', 'change');
    settings.aiRewrite = structuredClone(original);
    ui.click('#blai-risk-confirm-ok');
    await switching;
    assert.equal(settings.aiRewrite.providerId, 'custom');
    assert.deepEqual(settings.aiRewrite, original);
});

test('restoring a preset after entering a new template key asks before dropping the unsaved connection', async t => {
    const { settings, ui } = bindSavedSettings(t);
    const switching = ui.input('#blai-ai-provider', 'deepseek', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    ui.input('#blai-ai-api-key', 'fixture-new');
    const restoring = ui.input('#blai-ai-api-preset', 'other', 'change');
    ui.click('#blai-risk-confirm-cancel');
    await restoring;
    assert.equal(settings.aiRewrite.providerId, 'deepseek');
    assert.equal(settings.aiRewrite.apiKey, 'fixture-new');
});

test('switching provider invalidates an in-flight Luker model list even with the same address and key', async t => {
    const { settings, ui } = bindSavedSettings(t);
    installRewriteHost(t, { luker: true }, getAppContext().getSillyTavernContext());
    ui.input('#blai-ai-base-url', 'https://api.openai.com/v1', 'change');
    const pending = deferred();
    t.mock.method(globalThis, 'fetch', () => pending.promise);
    const refresh = ui.refresh();
    assert.equal(ui.state, 'checking');
    const switching = ui.input('#blai-ai-provider', 'openai', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    ui.input('#blai-ai-api-key', 'fixture-key');
    pending.resolve(Response.json({ data: [{ id: 'stale' }] }));
    assert.equal(await refresh, false);
    assert.equal(ui.state, 'idle');
    assert.equal(settings.aiRewrite.providerId, 'openai');
    assert.deepEqual(settings.aiRewrite.modelOptions, []);
    assert.equal(settings.aiRewrite.model, '');
});

test('saved API presets restore their own provider, URL lock and masked key without leaving a pending edit', async t => {
    const { settings, ui, apiSelect } = bindSavedSettings(t);
    t.after(installGlobals({ prompt: () => 'official' }));
    const switching = ui.input('#blai-ai-provider', 'openai', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    ui.input('#blai-ai-api-key', ' fixture-key ', 'change');
    await ui.click('#blai-ai-api-preset-new');
    assert.equal(apiSelect.selectedOptions[0].text, 'official');
    assert.equal(settings.aiRewrite.apiPresets.official.providerId, 'openai');
    assert.equal(ui.field('#blai-ai-api-key').value, 'fixture-key');
    await ui.input('#blai-ai-api-preset', 'test', 'change');
    assert.equal(ui.field('#blai-ai-provider').value, 'custom');
    assert.equal(ui.field('#blai-ai-base-url').readOnly, false);
    ui.click('#blai-ai-api-key-reveal');
    await ui.input('#blai-ai-api-preset', 'official', 'change');
    assert.equal(ui.field('#blai-ai-provider').value, 'openai');
    assert.equal(ui.field('#blai-ai-base-url').readOnly, true);
    assert.equal(ui.field('#blai-ai-base-url').value, 'https://api.openai.com/v1');
    assert.equal(ui.field('#blai-ai-api-key').type, 'password');
});

test('Luker templates leave model choice explicit, preserve manual input on an empty list and keep custom auto-selection', async t => {
    const previous = { ...getAppContext() };
    t.after(() => initAppContext(previous));
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'first' }] }));
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'deepseek', 'change');
    ui.input('#blai-ai-api-key', 'fixture-key');
    assert.equal(await ui.refresh(), true);
    assert.deepEqual(settings.aiRewrite.modelOptions, ['first']);
    assert.equal(settings.aiRewrite.model, '');
    assert.match(ui.field('#blai-ai-model').selectedOptions[0].text, /请选择模型/u);
    assert.equal(ui.field('#blai-ai-model-manual').hidden, false);
    fetch.mock.mockImplementationOnce(async () => Response.json({ data: [{ id: 'alpha' }, { id: 'deepseek-flash' }] }));
    assert.equal(await ui.refresh(), true);
    const model = ui.field('#blai-ai-model');
    assert.equal(model.options[0].value, 'deepseek-flash');
    assert.match(model.options[0].text, /推荐/u);
    assert.equal(settings.aiRewrite.model, '');
    assert.equal(model.options[1].value, 'alpha');
    ui.input('#blai-ai-model-manual', 'manual', 'change');
    fetch.mock.mockImplementationOnce(async () => Response.json({ data: [] }));
    assert.equal(await ui.refresh(), false);
    assert.equal(ui.state, 'failed');
    assert.equal(settings.aiRewrite.model, 'manual');
    const switching = ui.input('#blai-ai-provider', 'custom', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    ui.input('#blai-ai-base-url', 'https://fixture.invalid');
    ui.input('#blai-ai-api-key', 'fixture-key', 'change');
    assert.equal(await ui.refresh(), true);
    assert.equal(settings.aiRewrite.model, 'first');
});

test('Bailian allows verified workspace hosts and restores the old site when the switch is cancelled', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    let entry = 'llm-fixture.ap-northeast-1.maas.aliyuncs.com';
    t.after(installGlobals({ prompt: () => entry }));
    const ui = bindModelSettings(t);
    const site = '#blai-ai-endpoint';
    await ui.input('#blai-ai-provider', 'bailian', 'change');
    assert.equal(settings.aiRewrite.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    assert.match(ui.field('#blai-ai-endpoint-help').text, /Coding Plan/u);
    await ui.input(site, 'workspace', 'change');
    const selected = 'https://' + entry + '/compatible-mode/v1';
    assert.equal(ui.field(site).selectedOptions[0].value, selected);
    assert.equal(ui.field('#blai-ai-base-url').value, selected);
    assert.equal(ui.field('#blai-ai-base-url').readOnly, true);
    ui.input('#blai-ai-api-key', 'fixture');
    ui.input('#blai-ai-model-manual', 'qwen4-max', 'change');
    ui.input('#blai-ai-thinking-mode', 'xhigh', 'change');
    assert.match(ui.field('#blai-ai-sampling-preview').text, /思考 极高/u);
    entry = 'llm-other.cn-beijing.maas.aliyuncs.com';
    const cancel = ui.input(site, 'workspace', 'change');
    ui.click('#blai-risk-confirm-cancel');
    await cancel;
    assert.equal(ui.field(site).value, selected);
    assert.equal(settings.aiRewrite.apiKey, 'fixture');
    const change = ui.input('#blai-ai-provider', 'qwencloud', 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    assert.equal(settings.aiRewrite.apiKey, '');
    assert.equal(ui.field(site).options.length, 6);
    assert.match(settings.aiRewrite.baseUrl, /ap-southeast-1\.maas\.qwencloudapi\.com/u);
});

test('both Google templates distinguish off, minimal and model-specific effort modes', async t => {
    const { host } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    for (const provider of ['gemini', 'vertexai']) {
        await ui.input('#blai-ai-provider', provider, 'change');
        ui.input('#blai-ai-model-manual', 'gemini-2.5-flash', 'change');
        assert.deepEqual(modes(), ['default', 'none', 'low', 'medium', 'high']);
        ui.input('#blai-ai-thinking-mode', 'none', 'change');
        assert.match(ui.field('#blai-ai-sampling-preview').text, /思考 关闭|项目 ID/u);
        ui.input('#blai-ai-model-manual', 'gemini-3-flash-preview', 'change');
        assert.deepEqual(modes(), ['default', 'minimal', 'low', 'medium', 'high']);
        ui.input('#blai-ai-model-manual', 'gemini-3-pro-preview', 'change');
        assert.deepEqual(modes(), ['default', 'low', 'high']);
        ui.input('#blai-ai-model-manual', '', 'change');
    }
});

test('SiliconFlow site changes clear credentials and reset thinking levels for the selected model', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'siliconflow', 'change');
    assert.equal(settings.aiRewrite.baseUrl, 'https://api.siliconflow.cn/v1');
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    ui.input('#blai-ai-model-manual', 'Pro/zai-org/GLM-5.2', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'enabled', 'high', 'max']);
    ui.input('#blai-ai-thinking-mode', 'max', 'change');
    ui.input('#blai-ai-model-manual', 'Qwen/Qwen3-32B', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'enabled']);
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    ui.input('#blai-ai-model-manual', 'deepseek-ai/DeepSeek-R1', 'change');
    assert.deepEqual(modes(), ['default']);
    assert.equal(ui.field('.blai-ai-json-option').hidden, true);
    ui.input('#blai-ai-api-key', 'fixture');
    const site = 'https://api.siliconflow.com/v1';
    const change = ui.input('#blai-ai-endpoint', site, 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    assert.equal(settings.aiRewrite.baseUrl, site);
    assert.equal(settings.aiRewrite.apiKey, '');
    assert.equal(settings.aiRewrite.model, '');
});

test('OpenRouter refreshes full model slugs on SillyTavern and preserves the selected variant in a preset', async t => {
    const { host, settings } = installFakeHost();
    const apiurl = 'https://openrouter.ai/api/v1';
    const model = 'deepseek/deepseek-v4-flash:free';
    const getModelList = t.mock.fn(async () => ['openai/text-embedding-3-small', model, 'openrouter/auto']);
    installRewriteHost(t, { hasHelper: true }, host, { getModelList });
    t.after(installGlobals({ prompt: () => 'router' }));
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'openrouter', 'change');
    assert.equal(ui.field('#blai-ai-base-url').readOnly, true);
    ui.input('#blai-ai-api-key', 'fixture');
    await ui.refresh();
    assert.deepEqual(getModelList.mock.calls[0].arguments[0], { apiurl, key: 'fixture' });
    assert.deepEqual(settings.aiRewrite.modelOptions, [model, 'openrouter/auto']);
    assert.equal(settings.aiRewrite.model, '');
    ui.input('#blai-ai-model', model, 'change');
    ui.input('#blai-ai-thinking-mode', 'max', 'change');
    await ui.click('#blai-ai-api-preset-new');
    assert.equal(settings.aiRewrite.apiPresets.router.model, model);
    assert.equal(settings.aiRewrite.apiPresets.router.thinkingMode, 'max');
    assert.equal(settings.aiRewrite.apiPresets.router.providerId, 'openrouter');
});

test('Doubao accepts a manual endpoint ID and adjusts reasoning choices for known Seed models', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'volcengine', 'change');
    assert.equal(settings.aiRewrite.baseUrl, 'https://ark.cn-beijing.volces.com/api/v3');
    assert.match(ui.field('#blai-ai-provider-protocol').text, /Coding Plan/u);
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    ui.input('#blai-ai-model-manual', 'doubao-seed-2-2-turbo-261215', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'enabled', 'low', 'high', 'max']);
    ui.input('#blai-ai-thinking-mode', 'max', 'change');
    ui.input('#blai-ai-model-manual', 'doubao-seed-2-0-pro-260215', 'change');
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    assert.deepEqual(modes(), ['default', 'none', 'enabled', 'low', 'medium', 'high']);
    ui.input('#blai-ai-model-manual', 'ep-20260401-abcde', 'change');
    assert.equal(settings.aiRewrite.model, 'ep-20260401-abcde');
    assert.match(ui.field('#blai-ai-thinking-help').text, /接入点/u);
});

test('Grok offers only model-specific effort levels and never reuses a key on the alternate site', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'xai', 'change');
    assert.equal(settings.aiRewrite.baseUrl, 'https://api.x.ai/v1');
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    ui.input('#blai-ai-model-manual', 'grok-4.7-latest', 'change');
    assert.deepEqual(modes(), ['default', 'low', 'medium', 'high', 'xhigh']);
    ui.input('#blai-ai-thinking-mode', 'xhigh', 'change');
    ui.input('#blai-ai-model-manual', 'grok-4.3', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'low', 'medium']);
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    ui.input('#blai-ai-api-key', 'fixture');
    const change = ui.input('#blai-ai-endpoint', 'https://api.grok.com/v1', 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    assert.equal(settings.aiRewrite.baseUrl, 'https://api.grok.com/v1');
    assert.equal(settings.aiRewrite.apiKey, '');
});

test('OpenAI official selector refreshes efforts and clears unsupported selections on model changes', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    await ui.input('#blai-ai-provider', 'openai', 'change');
    ui.input('#blai-ai-model-manual', 'gpt-5.4', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'low', 'medium', 'high', 'xhigh']);
    ui.input('#blai-ai-thinking-mode', 'xhigh', 'change');
    assert.match(ui.field('#blai-ai-sampling-preview').text, /思考 极高/u);
    ui.input('#blai-ai-model-manual', 'o3-mini', 'change');
    assert.deepEqual(modes(), ['default', 'low', 'medium', 'high']);
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    ui.input('#blai-ai-model-manual', 'gpt-4o-mini', 'change');
    assert.deepEqual(modes(), ['default']);
    assert.equal(ui.field('#blai-ai-thinking-mode').disabled, true);
});

test('MiniMax shows shared subscription sites and only offers thinking controls supported by the model', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'minimax', 'change');
    assert.equal(settings.aiRewrite.baseUrl, 'https://api.minimax.cn/v1');
    assert.match(ui.field('#blai-ai-endpoint-help').text, /M Plan/u);
    assert.equal(ui.field('.blai-ai-json-option').hidden, true);
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    ui.input('#blai-ai-model-manual', 'MiniMax-M3', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'enabled']);
    ui.input('#blai-ai-model-manual', 'MiniMax-M4', 'change');
    assert.deepEqual(modes(), ['default', 'low', 'medium', 'high', 'xhigh', 'max']);
    ui.input('#blai-ai-thinking-mode', 'medium', 'change');
    assert.match(ui.field('#blai-ai-sampling-preview').text, /思考 中/u);
    ui.input('#blai-ai-model-manual', 'MiniMax-M4-Highspeed', 'change');
    ui.input('#blai-ai-api-key', 'sk-cp-' + 'fixture', 'change');
    assert.match(ui.field('#blai-ai-sampling-preview').text, /仅支持按量/u);
    ui.click('#blai-ai-api-key-clear');
    assert.doesNotMatch(ui.field('#blai-ai-sampling-preview').text, /仅支持按量/u);
});

test('direct API hints distinguish subscriptions and incompatible key input never reaches discovery', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
    const ui = bindModelSettings(t);
    const field = '#blai-ai-api-key';
    for (const [provider, hint] of [['openai', /ChatGPT/], ['anthropic', /Claude Code/], ['gemini', /AI Studio/]]) {
        await ui.input('#blai-ai-provider', provider, 'change');
        assert.match(ui.field('#blai-ai-provider-protocol').text, hint);
        const invalid = 'sk-sp-' + 'fixture';
        ui.input(field, invalid, 'input');
        assert.equal(settings.aiRewrite.apiKey, '');
        assert.equal(await ui.refresh(), false);
        ui.input(field, invalid, 'change');
        assert.equal(ui.field(field).value, '');
    }
    assert.equal(fetch.mock.callCount(), 0);
});

test('GLM site selector, thinking and JSON controls follow host and model changes', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'zai', 'change');
    const site = '#blai-ai-endpoint';
    const coding = 'https://api.z.ai/api/coding/paas/v4';
    assert.equal(ui.field(site).options.find(o => o.value === coding).disabled, true);
    await ui.input(site, coding, 'change');
    assert.equal(settings.aiRewrite.baseUrl, 'https://open.bigmodel.cn/api/paas/v4');
    const modes = () => ui.field('#blai-ai-thinking-mode').options.map(o => o.value);
    ui.input('#blai-ai-model-manual', 'glm-4.7-flash', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'enabled']);
    assert.equal(ui.field('.blai-ai-json-option').hidden, true);
    ui.input('#blai-ai-model-manual', 'glm-5.2', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'enabled', 'high', 'max']);
    ui.input('#blai-ai-thinking-mode', 'none', 'change');
    ui.input('#blai-ai-model-manual', 'glm-5.3-flash', 'change');
    assert.deepEqual(modes(), ['default', 'low', 'high', 'max']);
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    assert.equal(ui.field('.blai-ai-json-option').hidden, false);
    Object.assign(settings.aiRewrite, { baseUrl: coding, apiKey: 'fixture' });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
    assert.equal(await ui.refresh(), false);
    assert.match(ui.title, /SillyTavern/);
    assert.equal(fetch.mock.callCount(), 0);
});

test('SillyTavern explicitly selects the Z.AI Coding Plan site and never carries over a standard API key', async t => {
    const { host, settings } = installFakeHost();
    const getModelList = t.mock.fn(async () => ['glm-5.2', 'embedding-3']);
    installRewriteHost(t, { hasHelper: true }, host, { getModelList });
    const ui = bindModelSettings(t);
    const site = '#blai-ai-endpoint';
    const apiurl = 'https://api.z.ai/api/coding/paas/v4';
    await ui.input('#blai-ai-provider', 'zai', 'change');
    assert.ok(!ui.field(site).options.find(o => o.value === apiurl).disabled);
    ui.input('#blai-ai-api-key', 'standard');
    const change = ui.input(site, apiurl, 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    assert.equal(settings.aiRewrite.apiKey, '');
    ui.input('#blai-ai-api-key', 'plan');
    await ui.refresh();
    assert.deepEqual(getModelList.mock.calls[0].arguments[0], { apiurl, key: 'plan' });
    assert.deepEqual(settings.aiRewrite.modelOptions, ['glm-5.2']);
});

test('Kimi sites isolate keys, saved connections and pending status requests', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    t.after(installGlobals({ prompt: () => 'domestic' }));
    const ui = bindModelSettings(t);
    const site = '#blai-ai-endpoint';
    await ui.input('#blai-ai-provider', 'moonshot', 'change');
    assert.equal(ui.field(site).value, 'https://api.moonshot.cn/v1');
    assert.match(ui.field('#blai-ai-endpoint-help').text, /Kimi Code/u);
    ui.input('#blai-ai-model-manual', 'kimi-k3.2-flash', 'change');
    ui.input('#blai-ai-thinking-mode', 'xhigh', 'change');
    ui.input('#blai-ai-api-key', 'fixture');
    await ui.click('#blai-ai-api-preset-new');
    const pending = deferred();
    const fetch = t.mock.method(globalThis, 'fetch', () => pending.promise);
    const refresh = ui.refresh();
    assert.equal(JSON.parse(fetch.mock.calls[0].arguments[1].body).chat_completion_source, 'moonshot');
    const overseas = 'https://api.moonshot.ai/v1';
    const cancel = ui.input(site, overseas, 'change');
    ui.click('#blai-risk-confirm-cancel');
    await cancel;
    assert.equal(ui.field(site).value, 'https://api.moonshot.cn/v1');
    assert.equal(settings.aiRewrite.apiKey, 'fixture');
    const change = ui.input(site, overseas, 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    pending.resolve(Response.json({ data: [{ id: 'kimi-k3' }] }));
    assert.equal(await refresh, false);
    assert.equal(settings.aiRewrite.baseUrl, overseas);
    assert.equal(settings.aiRewrite.apiKey, '');
    assert.equal(settings.aiRewrite.model, '');
    assert.deepEqual(settings.aiRewrite.modelOptions, []);
    assert.equal(settings.aiRewrite.activeApiPreset, '');
    await ui.input('#blai-ai-api-preset', 'domestic', 'change');
    assert.equal(ui.field(site).value, 'https://api.moonshot.cn/v1');
    assert.equal(settings.aiRewrite.apiKey, 'fixture');
    assert.equal(settings.aiRewrite.thinkingMode, 'xhigh');
});

test('Luker identifies the direct API separately from the provider and restores Google AI Studio presets', async t => {
    const { host, settings } = installFakeHost();
    const reads = installRewriteHost(t, { luker: true }, host);
    t.after(installGlobals({ prompt: () => 'gem' }));
    const ui = bindModelSettings(t);
    const protocol = ui.field('#blai-ai-provider-protocol');
    await ui.input('#blai-ai-provider', 'deepseek', 'change');
    assert.match(protocol.text, /^DeepSeek API .*OpenAI 兼容对话补全/u);
    await ui.input('#blai-ai-provider', 'openai', 'change');
    assert.match(protocol.text, /^OpenAI API .*对话补全/u);
    await ui.input('#blai-ai-provider', 'gemini', 'change');
    assert.match(protocol.text, /^Gemini Developer API .*generateContent/u);
    ui.input('#blai-ai-model-manual', 'models/gemini-2.5-flash', 'change');
    ui.input('#blai-ai-json-mode', 'prompt', 'change');
    await ui.click('#blai-ai-api-preset-new');
    assert.equal(settings.aiRewrite.apiPresets.gem.model, 'gemini-2.5-flash');
    const switching = ui.input('#blai-ai-provider', 'anthropic', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    assert.match(protocol.text, /^Claude API .*Messages.*提示词/u);
    assert.equal(ui.field('.blai-ai-json-option').hidden, true);
    await ui.input('#blai-ai-api-preset', 'gem', 'change');
    assert.equal(ui.field('#blai-ai-provider').selectedOptions[0].text, 'Google AI Studio');
    assert.equal(ui.field('#blai-ai-base-url').value, 'https://generativelanguage.googleapis.com');
    assert.equal(settings.aiRewrite.providerId, 'gemini');
    assert.match(protocol.text, /^Gemini Developer API .*generateContent/u);
    assert.equal(ui.field('#blai-ai-json-mode').value, 'prompt');
    assert.equal(ui.field('.blai-ai-json-option').hidden, false);
    assert.equal(reads(), 0);
});

test('custom profiles show the matched format and keep settings in the API preset without changing the connection', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    t.after(installGlobals({ prompt: () => 'custom-options' }));
    const ui = bindModelSettings(t);
    const profile = '#blai-ai-custom-profile';
    const thinking = '#blai-ai-thinking-mode';
    assert.equal(ui.field(profile).value, 'raw');
    for (const id of ['xai', 'volcengine', 'openrouter', 'siliconflow']) {
        assert.ok(ui.field(profile).options.some(option => option.value === id), id);
    }
    assert.equal(ui.field('.blai-ai-json-option').hidden, false);
    ui.input('#blai-ai-base-url', 'https://fixture.invalid/v1');
    ui.input('#blai-ai-api-key', 'fixture');
    ui.input('#blai-ai-model-manual', 'proxy/deepseek-v4-pro', 'change');
    ui.input(profile, 'auto', 'change');
    assert.match(ui.field('#blai-ai-custom-help').text, /DeepSeek/);
    assert.deepEqual(ui.field(thinking).options.map(option => option.value), ['default', 'none', 'low', 'high', 'max']);
    ui.input(thinking, 'max', 'change');
    ui.input('#blai-ai-json-mode', 'prompt', 'change');
    ui.input('#blai-ai-custom-token-field', 'max_completion_tokens', 'change');
    ui.input('#blai-ai-max-tokens', '2500', 'change');
    assert.match(ui.field('#blai-ai-sampling-preview').text, /Max Completion Tokens 2500/u);
    await ui.click('#blai-ai-api-preset-new');
    ui.input(profile, 'anthropic', 'change');
    assert.equal(ui.field('.blai-ai-json-option').hidden, true);
    assert.equal(settings.aiRewrite.apiKey, 'fixture');
    assert.equal(settings.aiRewrite.model, 'proxy/deepseek-v4-pro');
    assert.equal(settings.aiRewrite.baseUrl, 'https://fixture.invalid/v1');
    assert.equal(settings.aiRewrite.apiPresets['custom-options'].customProfile, 'auto');
    assert.equal(settings.aiRewrite.apiPresets['custom-options'].thinkingMode, 'max');
    assert.equal(settings.aiRewrite.apiPresets['custom-options'].jsonMode, 'prompt');
    const switching = ui.input('#blai-ai-provider', 'gemini', 'change');
    ui.click('#blai-risk-confirm-ok');
    await switching;
    assert.equal(ui.field('.blai-ai-custom-option').hidden, true);
    assert.equal(settings.aiRewrite.customProfile, 'raw');
    assert.equal(settings.aiRewrite.customTokenField, 'auto');
    await ui.input('#blai-ai-api-preset', 'custom-options', 'change');
    assert.equal(ui.field(profile).value, 'auto');
    assert.equal(ui.field('#blai-ai-custom-token-field').value, 'max_completion_tokens');
    assert.equal(ui.field(thinking).value, 'max');
});

test('Claude thinking controls follow the model and host, reset invalid strengths and preserve presets', async t => {
    const { settings, host } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    t.after(installGlobals({ prompt: () => 'claude' }));
    const ui = bindModelSettings(t);
    const menu = '#blai-ai-thinking-mode';
    const modes = () => ui.field(menu).options.map(option => option.value);
    await ui.input('#blai-ai-provider', 'anthropic', 'change');
    ui.input('#blai-ai-model-manual', 'claude-opus-4-7', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);
    ui.input(menu, 'xhigh', 'change');
    await ui.click('#blai-ai-api-preset-new');
    assert.equal(settings.aiRewrite.apiPresets.claude.thinkingMode, 'xhigh');
    ui.input('#blai-ai-model-manual', 'claude-sonnet-4-5', 'change');
    assert.deepEqual(modes(), ['default', 'none', 'low', 'medium', 'high']);
    assert.equal(settings.aiRewrite.thinkingMode, 'default');
    assert.match(ui.field('#blai-ai-thinking-help').text, /预算/u);
    delete globalThis.Luker;
    ui.input('#blai-ai-model-manual', 'claude-opus-4-7', 'change');
    assert.deepEqual(modes(), ['default', 'enabled']);
    ui.input('#blai-ai-model-manual', 'claude-opus-5', 'change');
    assert.deepEqual(modes(), ['default']);
    assert.match(ui.field('#blai-ai-thinking-help').text, /兼容/u);
});

test('late Vertex model results cannot cross project, region or authentication changes on a replaced connection', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'vertexai', 'change');
    ui.input('#blai-ai-vertex-project', 'fixture-project', 'change');
    ui.input('#blai-ai-api-key', 'fixture-key');
    const original = settings.aiRewrite;
    let pending;
    t.mock.method(globalThis, 'fetch', () => pending.promise);
    for (const change of [{ vertexProject: 'other-project' }, { vertexRegion: 'europe-west4' }, { vertexAuth: 'express' }]) {
        settings.aiRewrite = structuredClone(original);
        pending = deferred();
        const refresh = ui.refresh();
        settings.aiRewrite = { ...original, ...change, modelOptions: [] };
        pending.resolve(Response.json({ data: [{ id: 'gemini-2.5-flash' }] }));
        assert.equal(await refresh, false);
        assert.deepEqual(settings.aiRewrite.modelOptions, []);
    }
});

test('Vertex auth switches clear credentials and manual model entry works without unsupported discovery', async t => {
    const { host, settings } = installFakeHost();
    installRewriteHost(t, { luker: true }, host);
    const ui = bindModelSettings(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'gemini-2.5-flash' }] }));
    await ui.input('#blai-ai-provider', 'vertexai', 'change');
    assert.equal(ui.field('.blai-ai-vertex-project').hidden, false);
    ui.input('#blai-ai-vertex-project', 'fixture-project', 'change');
    ui.input('#blai-ai-vertex-region', 'us-central1', 'change');
    ui.input('#blai-ai-api-key', 'fixture-key');
    assert.equal(await ui.refresh(), true);
    const change = ui.input('#blai-ai-vertex-auth', 'express', 'change');
    ui.click('#blai-risk-confirm-ok');
    await change;
    assert.equal(settings.aiRewrite.apiKey, '');
    assert.deepEqual(settings.aiRewrite.modelOptions, []);
    assert.equal(ui.field('.blai-ai-vertex-project').hidden, true);
    ui.input('#blai-ai-api-key', 'new-fixture');
    assert.equal(ui.field('#blai-ai-model-fetch').disabled, true);
    assert.equal(await ui.refresh(), false);
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(ui.field('#blai-ai-model-manual').hidden, false);
    assert.match(ui.field('#blai-ai-provider-protocol').text, /generateContent/u);
});

test('plain SillyTavern discovers Gemini models through TavernHelper with the compatible address', async t => {
    const previous = { ...getAppContext() };
    t.after(() => initAppContext(previous));
    const { host } = installFakeHost();
    const getModelList = t.mock.fn(async () => ['fixture-model']);
    installRewriteHost(t, { hasHelper: true }, host, { getModelList });
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
    const ui = bindModelSettings(t);
    await ui.input('#blai-ai-provider', 'gemini', 'change');
    ui.input('#blai-ai-api-key', 'fixture-key');
    assert.equal(getModelList.mock.callCount(), 0);
    assert.equal(await ui.refresh(), true);
    assert.deepEqual(getModelList.mock.calls.map(call => call.arguments), [
        [{ apiurl: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'fixture-key' }],
    ]);
    assert.equal(fetch.mock.callCount(), 0);
});

test('manual model entry keeps focus on partial matches and connection edits invalidate the list only once', t => {
    const { settings, ui, model, apiSelect, badge } = bindSavedSettings(t);
    const [api] = apiSelect.selectedOptions;
    const options = model.options;
    const manual = ui.field('#blai-ai-model-manual');
    const writes = badge.writes;
    ui.input('#blai-ai-model', '', 'change');
    ui.input('#blai-ai-model-manual', 'beta');
    assert.equal(manual.hidden, false);
    ui.input('#blai-ai-model-manual', 'beta-extra');
    assert.equal(settings.aiRewrite.model, 'beta-extra');
    assert.equal(api.text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.input('#blai-ai-model', 'alpha', 'change');
    assert.equal(manual.hidden, true);
    assert.equal(api.text, 'test');
    assert.equal(model.options, options);
    ui.input('#blai-ai-api-key', 'fixture-key', 'change');
    assert.deepEqual(settings.aiRewrite.modelOptions, ['alpha', 'beta']);
    ui.input('#blai-ai-api-key', '');
    assert.equal(ui.state, 'missing');
    assert.deepEqual(settings.aiRewrite.modelOptions, []);
    assert.equal(model.hidden, true);
    assert.equal(manual.hidden, false);
    assert.equal(manual.value, 'alpha');
    const cleared = model.options;
    ui.input('#blai-ai-api-key', 'new-key');
    ui.input('#blai-ai-base-url', 'http://fixture.invalid');
    assert.equal(ui.field('#blai-ai-http-warning').hidden, false);
    assert.equal(ui.state, 'idle');
    assert.equal(model.options, cleared);
    assert.equal(apiSelect.selectedOptions[0], api);
    assert.equal(api.text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    assert.equal(badge.writes, writes);
});

test('request option validation follows parameters and streaming without rewriting the ruleset status', t => {
    const { ui, apiSelect, badge } = bindSavedSettings(t);
    const writes = badge.writes;
    const [api] = apiSelect.selectedOptions;
    const extra = ui.field('#blai-ai-additional-parameters');
    const advanced = ui.field('#blai-ai-request-options');
    const state = ui.field('#blai-ai-request-options-state');
    assert.equal(state.text, '未设置');
    assert.ok(!advanced.open);
    ui.input('#blai-ai-additional-parameters', '{"stream":true}');
    assert.equal(state.text, '配置有误');
    assert.equal(advanced.open, true);
    assert.equal(extra['aria-invalid'], 'true');
    assert.equal(api.text, 'test');
    assert.equal(ui.field('#blai-ai-api-preset-state').text, '未保存');
    ui.field('#blai-ai-streaming-enabled').checked = true;
    ui.input('#blai-ai-streaming-enabled', '', 'change');
    assert.equal(extra['aria-invalid'], 'false');
    assert.equal(state.text, '已设置');
    assert.equal(advanced.open, true);
    advanced.open = false;
    ui.input('#blai-ai-excluded-parameters', 'stream');
    assert.equal(advanced.open, true);
    assert.equal(extra['aria-invalid'], 'true');
    assert.equal(badge.writes, writes);
});

for (const [name, environment] of rewriteHosts) {
    const { luker } = environment;
    test(`${name} refreshes models via ${luker ? 'the host' : 'TavernHelper'} while the prompt and model are edited`, async t => {
        const previous = { ...getAppContext() };
        t.after(() => initAppContext(previous));
        const { host, settings } = installFakeHost();
        const baseUrl = 'https://fixture.invalid/v1/';
        const apiKey = 'fixture-key';
        Object.assign(settings.aiRewrite, { enabled: true, baseUrl, apiKey, modelOptions: ['stale'] });
        const getModelList = t.mock.fn(async () => ['helper-model']);
        const reads = installRewriteHost(t, environment, host, { getModelList });
        const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'host-model' }] }));
        const ui = bindModelSettings(t);
        const refresh = ui.refresh();
        assert.equal(ui.state, 'checking');
        ui.input('#blai-ai-prompt', 'edited prompt');
        ui.input('#blai-ai-model-manual', 'manual-model');
        await refresh;
        assert.equal(ui.state, 'ok');
        assert.equal(settings.aiRewrite.promptTemplate, 'edited prompt');
        assert.equal(settings.aiRewrite.model, 'manual-model');
        assert.deepEqual(settings.aiRewrite.modelOptions, [luker ? 'host-model' : 'helper-model']);
        assert.match(ui.title, /manual-model/u);
        if (luker) {
            assert.equal(reads(), 0);
            assert.equal(fetch.mock.callCount(), 1);
            assert.equal(fetch.mock.calls[0].arguments[0], '/api/backends/chat-completions/status');
        } else {
            assert.equal(fetch.mock.callCount(), 0);
            assert.equal(getModelList.mock.callCount(), 1);
            assert.deepEqual(getModelList.mock.calls[0].arguments, [{ apiurl: baseUrl, key: apiKey }]);
        }
    });
}

test('a late Luker model list cannot overwrite a newer connection or its status', async t => {
    const previous = { ...getAppContext() };
    t.after(() => initAppContext(previous));
    const { host, settings } = installFakeHost();
    Object.assign(settings.aiRewrite, { enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key' });
    installRewriteHost(t, { luker: true }, host);
    const first = deferred();
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'current' }] }));
    fetch.mock.mockImplementationOnce(() => first.promise);
    const ui = bindModelSettings(t);
    const olderRequest = ui.refresh();
    ui.input('#blai-ai-api-key', 'other-key');
    assert.equal(ui.state, 'idle');
    await ui.refresh();
    assert.deepEqual(settings.aiRewrite.modelOptions, ['current']);
    first.resolve(Response.json({ data: [{ id: 'stale' }, { id: 'other' }] }));
    await olderRequest;
    assert.deepEqual(settings.aiRewrite.modelOptions, ['current']);
    assert.equal(ui.state, 'ok');
    assert.match(ui.title, /1 个模型/u);

    const pending = ui.refresh();
    settings.aiRewrite = { ...settings.aiRewrite, baseUrl: 'https://other.invalid', modelOptions: [] };
    await pending;
    assert.equal(ui.state, 'idle');
    assert.deepEqual(settings.aiRewrite.modelOptions, []);
});

test('model proxy normalizes model IDs and sends custom authorization with host headers', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
        return Response.json({ data: [{ id: ' model-b ' }, { name: 'model-a' }, { id: 'model-b' }, {}, null] });
    });
    const models = await requestAiModelListViaProxy(
        { apiurl: 'https://fixture.invalid/v1/', key: 'fixture-key' },
        { getRequestHeaders: () => ({ 'X-Test': 'fixture-csrf' }) },
    );
    assert.deepEqual(models, ['model-a', 'model-b']);
    assert.equal(fetch.mock.callCount(), 1);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, '/api/backends/chat-completions/status');
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-cache');
    assert.deepEqual(options.headers, { 'X-Test': 'fixture-csrf' });
    const body = JSON.parse(options.body);
    assert.equal(body.chat_completion_source, 'custom');
    assert.equal(body.custom_url, 'https://fixture.invalid/v1');
    assert.equal(JSON.parse(body.custom_include_headers).Authorization, 'Bearer fixture-key');
    assert.equal(Object.hasOwn(body, 'proxy_password'), false);
});

test('Luker model discovery rejects unsuccessful or malformed responses', async () => {
    const previousFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => new Response('', { status: 403 });
        await assert.rejects(requestAiModelListViaProxy({ apiurl: 'https://fixture.invalid/v1', key: 'fixture-key' }, { getRequestHeaders() { return {}; } }), /HTTP 403/u);
        globalThis.fetch = async () => Response.json({ data: 'invalid' });
        await assert.rejects(requestAiModelListViaProxy({ apiurl: 'https://fixture.invalid/v1', key: 'fixture-key' }, { getRequestHeaders() { return {}; } }), /模型列表格式/u);
        globalThis.fetch = async () => { throw new Error('Network failure fixture-key'); };
        await assert.rejects(requestAiModelListViaProxy({ apiurl: 'https://fixture.invalid/v1', key: 'fixture-key' }, { getRequestHeaders() { return {}; } }), /模型列表拉取失败/u);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test('communication snapshots redact API keys and custom request headers', () => {
    const snapshot = snapshotAiCommunicationRequest({
        custom_api: { key: 'fixture-key', model: 'fixture-model' },
        custom_include_headers: JSON.stringify({ Authorization: 'Bearer fixture-key', 'X-Secret': 'fixture-key' }),
        ordered_prompts: [{ role: 'user', content: 'Neutral fixture' }],
    });
    assert.doesNotMatch(snapshot, /fixture-key/u);
    assert.match(snapshot, /\[REDACTED\]/u);
    assert.match(snapshot, /fixture-model/u);
});

test('saved chat integrity updates only the matching live character chat', () => {
    const context = {
        characters: [{ avatar: 'fixture.png' }],
        characterId: 0,
        chatId: 'fixture-chat',
        chat: [],
        chatMetadata: { integrity: 'old' },
    };
    assert.equal(applySavedChatIntegrity(context, 'fixture.png', 'fixture-chat', { ok: true, integrity: 'new' }), true);
    assert.equal(context.chatMetadata.integrity, 'new');
    assert.equal(applySavedChatIntegrity(context, 'other.png', 'fixture-chat', { ok: true, integrity: 'changed' }), false);
    assert.equal(context.chatMetadata.integrity, 'new');
    assert.equal(applySavedChatIntegrity(context, 'fixture.png', 'fixture-chat', { ok: false, integrity: 'rejected' }), false);
    assert.equal(context.chatMetadata.integrity, 'new');
});

test('TauriTavern adaptation is fully removed', () => {
    assert.equal(existsSync(new URL('../src/integrations/tauriTavern.js', import.meta.url)), false);
    for (const path of ['../index.js', '../src/aiRewrite/generation.js', '../src/chat/display.js', '../src/chat/persistence.js', '../src/diagnostics/view.js', '../README.md']) {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /TauriTavern|__TAURITAVERN__|data-tt-mobile-surface/u, path);
    }
});
