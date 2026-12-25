import assert from 'node:assert/strict';
import { test, beforeEach, afterEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { stableStringify } from '../src/util/primitives.js';
import { installFakeHost } from './helpers/host.mjs';
import { installGlobals } from './helpers/globals.mjs';
import { aiRewritePromptProtocolVersion, defaultAiRewriteSettings, defaultSettings } from '../src/settings/defaults.js';
import { migrateOldData } from '../src/settings/migration.js';
import { applyCompiledReplacements, compileProcessors } from '../src/rules/engine.js';
import { applyAiProgramFallbackMatches, buildRewriteItems, collectAiMatches, compileAiMatchers } from '../src/aiRewrite/matching.js';
import { renderPromptPure } from '../src/aiRewrite/planning.js';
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
import { extractPresetImportAiRewriteSettings } from '../src/presets/events.js';

const presetJson = JSON.parse(readFileSync(
    new URL('../rule set/Default rule set.json', import.meta.url),
    'utf8',
));

function ruleByName(name) {
    return builtinDefaultRules.find((rule) => rule.name === name);
}

beforeEach(() => {
    installFakeHost({ settings: structuredClone(defaultSettings) });
});

afterEach(() => {
    delete globalThis.$;
});

test('the built-in rule module mirrors the canonical JSON preset', () => {
    assert.equal(createHash('sha256').update(stableStringify(builtinDefaultRules)).digest('hex'),
        '50672d2d9034f636a6de5860969b95a2820cc082850f39dac2151e046b0603cc', 'review the default rules version and previous digest before changing factory rules');
    assert.equal(presetJson.name, builtinPresetName);
    assert.deepEqual(builtinDefaultRules, presetJson.rules);
    assert.deepEqual(builtinDefaultAiRewrite, presetJson.aiRewrite);
    assert.deepEqual(builtinDefaultAiRewrite, { promptProtocolVersion: aiRewritePromptProtocolVersion });
});

test('only the bundled JSON with its original rules and prompt metadata inherits built-in constraints', () => {
    assert.deepEqual(extractPresetImportAiRewriteSettings(presetJson), buildBuiltinPresetEntry().aiRewrite);
    const changed = structuredClone(presetJson);
    changed.rules[0].enabled = false;
    assert.equal(extractPresetImportAiRewriteSettings(changed).promptTemplate, defaultAiRewriteSettings.promptTemplate);
    const custom = { ...presetJson, aiRewrite: { ...presetJson.aiRewrite, promptTemplate: 'custom' } };
    assert.equal(extractPresetImportAiRewriteSettings(custom).promptTemplate, 'custom');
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

test('ambiguous expressions reach only their specialist and keep literal facts on fallback', () => {
    const settings = makeSettings({ rules: builtinDefaultRules });
    const compiledMatchers = compileAiMatchers(settings);
    for (const [remark, exception, sentences] of [
        ['身体坍塌化', /真实空间变化/u, ['她跌进泥坑，身体陷下去。', '她累得瘫塌在他怀里。']],
        ['视线硬物化', /实物/u, ['他的目光一直钉在她脸上。']],
        ['关系狩猎与物化模板', /动物/u, ['她捡到一只小野猫。', '“小野猫，回来。”']],
        ['禁用｜值了够了式价值结算', /数量.*停止/u, ['“这就够了。”', '“那就够了。”', '“这样够了。”', '“够了，别碰我。”']],
        ['情绪性发酸', /洋葱.*生理/u, ['切洋葱时，她鼻子一酸。', '她委屈得鼻子一酸。']],
        ['身体反应套话', /生理/u, ['他张嘴却说不出话。', '他紧张得指节泛白。']],
        ['评价性修饰', /否定事实/u, ['并不存在的危险。']],
        ['本能等修饰的句内承接', /专业/u, ['这本手册介绍了条件反射。']],
        ['思维机械化', /真实.*档案/u, ['工人把证据分类整理。']],
        ['关系评分模板', /考试/u, ['评委给选手打分。']],
        ['抽象概念承担动作', /具体细节/u, ['这个细节一直在他心里压着，让他担心。']],
        ['亲吻中的物理术语', /设备/u, ['手术室维持负压。']],
        ['俗套称呼与台词', /真实游戏/u, ['“游戏开始了。”']],
        ['机械亲密台词', /日常/u, ['“别夹。”']],
        ['禁用｜身体比嘴诚实及同义套路', /口头拒绝/u, ['“身体比嘴诚实。”', '“嘴上说不要身体却很诚实。”']],
    ]) {
        for (const sentence of sentences) {
            const source = '<content>' + sentence + '</content>';
            const matches = collectAiMatches(source, settings, settings.aiRewrite, { compiledMatchers });
            assert.deepEqual([...new Set(matches.map(match => match.ruleLabel))], [remark], sentence);
            assert.match(matches[0].aiPromptTemplate, exception, sentence);
            assert.equal(applyAiProgramFallbackMatches(source, matches), source, sentence);
        }
    }
});

test('literal compounds do not trigger cleanup of their component words', () => {
    const settings = makeSettings({ rules: builtinDefaultRules });
    for (const text of ['琴弦断了。', '她被所有人喜欢。', '他被所在学校录取。', '被告所属的公司。',
        '不存在的危险。', '他在寻找存在感。', '他的脚步陷在泥里。', '这个盒子里有纸。', '“别夹菜。”']) {
        assert.deepEqual(collectAiMatches('<content>' + text + '</content>', settings, settings.aiRewrite), [], text);
    }
});

test('dialogue and punctuation share a target but each instruction limits its own edits', () => {
    const settings = makeSettings({ rules: builtinDefaultRules });
    settings.aiRewrite.promptTemplate = buildBuiltinPresetPrompt();
    for (const [text, mark] of [
        ['“你能不能关灯，好不好。”', '征询句标点'],
        ['“你能不能告诉我他在吗。”', '疑问句句末标点'],
    ]) {
        const source = '<content>' + text + '</content>';
        const matches = collectAiMatches(source, settings, settings.aiRewrite);
        assert.deepEqual(matches.map(match => match.ruleLabel), ['模板台词', mark]);
        const items = buildRewriteItems(source, matches, settings, settings.aiRewrite);
        assert.deepEqual(items.map(item => item.text), [text]);
        const prompt = renderPromptPure(source, items, settings, settings.aiRewrite);
        assert.ok(prompt.includes('rules="r1,r2"'));
        assert.match(matches[0].aiPromptTemplate, /真实.*请求/u);
        assert.match(matches[1].aiPromptTemplate, /本条.*标点/u);
        assert.doesNotMatch(matches[1].aiPromptTemplate, /其他文字不动|不改台词内容/u);
    }
});

test('each enabled AI rewrite or deletion example still reaches its own instruction', () => {
    const settings = makeSettings({ rules: builtinDefaultRules });
    const compiledMatchers = compileAiMatchers(settings);
    let exampleCount = 0;
    for (const rule of builtinDefaultRules) {
        if (!rule.enabled) continue;
        for (const sub of rule.subRules) {
            if (!sub.enabled || sub.rewriteMode !== 'ai') continue;
            for (const [, text] of sub.aiPromptTemplate.matchAll(/^\d+\. (?:改写|删除)\n(?:条件：.*\n)?原：(.+)$/gmu)) {
                const source = '<content>' + text + '</content>';
                const matches = collectAiMatches(source, settings, settings.aiRewrite, { compiledMatchers });
                assert.ok(matches.some(m => m.aiPromptTemplate === sub.aiPromptTemplate), sub.remark + ' / ' + text);
                exampleCount++;
            }
        }
    }
    assert.ok(exampleCount >= 77);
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

test('the built-in preset entry supplies a guarded prompt without API parameters', () => {
    const entry = buildBuiltinPresetEntry();
    assert.deepEqual(entry.rules, builtinDefaultRules);
    assert.deepEqual(Object.keys(entry.aiRewrite).sort(), ['promptProtocolVersion', 'promptTemplate']);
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
    assert.equal('samplingOverrides' in settings.aiRewrite, false);
    assert.equal(settings.aiRewrite.temperature, defaultAiRewriteSettings.temperature);
    assert.equal(settings.aiRewrite.globalPromptMigrationDecisionMade, true);
    assert.match(settings.aiRewrite.promptTemplate, /角色台词是人物原话/u);
});

test('migration seeds the built-in preset for a new install', () => {
    const settings = structuredClone(defaultSettings);
    installFakeHost({ settings });

    migrateOldData();

    assert.ok(settings.presets[builtinPresetName]);
    assert.equal(settings.activePreset, builtinPresetName);
    assert.equal(settings.defaultPreset, builtinPresetName);
    assert.equal(settings.builtinRulesVersion, 2);
    assert.deepEqual(settings.rules, settings.presets[builtinPresetName].rules);
    assert.equal('samplingOverrides' in settings.aiRewrite, false);
    assert.match(settings.aiRewrite.promptTemplate, /角色台词是人物原话/u);
});

function previousBuiltinSettings() {
    const settings = makeSettings();
    const entry = buildBuiltinPresetEntry();
    entry.rules[0].name = '旧版规则组';
    settings.presets[builtinPresetName] = entry;
    settings.activePreset = builtinPresetName;
    settings.rules = structuredClone(entry.rules);
    Object.assign(settings.aiRewrite, entry.aiRewrite, { temperature: 0.77 });
    settings.characterBindings = { fixture: builtinPresetName };
    return settings;
}

// Stand in for the v3.11.0 rules digest without keeping a second copy of the entire preset.
function installPreviousDigest(t, duringDigest = () => {}) {
    t.after(installGlobals({ crypto: { subtle: { async digest(algorithm, input) {
        assert.equal(algorithm, 'SHA-256');
        assert.ok(new TextDecoder().decode(input).includes('旧版规则组'));
        duringDigest();
        return Buffer.from('f35ecc7303b956a89b73cc871847a8933ee81d04d2d9f73be32c25dee776c514', 'hex');
    } } } }));
}

test('a known unchanged factory snapshot upgrades once, preserving the API profile and bindings', async t => {
    const settings = previousBuiltinSettings();
    installFakeHost({ settings });
    installPreviousDigest(t);
    await migrateOldData();
    assert.equal(settings.builtinRulesVersion, 2);
    assert.deepEqual(settings.presets[builtinPresetName], buildBuiltinPresetEntry());
    assert.deepEqual(settings.rules, builtinDefaultRules);
    assert.notEqual(settings.rules, settings.presets[builtinPresetName].rules);
    assert.equal(settings.aiRewrite.temperature, 0.77);
    assert.equal(settings.characterBindings.fixture, builtinPresetName);
    const result = structuredClone(settings);
    await migrateOldData();
    assert.deepEqual(settings, result);
});

test('a current unversioned preset can be recognized offline without changing its content', async t => {
    const settings = makeSettings();
    ensureBuiltinPreset(settings, { activate: true });
    delete settings.builtinRulesVersion;
    installFakeHost({ settings });
    t.after(installGlobals({ crypto: undefined }));
    await migrateOldData();
    assert.equal(settings.builtinRulesVersion, 2);
    assert.deepEqual(settings.presets[builtinPresetName], buildBuiltinPresetEntry());
});

test('upgrading an inactive factory snapshot leaves another active draft untouched', async t => {
    const settings = previousBuiltinSettings();
    settings.activePreset = 'Custom';
    settings.presets.Custom = { rules: [], aiRewrite: { promptTemplate: 'saved' } };
    settings.rules = [{ name: 'Draft', enabled: true, subRules: [] }];
    settings.aiRewrite.promptTemplate = 'draft';
    installFakeHost({ settings });
    installPreviousDigest(t);
    await migrateOldData();
    assert.deepEqual(settings.presets[builtinPresetName], buildBuiltinPresetEntry());
    assert.equal(settings.activePreset, 'Custom');
    assert.equal(settings.rules[0].name, 'Draft');
    assert.equal(settings.aiRewrite.promptTemplate, 'draft');
    assert.equal(settings.presets.Custom.aiRewrite.promptTemplate, 'saved');
});

for (const change of ['saved rules', 'custom prompt', 'missing prompt', 'draft rule', 'draft prompt', 'during check', 'unsupported', 'newer']) {
    test(`automatic upgrade preserves a default with ${change}`, async t => {
        const settings = previousBuiltinSettings();
        const saved = settings.presets[builtinPresetName];
        if (change === 'saved rules') saved.rules[0].enabled = settings.rules[0].enabled = false;
        if (change === 'custom prompt') saved.aiRewrite.promptTemplate = settings.aiRewrite.promptTemplate = 'custom';
        if (change === 'missing prompt') delete saved.aiRewrite;
        if (change === 'draft rule') settings.rules[0].enabled = false;
        if (change === 'draft prompt') settings.aiRewrite.promptTemplate = 'draft';
        if (change === 'newer') settings.builtinRulesVersion = 100;
        if (change === 'unsupported') t.after(installGlobals({ crypto: undefined }));
        else if (change !== 'saved rules') installPreviousDigest(t, () => {
            if (change === 'during check') settings.rules[0].name = 'changed';
        });
        installFakeHost({ settings });
        await migrateOldData();
        if (change === 'missing prompt') await migrateOldData();
        assert.equal(settings.presets[builtinPresetName].rules[0].name, '旧版规则组');
        assert.equal(settings.rules[0].name, change === 'during check' ? 'changed' : '旧版规则组');
        assert.notEqual(settings.builtinRulesVersion, 2);
        if (change === 'draft prompt') assert.equal(settings.aiRewrite.promptTemplate, 'draft');
    });
}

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
    installFakeHost({ settings });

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
    installFakeHost({ settings });

    migrateOldData();

    assert.equal(settings.activePreset, '默认存档');
    assert.ok(settings.presets['默认存档']);
    assert.equal(settings.presets['默认存档'].rules[0].name, 'Legacy');
    assert.ok(settings.presets[builtinPresetName]);
});

test('migration recreates a missing built-in preset without touching other presets', () => {
    const settings = structuredClone(defaultSettings);
    installFakeHost({ settings });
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
