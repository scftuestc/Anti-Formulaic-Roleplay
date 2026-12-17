import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderPromptPure } from '../src/aiRewrite/planning.js';
import { initAppContext } from '../src/host/appContext.js';
import {
    aiRewritePromptProtocolVersion,
    defaultAiRewritePrompt,
    defaultAiRewriteSettings,
    defaultSettings,
    extensionName,
    isKnownBuiltInAiRewritePrompt,
    migrateKnownAiRewritePrompt,
    needsCustomGlobalPromptMigrationConfirmation,
    protocol8AiRewritePrompt,
} from '../src/settings/defaults.js';
import { migrateOldData } from '../src/settings/migration.js';

function initSettings(settings) {
    initAppContext({
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
        chat: [],
        getSillyTavernContext: () => ({}),
    });
}

test('the installed default global prompt is the built-in protocol 9 contract', () => {
    assert.ok(aiRewritePromptProtocolVersion >= 9);
    assert.equal(defaultAiRewriteSettings.promptProtocolVersion, aiRewritePromptProtocolVersion);
    assert.equal(defaultAiRewriteSettings.promptTemplate, defaultAiRewritePrompt);
    assert.equal(defaultSettings.aiRewrite.promptTemplate, defaultAiRewritePrompt);
    assert.match(defaultAiRewritePrompt, /\{\{rewriteRulesJson\}\}/u);
    assert.match(defaultAiRewritePrompt, /\{\{annotatedSource\}\}/u);
    assert.doesNotMatch(defaultAiRewritePrompt, /\{\{localFallbackCandidatesJson\}\}/u);

    for (const phrase of [
        'rules 属性缺失或为空的目标没有适用规则',
        '规则的明确要求优先于本提示中与它冲突的保留或自然化要求',
        '不得新增破折号',
        '原文已有的破折号保持原样',
        '<locked_context>',
        '同一个目标内',
    ]) {
        assert.ok(defaultAiRewritePrompt.includes(phrase), `missing prompt clause: ${phrase}`);
    }
    assert.doesNotMatch(defaultAiRewritePrompt, /绝对禁止输出改写后出现破折号/u);
});

test('the default prompt renders rules, annotated source and the response guard', () => {
    const settings = structuredClone(defaultSettings);
    const aiSettings = { ...defaultAiRewriteSettings };
    const item = {
        id: 'hit-1',
        segmentIndex: 0,
        start: 0,
        end: 2,
        relativeStart: 0,
        text: '原文',
        matches: [{
            ruleIndex: 0,
            subRuleIndex: 0,
            aiPromptTemplate: '去掉套路表达',
            matchedText: '原文',
            relativeStart: 0,
            mode: 'text',
            replacements: [],
            captures: [],
            groups: null,
            start: 0,
        }],
    };

    const prompt = renderPromptPure('原文', [item], settings, aiSettings, defaultAiRewritePrompt);

    assert.ok(prompt.includes('<rewrite_target id="hit-1" rules="r1">原文</rewrite_target>'));
    assert.ok(prompt.includes('"r1":"去掉套路表达"'));
    assert.match(prompt, /【最终输出格式】/u);
    assert.match(prompt, /本次 id：\["hit-1"\]/u);
    const later = renderPromptPure('原文', [{ ...item, id: 'hit-21' }], settings, aiSettings);
    assert.ok(later.includes('{"hit-21":"改写结果"}'));
    assert.ok(!later.includes('"hit-1"'));
});

test('the default template inserts rule JSON and source literally without re-expanding either', () => {
    const text = '保留 $&、$$ 和 {{rewriteRulesJson}}';
    const instruction = '保留 $&、$$ 和 {{annotatedSource}}';
    const item = { id: 'hit-1', start: 0, end: text.length, matches: [{ aiPromptTemplate: instruction }] };
    const prompt = renderPromptPure(text, [item], defaultSettings, defaultAiRewriteSettings);
    const rules = prompt.match(/<rewrite_rules>\s*(\{.*\})\s*<\/rewrite_rules>/u);
    assert.deepEqual(JSON.parse(rules[1]), { r1: instruction });
    assert.ok(prompt.includes('<rewrite_target id="hit-1" rules="r1">' + text + '</rewrite_target>'));
    assert.equal(prompt.match(/<rewrite_target id=/gu).length, 1);
});

test('the protocol 8 built-in prompt migrates to the current default', () => {
    assert.notEqual(protocol8AiRewritePrompt, defaultAiRewritePrompt);
    assert.equal(isKnownBuiltInAiRewritePrompt(protocol8AiRewritePrompt), true);
    assert.equal(isKnownBuiltInAiRewritePrompt(protocol8AiRewritePrompt.replace(/\n/gu, '\r\n')), true);
    assert.equal(migrateKnownAiRewritePrompt(protocol8AiRewritePrompt), defaultAiRewritePrompt);
    assert.equal(migrateKnownAiRewritePrompt(defaultAiRewritePrompt), defaultAiRewritePrompt);
    assert.equal(isKnownBuiltInAiRewritePrompt('my custom prompt'), false);
});

test('custom prompts still require the one-time migration decision', () => {
    assert.equal(needsCustomGlobalPromptMigrationConfirmation({
        promptTemplate: 'my custom prompt',
        globalPromptMigrationDecisionMade: false,
    }), true);
    assert.equal(needsCustomGlobalPromptMigrationConfirmation({
        promptTemplate: defaultAiRewritePrompt,
        globalPromptMigrationDecisionMade: false,
    }), false);
    assert.equal(needsCustomGlobalPromptMigrationConfirmation({
        promptTemplate: protocol8AiRewritePrompt,
        globalPromptMigrationDecisionMade: false,
    }), false);
});

test('startup migration upgrades the saved built-in prompt and preset prompt', () => {
    const settings = structuredClone(defaultSettings);
    settings.logLevel = 0;
    settings.aiRewrite.promptTemplate = protocol8AiRewritePrompt;
    settings.aiRewrite.promptProtocolVersion = 8;
    settings.aiRewrite.globalPromptMigrationDecisionMade = true;
    settings.presets = {
        Legacy: {
            rules: [],
            aiRewrite: { ...defaultAiRewriteSettings, promptTemplate: protocol8AiRewritePrompt },
        },
    };
    initSettings(settings);

    migrateOldData();

    assert.equal(settings.aiRewrite.promptTemplate, defaultAiRewritePrompt);
    assert.equal(settings.aiRewrite.promptProtocolVersion, aiRewritePromptProtocolVersion);
    assert.equal(settings.presets.Legacy.aiRewrite.promptTemplate, defaultAiRewritePrompt);
});

test('startup migration keeps a custom global prompt unchanged', () => {
    const settings = structuredClone(defaultSettings);
    settings.logLevel = 0;
    settings.aiRewrite.promptTemplate = 'My custom rewrite prompt';
    settings.aiRewrite.globalPromptMigrationDecisionMade = true;
    initSettings(settings);

    migrateOldData();

    assert.equal(settings.aiRewrite.promptTemplate, 'My custom rewrite prompt');
    assert.equal(settings.aiRewrite.promptProtocolVersion, aiRewritePromptProtocolVersion);
});
