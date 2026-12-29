import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installGlobals } from './helpers/globals.mjs';
import { makeRewriteSettings } from './helpers/host.mjs';
import { writeMessageDiffProgram } from '../src/diff/messageMeta.js';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName } from '../src/settings/defaults.js';
import { bindRuleEvents } from '../src/rules/events.js';
import { rulesUiState } from '../src/rules/state.js';
import { isModalOpen } from '../src/ui/modal.js';
import { openSingleRuleModal } from '../src/rules/editorView.js';
import { installUiFlowFixture } from './helpers/ui-flows.mjs';

test('the rule check shows scope failures locally without changing the reply', t => {
    const fixture = installUiFlowFixture(t);
    const settings = fixture.settings;
    settings.aiRewrite = { enabled: true, xmlScopeTag: 'body' };
    const chat = [{ is_user: false, mes: 'private' }, { is_user: true, mes: '<body>ignored</body>' }];
    initAppContext({ chat });
    const before = structuredClone({ chat, settings });
    bindRuleEvents();
    fixture.click('#blai-check-ai-rules');
    const reportSummary = $('#blai-rule-report-summary').text();
    assert.match(reportSummary, /未找到完整 <body>/u);
    assert.match(reportSummary, /改写配置 → 日常 AI 改写.*正文标签/u);
    assert.doesNotMatch(reportSummary, /private|ignored/u);
    assert.deepEqual({ chat, settings }, before);
    assert.deepEqual(fixture.saves, []);
});

test('inspection follows the manual Swipe source and separates overlapping rules from distinct positions', t => {
    const fixture = installUiFlowFixture(t);
    const aiRule = (target, instruction) => ({
        rewriteMode: 'ai', targets: [target], replacements: ['first', 'second'], aiPromptTemplate: instruction,
    });
    const settings = makeRewriteSettings([
        aiRule('甲', 'one'), aiRule('甲乙', 'two'), aiRule('丙', 'three'),
        { ...aiRule('甲', 'disabled'), enabled: false },
    ], { apiKey: '', xmlScopeTag: 'content', protectXmlComments: true });
    const message = { is_user: false, swipe_id: 1, swipes: ['other', 'clean'], mes: 'clean' };
    writeMessageDiffProgram(message, 'swipe:1', '<content>甲乙。甲和丙。甲甲。<!--甲乙-->private</content>甲乙。', 'clean');
    const chat = [message, { is_user: true, mes: 'ignored' }];
    initAppContext({ chat, extension_settings: { [extensionName]: settings } });
    const before = structuredClone({ chat, settings });
    bindRuleEvents();
    const random = t.mock.method(Math, 'random', () => 0.5);
    fixture.click('#blai-check-ai-rules');
    const reportSummary = $('#blai-rule-report-summary').text();
    assert.match(reportSummary, /保留的原文/u);
    assert.match(reportSummary, /API 未配齐/u);
    assert.match(reportSummary, /3 条 AI 规则.*3 个目标/u);
    assert.match(reportSummary, /目标 1.*范围重叠.*Fixture.*1、2/u);
    assert.match(reportSummary, /目标 2.*不同位置.*Fixture.*1、3/u);
    assert.doesNotMatch(reportSummary, /目标 3|甲|private|first|second|ignored|one|two|fixture-model/u);
    assert.equal(random.mock.callCount(), 0);
    assert.deepEqual({ chat, settings }, before);
    assert.deepEqual(fixture.saves, []);
});

for (const [chat, expected] of [
    [[{ is_user: true, mes: 'ignored' }], /暂无助手回复/u],
    [[{ is_user: false, mes: ' ' }], /目标消息为空/u],
    [[{ is_user: false, mes: 'other' }], /未命中 AI 改写规则/u],
]) {
    test(`local rule inspection distinguishes empty or unmatched replies (${expected.source})`, t => {
        const fixture = installUiFlowFixture(t);
        initAppContext({ chat, extension_settings: { [extensionName]: makeRewriteSettings([]) } });
        bindRuleEvents();
        fixture.click('#blai-check-ai-rules');
        assert.match($('#blai-rule-report-summary').text(), expected);
        assert.deepEqual(fixture.saves, []);
    });
}

