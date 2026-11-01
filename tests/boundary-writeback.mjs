import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName, defaultSettings, defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { buildAiRewriteTaskCheck, runAiRewriteForMessageNow, cancelAiRewriteTask, resetAiRewriteRuntimeState } from '../src/aiRewrite/runtime.js';
import { applyAcceptedRewrites } from '../src/aiRewrite/apply.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { getMessageDiffMeta, writeMessageDiffProgram } from '../src/diff/messageMeta.js';

const target = '面板上，有一行用激光刻下的、如今已与涂层融为一体的银色花体铭文，';
const tail = '“Archive”。\n他极其认真地记录。';
const clean = '面板上有一行以激光刻下、已与涂层融为一体的银色花体铭文，';
const bad = '面板上有一行用激光刻下的银色花体铭文，“Archive”，已与涂层融为一体。';

globalThis.document = { getElementById: () => null, querySelector: () => null,
    documentElement: { setAttribute() {} } };
    globalThis.CultivationRuleRouter = {};
    globalThis.TavernHelper = { generateRaw: null };


function harness() {
    resetAiRewriteRuntimeState();
    const settings = structuredClone(defaultSettings);
    Object.assign(settings, { logLevel: 0, diffTrackedMessageLimit: 20, scopeTagMode: 'protect', scopeTags: [],
        rules: [{ name: 'Fixture', enabled: true, subRules: [
            { enabled: true, mode: 'text', rewriteMode: 'ai', targets: ['铭文', '极其'], replacements: [], aiPromptTemplate: 'Clean wording; preserve meaning.' },
        ] }], aiRewrite: { ...defaultAiRewriteSettings, enabled: true, xmlScopeTag: '',
            baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model', maxRetries: 0 } });
    const msg = { is_user: false, mes: target + tail, extra: { fixture: true } };
    const chat = [msg];
    const host = { chat, chatId: 'fixture', getRequestHeaders: () => ({ 'Content-Type': 'application/json' }), updateMessageBlock() {} };
    initAppContext({ chat, extension_settings: { [extensionName]: settings }, saveSettingsDebounced() {},
        saveChat: async () => {}, getSillyTavernContext: () => host });
    const key = getMessageDiffBranchKey(msg);
    writeMessageDiffProgram(msg, key, target + tail, target + tail);
    const task = () => {
        const result = buildAiRewriteTaskCheck(0, { manual: true });
        assert.ok(result.task, result.reason);
        return result.task;
    };
    return { msg, chat, settings, key, task };
}

function installReplies(h, mode) {
    let requests = 0;
    const pending = new Map();
    globalThis.TavernHelper = {
        generateRaw(config) {
            requests++;
            const prompt = config.ordered_prompts[0].content;
            const ids = [...prompt.matchAll(/<rewrite_target id="([^"]+)"/g)].map(match => match[1]);
            if (requests === 2) {
                assert.deepEqual(ids, ['hit-1']);
                assert.ok(prompt.includes('替换边界纠正'));
                if (mode === 'stale') h.msg.mes = '用户新写的正文。';
                if (mode === 'cancel') {
                    cancelAiRewriteTask('fixture-cancel');
                    return Promise.reject(new DOMException('Aborted', 'AbortError'));
                }
            }
            const firstReply = { 'hit-1': bad, 'hit-2': '他认真地记录。' };
            const repaired = mode === 'repair-fails' ? bad : clean;
            const reply = requests === 1 ? firstReply : { 'hit-1': repaired };
            return Promise.resolve(requests === 2 && mode === 'invalid-json' ? 'invalid JSON' : JSON.stringify(reply));
        },
        stopGenerationById(id) {
            pending.get(id)?.(new DOMException('Aborted', 'AbortError'));
        },
    };
    return () => requests;
}

test('successful bounded correction writes corrected text and keeps the source in Diff metadata', async () => {
    const h = harness(), requests = installReplies(h, 'repair-succeeds');
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(requests(), 2);
    assert.equal(result.status, 'applied');
    assert.equal(h.msg.mes, clean + '“Archive”。\n他认真地记录。');
    assert.equal(getMessageDiffMeta(h.msg, h.key).originalMes, target + tail);
});

test('failed correction retains the unsafe target while applying independent accepted edits', async () => {
    const h = harness(), requests = installReplies(h, 'repair-fails');
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(requests(), 2);
    assert.equal(result.status, 'partial');
    assert.equal(h.msg.mes, target + '“Archive”。\n他认真地记录。');
    assert.equal(getMessageDiffMeta(h.msg, h.key).originalMes, target + tail);
});

for (const mode of ['cancel', 'stale', 'invalid-json']) test(`boundary correction ${mode} never writes an unsafe result`, async () => {
    const h = harness(), requestCount = installReplies(h, mode);
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(requestCount(), 2);
    if (mode === 'stale') {
        assert.equal(h.msg.mes, '用户新写的正文。');
        assert.equal(result, undefined);
    } else if (mode === 'cancel') {
        assert.equal(h.msg.mes, target + tail);
    } else {
        assert.equal(h.msg.mes, target + '“Archive”。\n他认真地记录。');
    }
});
