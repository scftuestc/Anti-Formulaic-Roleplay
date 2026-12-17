import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initAppContext } from '../src/host/appContext.js';
import { aiRewritePromptProtocolVersion, defaultAiRewriteSettings, defaultSettings, extensionName } from '../src/settings/defaults.js';
import { migrateOldData } from '../src/settings/migration.js';
import { applyCompiledReplacements, compileProcessors } from '../src/rules/engine.js';
import { applyAiProgramFallbackMatches, buildRewriteItems, collectAiMatches } from '../src/aiRewrite/matching.js';
import { makeSettings } from './helpers/host.mjs';
import { countEnabledAiSubRules } from '../src/rules/model.js';
import { compileRegexTarget, iterateRuleMatches } from '../src/rules/regex.js';
import {
    buildBuiltinPresetEntry,
    buildBuiltinPresetPrompt,
    builtinPresetName,
    ensureBuiltinPreset,
    getPresetMutationBlockReason,
    isBuiltinPreset,
} from '../src/presets/builtin.js';
import { builtinDefaultAiRewrite, builtinDefaultRules } from '../src/presets/builtinRules.js';

const presetJson = JSON.parse(readFileSync(
    new URL('../rule set/Default rule set.json', import.meta.url),
    'utf8',
));

function initSettings(settings) {
    initAppContext({
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
        chat: [],
        getSillyTavernContext: () => ({}),
    });
}

function ruleByName(name) {
    return builtinDefaultRules.find((rule) => rule.name === name);
}

beforeEach(() => {
    initSettings(structuredClone(defaultSettings));
});

afterEach(() => {
    delete globalThis.$;
});

test('the built-in rule module mirrors the canonical JSON preset', () => {
    assert.equal(presetJson.name, builtinPresetName);
    assert.deepEqual(builtinDefaultRules, presetJson.rules);
    assert.deepEqual(builtinDefaultAiRewrite, presetJson.aiRewrite);
    assert.equal(builtinDefaultAiRewrite.promptProtocolVersion, aiRewritePromptProtocolVersion);
});

test('the built-in default enables only the curated core rules', () => {
    assert.equal(builtinDefaultRules.length, 23);
    assert.equal(countEnabledAiSubRules(builtinDefaultRules), 53);

    const punctuation = ruleByName('标点｜连续英文点（程序）');
    assert.equal(punctuation.enabled, true);
    assert.equal(punctuation.subRules[0].enabled, true);
    assert.deepEqual(punctuation.subRules[0].replacements, ['……']);

    assert.equal(ruleByName('标点｜重复与误输入（程序）').enabled, true);
    assert.equal(ruleByName('身体｜反应与感官（AI）').subRules
        .find((sub) => sub.remark === '身体反应套话').enabled, true);
    assert.equal(ruleByName('修辞｜比喻与意象（AI）').subRules
        .find((sub) => sub.remark === '比喻修剪').enabled, false);
    assert.equal(ruleByName('台词｜套话与声音（AI）').subRules
        .find((sub) => sub.remark === '禁用｜声音描写').enabled, false);
    assert.equal(ruleByName('句式｜节奏与重复（AI）').subRules
        .find((sub) => sub.remark === '状态列举堆叠').enabled, false);
    assert.equal(ruleByName('标点｜语境处理（AI）').subRules
        .find((sub) => sub.remark === '破折号语境处理').enabled, false);
    assert.equal(ruleByName('风格｜古风词形（程序，可选）').enabled, false);
    assert.equal(ruleByName('风格｜京味词形（程序，可选）').enabled, false);
});

test('the built-in default names rule groups by category and execution mode', () => {
    const names = builtinDefaultRules.map((rule) => rule.name);
    assert.equal(new Set(names).size, names.length);
    for (const name of names) {
        assert.match(
            name,
            /^(标点|用词|身体|修饰|情绪|修辞|台词|句式|语法|书面腔|叙事|段落|引号|风格)｜.+（(?:程序|AI)(?:，[^）]+)?）/u,
            `unreadable group name: ${name}`,
        );
    }
});