test('inspection separates missing AI instructions and distinct groups with the same subrule number', t => {
    const fixture = installUiFlowFixture(t);
    t.after(installGlobals({ Luker: { getContext() {} } }));
    const ai = { rewriteMode: 'ai', targets: ['甲'], aiPromptTemplate: 'one' };
    const settings = makeRewriteSettings([ai], { autoTriggerEnabled: false });
    settings.rules.push({ name: '<Group>', subRules: [{ ...ai, aiPromptTemplate: ' ' }] });
    const chat = [{ is_user: false, mes: '甲。'.repeat(6) }];
    initAppContext({ chat, extension_settings: { [extensionName]: settings } });
    bindRuleEvents();
    fixture.click('#blai-check-ai-rules');
    const text = $('#blai-rule-report-summary').text();
    assert.match(text, /AI 手动/u);
    assert.match(text, /1 条没有 AI 指令/u);
    assert.match(text, /多规则命中 6 个目标/u);
    assert.match(text, /目标 5.*Fixture 1，<Group> 1/u);
    assert.doesNotMatch(text, /目标 6/u);
    assert.match(text, /仅列出前 5 个/u);
    assert.equal($('#blai-rule-report-summary').html(), '');
    assert.deepEqual(fixture.saves, []);
});

test('rule search submits replacement text, clears the query and closes without saving', t => {
    const fixture = installUiFlowFixture(t);
    bindRuleEvents();
    fixture.click('#blai-preset-search');
    $('#blai-rule-search-input').val(' NEW ');
    fixture.click('#blai-rule-search-submit');
    assert.match($('#blai-rule-search-body').html(), /blai-rule-search-result-card/u);
    assert.match($('#blai-rule-search-body').html(), /Group/u);
    fixture.click('#blai-rule-search-clear');
    assert.equal($('#blai-rule-search-input').val(), '');
    assert.doesNotMatch($('#blai-rule-search-body').html(), /blai-rule-search-result-card/u);
    fixture.click('#blai-rule-search-back');
    assert.equal(isModalOpen('#blai-rule-search-modal'), false);
    assert.equal(fixture.saves.length, 0);
});

test('group names yield one editor shortcut, independent field hits keep original indices and filters show matching rules', t => {
    const fixture = installUiFlowFixture(t);
    fixture.settings.rules = [
        { name: '<雨巷>', enabled: false, subRules: [
            { targets: ['first'], replacements: ['second'], aiPromptTemplate: '雨巷' },
            { targets: ['other'], replacements: ['hidden'] },
            { targets: ['light'], rewriteMode: 'ai', aiPromptTemplate: '雨巷 private' },
        ] },
        { name: '雨巷空组', subRules: [] },
    ];
    bindRuleEvents();
    fixture.click('#blai-preset-search');
    fixture.click('#blai-rule-filter-reset');
    $('#blai-rule-search-input').val('雨巷');
    fixture.click('#blai-rule-search-submit');
    const results = () => $('#blai-rule-search-body').html();
    assert.equal(results().match(/blai-rule-search-result-card/g)?.length, 3);
    assert.equal(results().match(/data-action="group"/g)?.length, 2);
    assert.match(results(), /&lt;雨巷&gt;.*3 条.*已停用/su);
    assert.match(results(), /第 3 条.*匹配改写要求/su);
    assert.match(results(), /雨巷空组.*0 条/su);
    assert.doesNotMatch(results(), /<雨巷>|private|first|other|第 0 条/u);
    const action = '#blai-rule-search-modal .blai-rule-search-menu-item';
    $(action).data('action', 'group').attr('data-rule-index', 1).attr('data-subrule-index', -1);
    fixture.click(action);
    assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
    assert.equal($('#blai-edit-name').val(), '雨巷空组');
    fixture.escape();
    assert.equal(isModalOpen('#blai-rule-search-modal'), true);
    assert.equal($('#blai-rule-search-input').val(), '雨巷');
    $('#blai-rule-filter-kind').val('program');
    fixture.change('#blai-rule-filter-kind');
    assert.match(results(), /第 1 条.*第 2 条/su);
    assert.doesNotMatch(results(), /第 3 条|雨巷空组|data-action="group"/u);
    $('#blai-rule-filter-state').val('enabled');
    fixture.change('#blai-rule-filter-state');
    assert.match(results(), /未找到匹配规则/u);
    fixture.click('#blai-rule-search-back');
    assert.deepEqual(fixture.saves, []);
});

