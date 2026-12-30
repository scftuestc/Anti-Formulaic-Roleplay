import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installDocumentStub, installFakeHost, installTavernHelper, makeAssistantMessage, makeRewriteSettings } from './helpers/host.mjs';
import { runAiRewriteForMessageNow, cancelAiRewriteTask, resetAiRewriteRuntimeState } from '../src/aiRewrite/runtime.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { getMessageDiffMeta, writeMessageDiffProgram } from '../src/diff/messageMeta.js';

const target = '面板上，有一行用激光刻下的、如今已与涂层融为一体的银色花体铭文，';
const tail = '“Archive”。\n他极其认真地记录。';
const clean = '面板上有一行以激光刻下、已与涂层融为一体的银色花体铭文，';
const bad = '面板上有一行用激光刻下的银色花体铭文，“Archive”，已与涂层融为一体。';

async function runCorrection(t, mode) {
    resetAiRewriteRuntimeState();
    t.after(installDocumentStub());
    const settings = makeRewriteSettings([{
        enabled: true, mode: 'text', rewriteMode: 'ai',
        targets: ['铭文', '极其'], replacements: [], aiPromptTemplate: 'Clean wording; preserve meaning.',
    }], { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' });
    const msg = makeAssistantMessage(target + tail, { fixture: true });
    installFakeHost({ t, chat: [msg], settings, chatId: 'fixture' });
    const key = getMessageDiffBranchKey(msg);
    writeMessageDiffProgram(msg, key, target + tail, target + tail);

    const prompts = [], required = [];
    t.after(installTavernHelper(async config => {
        required.push(config.custom_api.custom_include_body.response_format?.json_schema?.schema.required);
        prompts.push(config.ordered_prompts[0].content);
        if (prompts.length === 1) return JSON.stringify({ 'hit-1': bad, 'hit-2': '他认真地记录。' });
        if (mode === 'stale') msg.mes = '用户新写的正文。';
        if (mode === 'cancel') {
            cancelAiRewriteTask('fixture-cancel');
            throw new DOMException('Aborted', 'AbortError');
        }
        if (mode === 'invalid-json') return 'invalid JSON';
        return JSON.stringify({ 'hit-1': mode === 'repair-fails' ? bad : clean });
    }));
    const result = await runAiRewriteForMessageNow(0, { manual: true });
    assert.equal(prompts.length, 2);
    assert.deepEqual(required, [['hit-1', 'hit-2'], ['hit-1']]);
    const ids = [...prompts[1].matchAll(/<rewrite_target id="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(ids, ['hit-1']);
    assert.match(prompts[1], /【替换边界纠正】.*保留例外.*无法判断时保留原文/u);
    assert.doesNotMatch(prompts[1], /仍须完成上述绑定的措辞清理|不要仅为避错照抄/u);
    return { msg, key, result };
}

test('successful bounded correction writes corrected text and keeps the source in Diff metadata', async t => {
    const { msg, key, result } = await runCorrection(t, 'repair-succeeds');
    assert.equal(result.status, 'applied');
    assert.equal(msg.mes, clean + '“Archive”。\n他认真地记录。');
    assert.equal(getMessageDiffMeta(msg, key).originalMes, target + tail);
});

test('failed correction retains the unsafe target while applying independent accepted edits', async t => {
    const { msg, key, result } = await runCorrection(t, 'repair-fails');
    assert.equal(result.status, 'partial');
    assert.equal(msg.mes, target + '“Archive”。\n他认真地记录。');
    assert.equal(getMessageDiffMeta(msg, key).originalMes, target + tail);
});

for (const mode of ['cancel', 'stale', 'invalid-json']) test(`boundary correction ${mode} never writes an unsafe result`, async t => {
    const { msg, result } = await runCorrection(t, mode);
    if (mode === 'stale') {
        assert.equal(msg.mes, '用户新写的正文。');
        assert.equal(result, undefined);
    } else if (mode === 'cancel') {
        assert.equal(msg.mes, target + tail);
    } else {
        assert.equal(msg.mes, target + '“Archive”。\n他认真地记录。');
    }
});