test('the built-in default keeps risky word-form rules behind a disabled warning group', () => {
    const safe = ruleByName('用词｜基础词形替换（程序，可选）');
    const risky = ruleByName('用词｜解剖与修饰删改（程序，高风险）');
    assert.equal(safe.enabled, false);
    assert.equal(risky.enabled, false);
    assert.equal(risky.activationWarningEnabled, true);
    assert.match(risky.activationWarning, /可能改变原意/u);
    assert.ok(risky.subRules.some((sub) => sub.remark === '颧骨用词'));
    assert.ok(risky.subRules.some((sub) => sub.remark === '指定形副词直接删除'));
});

test('optional style groups normalize time, seating and dialect without changing the default', () => {
    const cases = [
        ['风格｜古风词形（程序，可选）',
            '八点一刻，九点三刻，12点正。她落座在窗边，他随后落座。',
            '八点十五，九点四十五，12点整。她坐在窗边，他随后坐下。'],
        ['风格｜古风词形（程序，可选）',
            '一点一刻也不等，三点一刻钟，九点正好。',
            '一点一刻也不等，三点一刻钟，九点正好。'],
        ['风格｜京味词形（程序，可选）',
            '坐会儿，歇会儿，聊一会儿。瞧见、瞧得见、瞧不见。看会儿童节目。',
            '坐一会，歇一会，聊一会。看见、看得见、看不见。看会儿童节目。'],
    ];
    const defaults = compileProcessors(builtinDefaultRules).dataProcessors;
    for (const [name, input, expected] of cases) {
        const rule = ruleByName(name);
        const processors = compileProcessors([{ ...rule, enabled: true }]).dataProcessors;
        assert.equal(applyCompiledReplacements(input, defaults), input);
        assert.equal(applyCompiledReplacements(input, processors), expected);
        assert.equal(applyCompiledReplacements(expected, processors), expected);
    }
});

test('optional intensity review skips fixed words and matches each modifier once', () => {
    const group = ruleByName('修饰｜程度与量词（AI）');
    const sub = group.subRules.find(item => item.remark === '副词与程度叠加');
    assert.equal(sub.enabled, false);
    const settings = makeSettings({ rules: [{ ...group, subRules: [{ ...sub, enabled: true }] }] });
    const source = '<content>电极为正，南极冷水。他极其认真，极为谨慎，极轻地敲门，悄悄地走了。</content>';
    const matches = collectAiMatches(source, settings, settings.aiRewrite);
    assert.deepEqual(matches.map(m => m.matchedText), ['极其', '极为', '极轻地', '悄悄地']);
    assert.equal(applyAiProgramFallbackMatches(source, matches), source);
});

test('parallel negatives with a closing contrast go to AI without dropping facts on fallback', () => {
    const settings = makeSettings({ rules: builtinDefaultRules });
    const processors = compileProcessors(settings.rules).dataProcessors;
    for (const sentence of ['没有迟疑，也没有犹豫，唯有干脆的回答。', '没有签字，没有付款，只剩两张收据。']) {
        const source = '<content>门开了。' + sentence + '门关了。</content>';
        const matches = collectAiMatches(source, settings, settings.aiRewrite);
        assert.deepEqual(matches.map(m => m.ruleLabel), ['否定铺垫']);
        assert.match(matches[0].aiPromptTemplate, /独立的否定事实/u);
        const items = buildRewriteItems(source, matches, settings, settings.aiRewrite);
        assert.deepEqual(items.map(item => item.text), [sentence]);
        assert.equal(applyCompiledReplacements(source, processors), source);
        assert.equal(applyAiProgramFallbackMatches(source, matches), source);
    }
    for (const sentence of ['没有米，也没有面。', '没有米。没有面，只剩水。', '没有米，\n没有面，唯有水。']) {
        const source = '<content>' + sentence + '</content>';
        assert.deepEqual(collectAiMatches(source, settings, settings.aiRewrite), []);
        assert.equal(applyCompiledReplacements(source, processors), source);
    }
});

