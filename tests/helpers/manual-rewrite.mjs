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
    const neighbor = { is_user: false, mes: '其他楼层。', __blai_diff_branch_meta: { main: {
        originalMes: '其他楼层。', programMes: '其他楼层。', aiMes: null, reverted: false } } };
    const msg = makeAssistantMessage(text, { fixture: true });
    if (kind !== 'main') {
        msg.swipe_id = 1;
        msg.swipes = ['另一个分支。', kind === 'object' ? { mes: text, custom: 'preserve' } : text];
        writeMessageDiffProgram(msg, 'swipe:0', '另一个分支。', '另一个分支。');
    }
    const { chat } = installFakeHost({ t, chat: [neighbor, msg], settings, chatId: 'fixture' });
    restoreAfter(t, () => resetAiRewriteRuntimeState());
    const key = getMessageDiffBranchKey(msg);
    if (previousAi) writeMessageDiffAiStage(msg, key, oldOriginal, oldProgram, oldProgram);
    else writeMessageDiffProgram(msg, key, oldOriginal, oldProgram);
    const unchangedNeighbor = structuredClone(neighbor);
    const otherBranch = structuredClone(msg.__blai_diff_branch_meta['swipe:0']);
    const build = () => {
        const result = buildAiRewriteTaskCheck(1, { manual: true });
        assert.ok(result.task, result.reason);
        return result.task;
    };
    const reply = task => new Map(task.items.map(item => [item.id, rewritten]));
    const assertUntouched = () => {
        assert.deepEqual(neighbor, unchangedNeighbor);
        if (kind !== 'main') {
            assert.equal(msg.swipes[0], '另一个分支。');
            assert.deepEqual(msg.__blai_diff_branch_meta['swipe:0'], otherBranch);
            if (kind === 'object') assert.equal(msg.swipes[1].custom, 'preserve');
        }
    };
    return { msg, chat, settings, key, build, reply, assertUntouched, meta: () => getMessageDiffMeta(msg, key) };
}
