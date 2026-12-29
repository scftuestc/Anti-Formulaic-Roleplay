// Owns manual rewrite source selection, edited history, empty messages and stale results.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { buildAiRewriteTaskCheck, runAiRewriteForMessageNow, cancelAiRewriteTask } from '../src/aiRewrite/runtime.js';
import { applyAcceptedRewrites, applyProgramFallbackRewrites } from '../src/aiRewrite/apply.js';
import { resolveManualProgramTail } from '../src/aiRewrite/task.js';
import {
    writeMessageDiffProgram, writeMessageDiffAiStage, getMessageDiffMeta, setMessageDiffReverted,
} from '../src/diff/messageMeta.js';
import { applyScopedCompiledReplacements } from '../src/rules/engine.js';
import { getAiRewriteRuntimeLog, clearAiRewriteDebugLog } from '../src/aiRewrite/debug.js';
import { oldOriginal, oldProgram, edited, rewritten, setupManualRewrite } from './helpers/manual-rewrite.mjs';

for (const kind of ['main', 'string', 'object']) {
    for (const previousAi of [false, true]) test(`${kind}: edits before request rebase ${previousAi ? 'AI' : 'Program'} history on successful commit`, t => {
        const h = setupManualRewrite(t, kind, edited, previousAi), previous = structuredClone(h.meta());
        const task = h.build();
        assert.equal(task.rebaseFromCurrentText, true);
        assert.equal(task.originalText, edited);
        assert.deepEqual(h.meta(), previous, 'building a request must not mutate history');
        const result = applyAcceptedRewrites(task, h.reply(task));
        assert.equal(result.committed, true, result.reason);
        assert.equal(h.msg.mes, rewritten + '\n“保留对白。”他拿起两个杯子。');
        assert.equal(h.meta().originalMes, edited);
        assert.equal(h.meta().programMes, h.msg.mes);
        if (kind !== 'main') assert.equal(typeof h.msg.swipes[1] === 'string' ? h.msg.swipes[1] : h.msg.swipes[1].mes, h.msg.mes);
        h.assertUntouched();
    });
}

test('unedited repeat request keeps retained Original and does not rebase', t => {
    const h = setupManualRewrite(t, 'main', oldProgram), task = h.build();
    assert.equal(task.rebaseFromCurrentText, false);
    assert.equal(task.originalText, oldOriginal);
    assert.equal(applyAcceptedRewrites(task, h.reply(task)).committed, true);
    assert.equal(h.meta().originalMes, oldOriginal);
});

for (const tail of ['<host-tail>unchanged</host-tail>', '\n\n<host-tail>unchanged</host-tail>']) {
    test('supported host tail survives without entering retained stage chain: ' + JSON.stringify(tail), t => {
        const h = setupManualRewrite(t, 'main', oldProgram + tail), task = h.build();
        assert.equal(task.rebaseFromCurrentText, false);
        assert.equal(applyAcceptedRewrites(task, h.reply(task)).committed, true);
        assert.equal(h.msg.mes, rewritten + tail);
        assert.equal(h.meta().programMes, rewritten);
    });
}
test('trimmed Program plus host suffix keeps native suffix semantics', () => {
    const previous = { originalMes: oldOriginal, aiMes: null, programMes: oldProgram + '\n', reverted: false };
    assert.deepEqual(resolveManualProgramTail(oldProgram + '\n\nHOST', previous), { tail: '\n\nHOST', trimProgramEnd: true });
    assert.equal(resolveManualProgramTail(edited, previous), null);
});

for (const [name, mutate, reason] of [
    ['edit while request pending', h => { h.msg.mes += '稍后编辑。'; }, 'message-text-changed'],
    ['swipe while request pending', h => { h.msg.swipe_id = 0; h.msg.mes = h.msg.swipes[0]; }, 'branch-changed'],
    ['message replacement', h => { h.chat[1] = structuredClone(h.msg); }, 'message-ref-changed'],
    ['revert protection', h => { setMessageDiffReverted(h.msg, true); }, 'message-reverted'],
    ['concurrent stage writer', h => { writeMessageDiffProgram(h.msg, h.key, '另一来源。', '另一结果。'); }, 'message-stage-changed'],
]) test(name + ' still rejects stale result', t => {
    const h = setupManualRewrite(t, 'string'), task = h.build(); mutate(h);
    const before = structuredClone(h.chat);
    assert.equal(applyAcceptedRewrites(task, h.reply(task)).reason, reason);
    assert.deepEqual(h.chat, before);
});

