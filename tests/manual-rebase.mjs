// Owns manual rewrite source selection, edited history, empty messages and stale results.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { buildAiRewriteTaskCheck, runAiRewriteForMessageNow, cancelAiRewriteTask } from '../src/aiRewrite/runtime.js';
import { applyAcceptedRewrites, applyProgramFallbackRewrites } from '../src/aiRewrite/apply.js';
import { resolveManualProgramTail } from '../src/aiRewrite/task.js';
import {
    writeMessageDiffProgram, writeMessageDiffAiStage, clearMessageDiffMeta, getMessageDiffMeta, setMessageDiffReverted,
} from '../src/diff/messageMeta.js';
import { applyScopedCompiledReplacements } from '../src/rules/engine.js';
import { getAiRewriteRuntimeLog, clearAiRewriteDebugLog } from '../src/aiRewrite/debug.js';
import { oldOriginal, oldProgram, edited, rewritten, setupManualRewrite, installManualProxy } from './helpers/manual-rewrite.mjs';

for (const kind of ['main', 'string', 'object']) {
    for (const previousAi of [false, true]) {
        test(`${kind}: edits before request rebase ${previousAi ? 'AI' : 'Program'} history on successful commit`, t => {
            const rewrite = setupManualRewrite(t, kind, edited, previousAi);
            const previous = structuredClone(rewrite.metadata());
            const task = rewrite.buildTask();
            assert.equal(task.rebaseFromCurrentText, true);
            assert.equal(task.originalText, edited);
            assert.deepEqual(rewrite.metadata(), previous, 'building a request must not mutate history');
            const result = applyAcceptedRewrites(task, rewrite.reply(task));
            assert.equal(result.committed, true, result.reason);
            assert.equal(rewrite.message.mes, rewritten + '\n“保留对白。”他拿起两个杯子。');
            assert.equal(rewrite.metadata().originalMes, edited);
            assert.equal(rewrite.metadata().programMes, rewrite.message.mes);
            if (kind !== 'main') {
                const swipe = rewrite.message.swipes[1];
                assert.equal(typeof swipe === 'string' ? swipe : swipe.mes, rewrite.message.mes);
            }
            rewrite.assertUntouched();
        });
    }
}

test('unedited repeat request keeps retained Original and does not rebase', t => {
    const rewrite = setupManualRewrite(t, 'main', oldProgram);
    const task = rewrite.buildTask();
    assert.equal(task.rebaseFromCurrentText, false);
    assert.equal(task.originalText, oldOriginal);
    assert.equal(applyAcceptedRewrites(task, rewrite.reply(task)).committed, true);
    assert.equal(rewrite.metadata().originalMes, oldOriginal);
});

for (const tail of ['<host-tail>unchanged</host-tail>', '\n\n<host-tail>unchanged</host-tail>']) {
    test('supported host tail survives without entering retained stage chain: ' + JSON.stringify(tail), t => {
        const rewrite = setupManualRewrite(t, 'main', oldProgram + tail);
        const task = rewrite.buildTask();
        assert.equal(task.rebaseFromCurrentText, false);
        assert.equal(applyAcceptedRewrites(task, rewrite.reply(task)).committed, true);
        assert.equal(rewrite.message.mes, rewritten + tail);
        assert.equal(rewrite.metadata().programMes, rewritten);
    });
}

test('trimmed Program plus host suffix keeps native suffix semantics', () => {
    const previous = { originalMes: oldOriginal, aiMes: null, programMes: oldProgram + '\n', reverted: false };
    assert.deepEqual(resolveManualProgramTail(oldProgram + '\n\nHOST', previous), { tail: '\n\nHOST', trimProgramEnd: true });
    assert.equal(resolveManualProgramTail(edited, previous), null);
});

for (const [name, mutate, reason] of [
    ['edit while request pending', ({ message }) => { message.mes += '稍后编辑。'; }, 'message-text-changed'],
    ['swipe while request pending', ({ message }) => {
        message.swipe_id = 0;
        message.mes = message.swipes[0];
    }, 'branch-changed'],
    ['message replacement', ({ chat, message }) => { chat[1] = structuredClone(message); }, 'message-ref-changed'],
    ['revert protection', ({ message }) => { setMessageDiffReverted(message, true); }, 'message-reverted'],
    ['concurrent stage writer', ({ message, branchKey }) => {
        writeMessageDiffProgram(message, branchKey, '另一来源。', '另一结果。');
    }, 'message-stage-changed'],
]) {
    test(name + ' still rejects stale result', t => {
        const rewrite = setupManualRewrite(t, 'string');
        const task = rewrite.buildTask();
        mutate(rewrite);
        const before = structuredClone(rewrite.chat);
        assert.equal(applyAcceptedRewrites(task, rewrite.reply(task)).reason, reason);
        assert.deepEqual(rewrite.chat, before);
    });
}