test('IME confirmation and transient empty input do not submit pinyin or clear the previous results', t => {
    const fixture = installUiFlowFixture(t);
    const bindings = t.mock.method($(document), 'on');
    bindRuleEvents();
    fixture.click('#blai-preset-search');
    const input = $('#blai-rule-search-input');
    const emit = (type, event) => {
        const handler = bindings.mock.calls.find(({ arguments: [events, selector] }) =>
            selector === '#blai-rule-search-input' && events.split(' ').includes(type)).arguments[2];
        handler.call(input[0], event);
    };
    input.val('old');
    fixture.click('#blai-rule-search-submit');
    input.val('');
    emit('input', { originalEvent: { isComposing: true } });
    assert.equal(rulesUiState.ruleSearchKeyword, 'old');
    input.val('pin');
    const preventDefault = t.mock.fn();
    emit('keydown', { key: 'Enter', keyCode: 229, preventDefault });
    emit('keydown', { key: 'Enter', originalEvent: { isComposing: true }, preventDefault });
    assert.equal(preventDefault.mock.callCount(), 0);
    assert.equal(rulesUiState.ruleSearchKeyword, 'old');
    input.val('拼');
    emit('compositionend', {});
    assert.equal(rulesUiState.ruleSearchDraftKeyword, '拼');
    assert.equal(rulesUiState.ruleSearchKeyword, 'old');
    emit('keydown', { key: 'Enter', preventDefault });
    assert.equal(preventDefault.mock.callCount(), 1);
    assert.equal(rulesUiState.ruleSearchKeyword, '拼');
    fixture.click('#blai-rule-search-back');
    assert.deepEqual(fixture.saves, []);
});

for (const returnMode of ['subrule', 'group']) {
    test(`saving a search edit queues the changed mapping once and returns to search (${returnMode})`, t => {
        const fixture = installUiFlowFixture(t);
        bindRuleEvents();
        fixture.click('#blai-preset-search');
        $('#blai-rule-search-input').val('old');
        fixture.click('#blai-rule-search-submit');
        const menuItem = '#blai-rule-search-modal .blai-rule-search-menu-item';
        $(menuItem).data('action', returnMode).attr('data-rule-index', 0).attr('data-subrule-index', 0);
        fixture.click(menuItem);
        if (returnMode === 'group') openSingleRuleModal(0);
        assert.equal(isModalOpen('#blai-subrule-edit-modal'), true);
        $('#blai-modal-sub-target').val('edited');
        $('#blai-modal-sub-rep').val('replacement');
        fixture.click('#blai-modal-sub-save');
        assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
        if (returnMode === 'group') {
            assert.deepEqual(fixture.saves, []);
            assert.equal(isModalOpen('#blai-rule-edit-modal'), true);
            assert.equal(isModalOpen('#blai-rule-search-modal'), false);
            fixture.click('#blai-edit-save');
        }
        assert.equal(fixture.saves.length, 1);
        const [mapping] = fixture.saves[0].rules[0].subRules;
        assert.deepEqual(mapping.targets, ['edited']);
        assert.deepEqual(mapping.replacements, ['replacement']);
        assert.equal(isModalOpen('#blai-rule-edit-modal'), false);
        assert.equal(isModalOpen('#blai-rule-search-modal'), true);
        assert.equal(document.activeElement.id, 'blai-rule-search-input');
        assert.equal(rulesUiState.editorReturnMode, '');
    });
}

test('search combines group, remark, AI requirements, effective status and delete risk', t => {
    const fixture = installUiFlowFixture(t);
    fixture.settings.rules = [{ name: 'Alpha', enabled: false, subRules: [
        { remark: '<sample>', rewriteMode: 'ai', aiPromptTemplate: 'private requirement', targets: ['word'], replacements: [] },
        { targets: ['unrelated'], replacements: ['safe'] },
    ] }];
    bindRuleEvents();
    fixture.click('#blai-preset-search');
    const results = () => $('#blai-rule-search-body').html();
    for (const keyword of ['alpha', 'sample', 'requirement']) {
        $('#blai-rule-search-input').val(keyword);
        fixture.click('#blai-rule-search-submit');
        assert.match(results(), /&lt;sample&gt;/u);
        assert.doesNotMatch(results(), /private requirement|<sample>/u);
    }
    $('#blai-rule-search-input').val('');
    $('#blai-rule-filter-kind').val('ai');
    $('#blai-rule-filter-state').val('enabled');
    fixture.click('#blai-rule-search-submit');
    assert.doesNotMatch(results(), /sample/u);
    $('#blai-rule-filter-state').val('disabled');
    $('#blai-rule-filter-risk').val('risk');
    fixture.click('#blai-rule-search-submit');
    assert.match(results(), /回退/u);
    assert.doesNotMatch(results(), /unrelated/u);
    assert.deepEqual(fixture.saves, []);
});