test('edited source without rule hits does not write metadata or resurrect old source', t => {
    const h = setupManualRewrite(t, 'main', '他检查柜子。'), before = structuredClone(h.chat);
    const result = buildAiRewriteTaskCheck(1, { manual: true });
    assert.equal(result.task, null); assert.match(result.reason, /未命中/);
    assert.deepEqual(h.chat, before);
});
test('new message without history still rewrites normally', t => {
    const h = setupManualRewrite(t); delete h.msg.__blai_diff_branch_meta;
    const task = h.build(); assert.equal(task.rebaseFromCurrentText, false);
    assert.equal(task.originalText, edited);
    assert.equal(applyAcceptedRewrites(task, h.reply(task)).committed, true);
});
test('Program fallback on edited source preserves edits, dialogue, counts and applies normal cleanup', t => {
    const h = setupManualRewrite(t), task = h.build();
    const result = applyProgramFallbackRewrites(task);
    assert.equal(result.committed, true, result.reason);
    assert.ok(h.msg.mes.includes('柜子')); assert.ok(!h.msg.mes.includes('桌面'));
    assert.ok(h.msg.mes.includes('“保留对白。”他拿起两个杯子。'));
    assert.equal(h.msg.mes.includes('—'), false);
    h.assertUntouched();
});

test('full manual request, valid model response, rebase and native atomic writeback succeed together', async t => {
    const h = setupManualRewrite(t, 'object'); let requests = 0;
    globalThis.fetch = async () => { requests++; return { ok: true, status: 200, json: async () => ({ choices: [
        { message: { content: JSON.stringify({ 'hit-1': rewritten }) } } ] }) }; };
    await runAiRewriteForMessageNow(1, { manual: true });
    assert.equal(requests, 1); assert.ok(h.msg.mes.startsWith(rewritten));
    assert.equal(h.meta().originalMes, edited); h.assertUntouched();
});
test('cancelling an edited-body request preserves live text and old history', async t => {
    const h = setupManualRewrite(t), before = structuredClone(h.chat);
    const sent = deferred();
    globalThis.fetch = (_url, options) => {
        sent.resolve();
        return waitForAbort(options.signal);
    };
    const running = runAiRewriteForMessageNow(1, { manual: true });
    await sent.promise;
    cancelAiRewriteTask('fixture-cancel');
    await running;
    assert.deepEqual(h.chat, before);
});

test('final Program processors still run on accepted AI output', t => {
    const h = setupManualRewrite(t), task = h.build();
    const result = applyAcceptedRewrites(task, new Map(task.items.map(item => [item.id, '他检查柜子——随后离开。'])));
    assert.equal(result.committed, true);
    assert.equal(h.msg.mes, '他检查柜子，随后离开。\n“保留对白。”他拿起两个杯子。');
    assert.equal(applyScopedCompiledReplacements(h.meta().aiMes, task.programProcessors, task.settings), h.msg.mes);
});

for (const kind of ['main', 'string', 'object']) {
    for (const [name, original, program] of [
        ['empty Original and Program', '', ''],
        ['empty Original but nonempty Program', '', '<content>他极其认真地检查柜子。</content>'],
        ['nonempty Original but empty Program', '<content>他极其认真地检查旧桌面。</content>', ''],
        ['whitespace-only Original and Program', ' \n ', '\n\n'],
    ]) test(`${kind}: ${name} cannot hide saved current content before a manual rewrite`, t => {
        const current='<content>他极其认真地检查柜子。</content>\n“保留对白。”他拿起两个杯子。';
        const h=setupManualRewrite(t, kind,current);
        h.settings.aiRewrite.xmlScopeTag='content';
        writeMessageDiffProgram(h.msg,h.key,original,program);
        const before=structuredClone(h.chat),task=h.build();
        assert.equal(task.originalText,current);assert.equal(task.rebaseFromCurrentText,true);
        assert.equal(task.items.length,1);assert.deepEqual(h.chat,before);
        const result=applyAcceptedRewrites(task,new Map([[task.items[0].id,'他认真地检查柜子。']]));
        assert.equal(result.committed,true,result.reason);
        assert.equal(h.msg.mes,'<content>他认真地检查柜子。</content>\n“保留对白。”他拿起两个杯子。');
        assert.equal(h.meta().originalMes,current);assert.equal(h.meta().programMes,h.msg.mes);
        h.assertUntouched();
    });
}