test('every enabled regex target compiles without warnings or zero-width matches', () => {
    const warnings = [];
    compileProcessors(builtinDefaultRules, { warn: (message) => warnings.push(message) });
    assert.deepEqual(warnings, []);

    for (const rule of builtinDefaultRules) {
        if (rule.enabled === false) continue;
        for (const sub of rule.subRules || []) {
            if (sub.enabled === false || sub.mode !== 'regex') continue;
            for (const target of sub.targets || []) {
                const compiled = compileRegexTarget(target);
                assert.equal(compiled.ok, true, `${rule.name} / ${sub.remark}: ${compiled.error?.message || target}`);
            }
        }
    }

    for (const rule of builtinDefaultRules) {
        for (const sub of rule.subRules || []) {
            assert.equal(Object.hasOwn(sub, 'isEditing'), false);
        }
    }
});

test('built-in whole-sentence targets keep captures at XML and sentence boundaries without retrying each suffix', () => {
    const samples = [
        ['思维机械化', ['念头被掐灭', '记忆被存档', '档案被更新']],
        ['胃部情绪速记', ['心口一沉']],
        ['动作后追加旁白评判', ['这个动作说明']],
        ['抽象概念承担动作', ['这个念头在心口搁']],
    ];
    const subRules = builtinDefaultRules.flatMap(rule => rule.subRules);
    for (const [remark, phrases] of samples) {
        const targets = subRules.find(sub => sub.remark === remark).targets;
        phrases.forEach((phrase, index) => {
            const { regex } = compileRegexTarget(targets[index]).value;
            const sentence = '前缀' + phrase + '后缀。';
            const start = '<story>'.length;
            const text = '<story>' + sentence + '</story>';
            const matches = [...iterateRuleMatches(text, regex, start, start + sentence.length)];
            assert.deepEqual(matches.map(m => [m.index, m[0], m[1]]), [[start, sentence, sentence]]);
            assert.deepEqual([...iterateRuleMatches(sentence, regex, 1)], []);
            const joined = sentence + '旁句！' + sentence + '\n' + sentence;
            assert.deepEqual(joined.match(regex), [sentence, sentence, sentence]);
        });
    }
});

test('the built-in preset entry applies conservative AI settings and a guarded prompt', () => {
    const entry = buildBuiltinPresetEntry();
    assert.deepEqual(entry.rules, builtinDefaultRules);
    assert.equal(entry.aiRewrite.temperature, 0.4);
    assert.equal(entry.aiRewrite.maxItemsPerRequest, 10);
    assert.equal(entry.aiRewrite.maxContextChars, 12000);
    assert.equal(entry.aiRewrite.timeoutMs, 120000);
    assert.equal(entry.aiRewrite.promptProtocolVersion, aiRewritePromptProtocolVersion);
    assert.match(entry.aiRewrite.promptTemplate, /角色台词是人物原话/u);
    assert.match(entry.aiRewrite.promptTemplate, /这意味着/u);
    assert.doesNotMatch(entry.aiRewrite.promptTemplate, /绝对禁止输出改写后出现破折号/u);

    const prompt = buildBuiltinPresetPrompt();
    assert.equal(entry.aiRewrite.promptTemplate, prompt);
    assert.ok(prompt.indexOf('【内置规则集附加约束】') < prompt.indexOf('【输出格式】'));
});

test('the built-in preset is identified and cannot be deleted or renamed', () => {
    assert.equal(isBuiltinPreset(builtinPresetName), true);
    assert.equal(isBuiltinPreset('自定义预设'), false);
    assert.match(getPresetMutationBlockReason(builtinPresetName), /不能删除或重命名/u);
    assert.equal(getPresetMutationBlockReason('自定义预设'), '');
});

test('preset mutation handlers consult the built-in guard', () => {
    const eventsSource = readFileSync(new URL('../src/presets/events.js', import.meta.url), 'utf8');
    assert.match(eventsSource, /getPresetMutationBlockReason\(oldName\)/u);
    assert.match(eventsSource, /getPresetMutationBlockReason\(name\)/u);
});