test('edited source without rule hits does not write metadata or resurrect old source', t => {
    const rewrite = setupManualRewrite(t, 'main', '他检查柜子。');
    const before = structuredClone(rewrite.chat);
    const result = buildAiRewriteTaskCheck(1, { manual: true });
    assert.equal(result.task, null);
    assert.match(result.reason, /未命中/);
    assert.deepEqual(rewrite.chat, before);
});

test('new message without history still rewrites normally', t => {
    const rewrite = setupManualRewrite(t);
    assert.equal(clearMessageDiffMeta(rewrite.message), true);
    assert.equal(rewrite.metadata(), null);
    const task = rewrite.buildTask();
    assert.equal(task.rebaseFromCurrentText, false);
    assert.equal(task.originalText, edited);
    assert.equal(applyAcceptedRewrites(task, rewrite.reply(task)).committed, true);
});

test('Program fallback on edited source preserves edits, dialogue, counts and applies normal cleanup', t => {
    const rewrite = setupManualRewrite(t);
    const task = rewrite.buildTask();
    const result = applyProgramFallbackRewrites(task);
    assert.equal(result.committed, true, result.reason);
    assert.ok(rewrite.message.mes.includes('柜子'));
    assert.ok(!rewrite.message.mes.includes('桌面'));
    assert.ok(rewrite.message.mes.includes('“保留对白。”他拿起两个杯子。'));
    assert.equal(rewrite.message.mes.includes('—'), false);
    rewrite.assertUntouched();
});

test('full manual request, valid model response, rebase and native atomic writeback succeed together', async t => {
    const rewrite = setupManualRewrite(t, 'object');
    const prompts = installManualProxy(t, () => ({ 'hit-1': rewritten }));
    await runAiRewriteForMessageNow(1, { manual: true });
    assert.equal(prompts.length, 1);
    assert.ok(rewrite.message.mes.startsWith(rewritten));
    assert.equal(rewrite.metadata().originalMes, edited);
    rewrite.assertUntouched();
});

test('cancelling an edited-body request preserves live text and old history', async t => {
    const rewrite = setupManualRewrite(t);
    const before = structuredClone(rewrite.chat);
    const sent = deferred();
    globalThis.fetch = (_url, options) => {
        sent.resolve();
        return waitForAbort(options.signal);
    };
    const running = runAiRewriteForMessageNow(1, { manual: true });
    await sent.promise;
    cancelAiRewriteTask('fixture-cancel');
    await running;
    assert.deepEqual(rewrite.chat, before);
});

test('final Program processors still run on accepted AI output', t => {
    const rewrite = setupManualRewrite(t);
    const task = rewrite.buildTask();
    const result = applyAcceptedRewrites(task, new Map(task.items.map(item => [item.id, '他检查柜子——随后离开。'])));
    assert.equal(result.committed, true);
    assert.equal(rewrite.message.mes, '他检查柜子，随后离开。\n“保留对白。”他拿起两个杯子。');
    assert.equal(applyScopedCompiledReplacements(rewrite.metadata().aiMes, task.programProcessors, task.settings), rewrite.message.mes);
});

const dialogue = '\n“保留对白。”他拿起两个杯子。';
const currentBody = '<content>他极其认真地检查柜子。</content>' + dialogue;
const revisedSentence = '他认真地检查柜子。';
const revisedBody = '<content>' + revisedSentence + '</content>' + dialogue;

