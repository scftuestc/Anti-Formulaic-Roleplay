// Owns synthetic manual rewrite sessions, retained history and untouched branch checks.
import assert from 'node:assert/strict';
import { installGlobals, restoreAfter } from './globals.mjs';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeRewriteSettings } from './host.mjs';
import { buildAiRewriteTaskCheck, resetAiRewriteRuntimeState } from '../../src/aiRewrite/runtime.js';
import { writeMessageDiffProgram, writeMessageDiffAiStage, getMessageDiffMeta } from '../../src/diff/messageMeta.js';
import { getMessageDiffBranchKey } from '../../src/chat/messageBranch.js';

export const oldOriginal = '他极其认真地检查桌面——随后停下。';
export const oldProgram = '他极其认真地检查桌面，随后停下。';
export const edited = '他极其认真地检查柜子——随后离开。\n“保留对白。”他拿起两个杯子。';
export const rewritten = '他认真地检查柜子，随后离开。';

export function setupManualRewrite(t, kind = 'main', text = edited, previousAi = false) {
    restoreAfter(t, installDocumentStub());
    restoreAfter(t, installGlobals({ CultivationRuleRouter: {}, fetch: undefined }));
    resetAiRewriteRuntimeState();
    const settings = makeRewriteSettings([
        { enabled: true, mode: 'text', rewriteMode: 'ai', targets: ['极其'], replacements: [''], aiPromptTemplate: 'Remove excess intensity; preserve meaning.' },
        { enabled: true, mode: 'regex', rewriteMode: 'program', targets: ['—+'], replacements: ['，'] },
    ]);
    const neighbor = makeAssistantMessage('其他楼层。');
    writeMessageDiffProgram(neighbor, 'main', neighbor.mes, neighbor.mes);
    const message = makeAssistantMessage(text, { fixture: true });
    if (kind !== 'main') {
        message.swipe_id = 1;
        message.swipes = ['另一个分支。', kind === 'object' ? { mes: text, custom: 'preserve' } : text];
        writeMessageDiffProgram(message, 'swipe:0', '另一个分支。', '另一个分支。');
    }
    const { chat } = installFakeHost({ t, chat: [neighbor, message], settings, chatId: 'fixture' });
    restoreAfter(t, () => resetAiRewriteRuntimeState());
    const branchKey = getMessageDiffBranchKey(message);
    if (previousAi) writeMessageDiffAiStage(message, branchKey, oldOriginal, oldProgram, oldProgram);
    else writeMessageDiffProgram(message, branchKey, oldOriginal, oldProgram);
    const unchangedNeighbor = structuredClone(neighbor);
    // Compare the stored branch, including fields the normalized reader might omit.
    const otherBranch = structuredClone(message.__blai_diff_branch_meta['swipe:0']);
    const buildTask = () => {
        const result = buildAiRewriteTaskCheck(1, { manual: true });
        assert.ok(result.task, result.reason);
        return result.task;
    };
    const reply = task => new Map(task.items.map(item => [item.id, rewritten]));
    const assertUntouched = () => {
        assert.equal(chat[0], neighbor);
        assert.equal(chat[1], message);
        assert.deepEqual(neighbor, unchangedNeighbor);
        if (kind !== 'main') {
            assert.equal(message.swipes[0], '另一个分支。');
            assert.deepEqual(message.__blai_diff_branch_meta['swipe:0'], otherBranch);
            if (kind === 'object') assert.equal(message.swipes[1].custom, 'preserve');
        }
    };
    const metadata = () => getMessageDiffMeta(message, branchKey);
    return { message, chat, settings, branchKey, buildTask, reply, assertUntouched, metadata };
}

// Inspect captured prompts after the task settles so request error handling cannot swallow assertions.
export function installManualProxy(t, respond) {
    const prompts = [];
    restoreAfter(t, installGlobals({
        async fetch(_url, options) {
            const prompt = JSON.parse(options.body).messages[0].content;
            prompts.push(prompt);
            const reply = respond(prompt, prompts.length);
            const content = typeof reply === 'string' ? reply : JSON.stringify(reply);
            return Response.json({ choices: [{ message: { content } }] });
        },
    }));
    return prompts;
}