test('combined check uses retained program source even without AI body, returns locations only', t => {
    const fixture = installUiFlowFixture(t);
    const settings = makeRewriteSettings([], { xmlScopeTag: 'body' });
    settings.rules = [{ name: 'Group', subRules: [
        { mode: 'text', targets: ['private'], replacements: ['x', 'y'] },
        { mode: 'text', targets: ['private'], enabled: false },
    ] }];
    const message = { is_user: false, swipe_id: 0, mes: 'clean', swipes: ['clean'] };
    writeMessageDiffProgram(message, 'swipe:0', 'private private', 'clean');
    initAppContext({ chat: [message], extension_settings: { [extensionName]: settings } });
    const before = structuredClone(message);
    bindRuleEvents();
    const random = t.mock.method(Math, 'random', () => 0.1);
    fixture.click('#blai-check-ai-rules');
    const summary = $('#blai-rule-report-summary').text();
    assert.match(summary, /程序规则 1 条/u);
    assert.match(summary, /未找到完整/u);
    assert.match($('#blai-rule-report-details').html(), /第 1 条/u);
    assert.doesNotMatch(summary + $('#blai-rule-report-details').html(), /private|clean|第 2 条/u);
    assert.equal(random.mock.callCount(), 0);
    assert.deepEqual(message, before);
    assert.deepEqual(fixture.saves, []);
});

test('duplicate filtering respects active groups and matching mode, clearing text preserves filters', t => {
    const fixture = installUiFlowFixture(t);
    fixture.settings.rules[0].subRules = ['simple', 'text', 'simple', 'simple'].map((mode, i) => ({
        mode, targets: ['repeat'], remark: 'entry' + i, enabled: i !== 3, replacements: ['x'],
    }));
    bindRuleEvents();
    fixture.click('#blai-preset-search');
    $('#blai-rule-filter-risk').val('repeat');
    $('#blai-rule-search-input').val('entry0');
    fixture.click('#blai-rule-search-submit');
    const results = () => $('#blai-rule-search-body').html();
    assert.doesNotMatch(results(), /entry2/u);
    fixture.click('#blai-rule-search-clear');
    assert.match(results(), /entry0.*entry2/su);
    assert.doesNotMatch(results(), /entry1|entry3/u);
    fixture.click('#blai-rule-filter-reset');
    assert.equal($('#blai-rule-filter-risk').val(), '');
});

test('program and AI checks locate independent rules on the same message without exposing chat text', t => {
    const fixture = installUiFlowFixture(t);
    const settings = makeRewriteSettings([], { xmlScopeTag: 'body' });
    settings.rules = [{ name: '<Group>', subRules: [
        { mode: 'text', targets: ['alpha'], replacements: ['beta'] },
        { mode: 'text', targets: ['beta'], replacements: ['gamma'] },
        { mode: 'text', targets: ['alpha'], rewriteMode: 'ai', aiPromptTemplate: 'secret' },
    ] }];
    const message = { is_user: false, mes: '<body>alpha</body>' };
    initAppContext({ chat: [message], extension_settings: { [extensionName]: settings } });
    bindRuleEvents();
    fixture.click('#blai-check-ai-rules');
    const html = $('#blai-rule-report-details').html();
    assert.match(html, /程序规则命中.*第 1 条.*AI 规则命中.*第 3 条/su);
    assert.doesNotMatch(html, /第 2 条|secret|alpha|<Group>/u);
    assert.match(html, /&lt;Group&gt;/u);
    $('.blai-report-locate').data('index', 0).data('sub-index', 2);
    fixture.click('.blai-report-locate');
    assert.equal($('#blai-modal-sub-ai-prompt').val(), 'secret');
    assert.deepEqual(fixture.saves, []);
});