test('truly empty current message and empty history remain unsent without an API call or metadata changes', async t => {
    const h=setupManualRewrite(t, 'string','');writeMessageDiffProgram(h.msg,h.key,'','');
    clearAiRewriteDebugLog();
    const before=structuredClone(h.chat);let requests=0;
    globalThis.fetch=async()=>{requests++;throw new Error('Empty source must not be sent');};
    assert.equal(buildAiRewriteTaskCheck(1,{manual:true}).reason,'目标消息为空');
    await runAiRewriteForMessageNow(1,{manual:true});
    assert.equal(requests,0);assert.deepEqual(h.chat,before);
    const event=getAiRewriteRuntimeLog().find(item=>item.stage==='task-source-empty');
    assert.ok(event);assert.equal(event.details.index,1);assert.equal(event.details.currentTextLength,0);
    assert.equal(event.details.retainedOriginalLength,0);assert.equal(event.details.currentHasText,false);
    assert.equal(event.details.messageTextType,'string');
});

test('legitimately empty Program keeps nonempty retained Original when the live message is also empty', t => {
    const h=setupManualRewrite(t, 'string','');
    writeMessageDiffProgram(h.msg,h.key,oldOriginal,'');
    const task=h.build();assert.equal(task.rebaseFromCurrentText,false);assert.equal(task.originalText,oldOriginal);
});

test('a nonempty current body with stale empty history still requires a complete configured XML scope', t => {
    const h=setupManualRewrite(t, 'string','他极其认真地检查柜子。');
    h.settings.aiRewrite.xmlScopeTag='content';writeMessageDiffProgram(h.msg,h.key,'','');
    const before=structuredClone(h.chat),check=buildAiRewriteTaskCheck(1,{manual:true});
    assert.equal(check.task,null);assert.match(check.reason,/未找到完整 <content>/u);assert.deepEqual(h.chat,before);
});

for (const previousAi of [false,true]) test(`single Swipe 0: empty ${previousAi?'AI':'Program'} history rewrites current saved content through the complete manual request`, async t => {
    const current='<content>他极其认真地检查柜子。</content>\n“保留对白。”他拿起两个杯子。';
    const h=setupManualRewrite(t, 'main',current),priorMain=structuredClone(h.meta());
    h.settings.aiRewrite.xmlScopeTag='content';h.msg.swipe_id=0;h.msg.swipes=[current];
    if(previousAi)writeMessageDiffAiStage(h.msg,'swipe:0','','','');
    else writeMessageDiffProgram(h.msg,'swipe:0','','');
    let requests=0;
    globalThis.fetch=async(_url,options)=>{
        requests++;const body=JSON.parse(options.body);
        assert.ok(body.messages[0].content.includes('检查柜子'));assert.ok(!body.messages[0].content.includes('检查桌面'));
        return{ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({'hit-1':'他认真地检查柜子。'})}}]})};
    };
    await runAiRewriteForMessageNow(1,{manual:true});
    assert.equal(requests,1);
    assert.equal(h.msg.mes,'<content>他认真地检查柜子。</content>\n“保留对白。”他拿起两个杯子。');
    assert.equal(h.msg.swipes[0],h.msg.mes);
    assert.equal(getMessageDiffMeta(h.msg,'swipe:0').originalMes,current);
    assert.deepEqual(getMessageDiffMeta(h.msg,'main'),priorMain);h.assertUntouched();
});