test('ensureBuiltinPreset creates and activates the default for an empty install', () => {
    const settings = {
        presets: {},
        activePreset: '',
        defaultPreset: '',
        rules: [],
        aiRewrite: { ...defaultAiRewriteSettings },
    };

    const entry = ensureBuiltinPreset(settings, { activate: true });

    assert.equal(settings.activePreset, builtinPresetName);
    assert.equal(settings.defaultPreset, builtinPresetName);
    assert.deepEqual(settings.rules, entry.rules);
    assert.equal(settings.aiRewrite.temperature, 0.4);
    assert.equal(settings.aiRewrite.globalPromptMigrationDecisionMade, true);
    assert.match(settings.aiRewrite.promptTemplate, /角色台词是人物原话/u);
});

test('migration seeds the built-in preset for a new install', () => {
    const settings = structuredClone(defaultSettings);
    initSettings(settings);

    migrateOldData();

    assert.ok(settings.presets[builtinPresetName]);
    assert.equal(settings.activePreset, builtinPresetName);
    assert.equal(settings.defaultPreset, builtinPresetName);
    assert.deepEqual(settings.rules, settings.presets[builtinPresetName].rules);
    assert.equal(settings.aiRewrite.temperature, 0.4);
    assert.match(settings.aiRewrite.promptTemplate, /角色台词是人物原话/u);
});

test('migration adds the built-in preset without replacing an existing active preset', () => {
    const settings = structuredClone(defaultSettings);
    const customRule = { name: 'Custom', subRules: [] };
    settings.rules = [customRule];
    settings.presets = {
        Custom: {
            rules: [customRule],
            aiRewrite: { ...defaultAiRewriteSettings, temperature: 0.9 },
        },
    };
    settings.activePreset = 'Custom';
    settings.defaultPreset = 'Custom';
    settings.aiRewrite = { ...defaultAiRewriteSettings, temperature: 0.9 };
    initSettings(settings);

    migrateOldData();

    assert.deepEqual(Object.keys(settings.presets).sort(), ['Custom', builtinPresetName].sort());
    assert.equal(settings.activePreset, 'Custom');
    assert.equal(settings.defaultPreset, 'Custom');
    assert.equal(settings.rules.length, 1);
    assert.equal(settings.rules[0].name, 'Custom');
    assert.equal(settings.aiRewrite.temperature, 0.9);
});

test('migration preserves the legacy default archive while adding the built-in preset', () => {
    const settings = structuredClone(defaultSettings);
    settings.rules = [{ name: 'Legacy', subRules: [] }];
    settings.presets = {};
    settings.activePreset = '';
    settings.defaultPreset = '';
    initSettings(settings);

    migrateOldData();

    assert.equal(settings.activePreset, '默认存档');
    assert.ok(settings.presets['默认存档']);
    assert.equal(settings.presets['默认存档'].rules[0].name, 'Legacy');
    assert.ok(settings.presets[builtinPresetName]);
});

test('migration recreates a missing built-in preset without touching other presets', () => {
    const settings = structuredClone(defaultSettings);
    initSettings(settings);
    migrateOldData();

    delete settings.presets[builtinPresetName];
    settings.activePreset = builtinPresetName;
    settings.rules = [];

    migrateOldData();

    assert.ok(settings.presets[builtinPresetName]);
    assert.equal(settings.activePreset, builtinPresetName);
    assert.equal(settings.rules.length, buildBuiltinPresetEntry().rules.length);
    assert.equal(settings.defaultPreset, builtinPresetName);
});

test('countEnabledAiSubRules ignores disabled groups and sub-rules', () => {
    assert.equal(countEnabledAiSubRules([
        { enabled: false, subRules: [{ rewriteMode: 'ai', enabled: true }] },
        { subRules: [
            { rewriteMode: 'ai', enabled: false },
            { rewriteMode: 'ai', enabled: true },
            { rewriteMode: 'program', enabled: true },
        ] },
    ]), 1);
});