for (const kind of ['main', 'string', 'object']) {
    for (const [name, original, program] of [
        ['empty Original and Program', '', ''],
        ['empty Original but nonempty Program', '', '<content>他极其认真地检查柜子。</content>'],
        ['nonempty Original but empty Program', '<content>他极其认真地检查旧桌面。</content>', ''],
        ['whitespace-only Original and Program', ' \n ', '\n\n'],
    ]) {
        test(kind + ': ' + name + ' cannot hide saved current content before a manual rewrite', t => {
            const rewrite = setupManualRewrite(t, kind, currentBody);
            rewrite.settings.aiRewrite.xmlScopeTag = 'content';
            writeMessageDiffProgram(rewrite.message, rewrite.branchKey, original, program);
            const before = structuredClone(rewrite.chat);

            const task = rewrite.buildTask();
            assert.equal(task.originalText, currentBody);
            assert.equal(task.rebaseFromCurrentText, true);
            assert.equal(task.items.length, 1);
            assert.deepEqual(rewrite.chat, before);

            const result = applyAcceptedRewrites(task, new Map([[task.items[0].id, revisedSentence]]));
            assert.equal(result.committed, true, result.reason);
            assert.equal(rewrite.message.mes, revisedBody);
            assert.equal(rewrite.metadata().originalMes, currentBody);
            assert.equal(rewrite.metadata().programMes, rewrite.message.mes);
            rewrite.assertUntouched();
        });
    }
}

test('truly empty current message and empty history remain unsent without an API call or metadata changes', async t => {
    const rewrite = setupManualRewrite(t, 'string', '');
    writeMessageDiffProgram(rewrite.message, rewrite.branchKey, '', '');
    clearAiRewriteDebugLog();
    const before = structuredClone(rewrite.chat);
    globalThis.fetch = t.mock.fn(async () => { throw new Error('Empty source must not be sent'); });

    assert.equal(buildAiRewriteTaskCheck(1, { manual: true }).reason, '目标消息为空');
    await runAiRewriteForMessageNow(1, { manual: true });
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepEqual(rewrite.chat, before);

    const event = getAiRewriteRuntimeLog().find(item => item.stage === 'task-source-empty');
    assert.ok(event);
    assert.equal(event.details.index, 1);
    assert.equal(event.details.currentTextLength, 0);
    assert.equal(event.details.retainedOriginalLength, 0);
    assert.equal(event.details.currentHasText, false);
    assert.equal(event.details.messageTextType, 'string');
});

test('legitimately empty Program keeps nonempty retained Original when the live message is also empty', t => {
    const rewrite = setupManualRewrite(t, 'string', '');
    writeMessageDiffProgram(rewrite.message, rewrite.branchKey, oldOriginal, '');
    const task = rewrite.buildTask();
    assert.equal(task.rebaseFromCurrentText, false);
    assert.equal(task.originalText, oldOriginal);
});

test('a nonempty current body with stale empty history still requires a complete configured XML scope', t => {
    const rewrite = setupManualRewrite(t, 'string', '他极其认真地检查柜子。');
    rewrite.settings.aiRewrite.xmlScopeTag = 'content';
    writeMessageDiffProgram(rewrite.message, rewrite.branchKey, '', '');
    const before = structuredClone(rewrite.chat);
    const check = buildAiRewriteTaskCheck(1, { manual: true });
    assert.equal(check.task, null);
    assert.match(check.reason, /未找到完整 <content>/u);
    assert.deepEqual(rewrite.chat, before);
});

for (const stage of ['Program', 'AI']) {
    test('single Swipe 0: empty ' + stage + ' history rewrites current saved content through the complete manual request', async t => {
        const rewrite = setupManualRewrite(t, 'main', currentBody);
        const { message, settings } = rewrite;
        const priorMain = structuredClone(rewrite.metadata());
        settings.aiRewrite.xmlScopeTag = 'content';
        message.swipe_id = 0;
        message.swipes = [currentBody];
        if (stage === 'AI') writeMessageDiffAiStage(message, 'swipe:0', '', '', '');
        else writeMessageDiffProgram(message, 'swipe:0', '', '');
        const prompts = installManualProxy(t, () => ({ 'hit-1': revisedSentence }));

        await runAiRewriteForMessageNow(1, { manual: true });
        assert.equal(prompts.length, 1);
        assert.ok(prompts[0].includes('检查柜子'));
        assert.ok(!prompts[0].includes('检查桌面'));
        assert.equal(message.mes, revisedBody);
        assert.equal(message.swipes[0], message.mes);
        assert.equal(getMessageDiffMeta(message, 'swipe:0').originalMes, currentBody);
        assert.deepEqual(getMessageDiffMeta(message, 'main'), priorMain);
        rewrite.assertUntouched();
    });
}
