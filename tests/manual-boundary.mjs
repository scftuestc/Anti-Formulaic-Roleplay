// Owns manual rewrite copy trimming and bounded correction through actual writeback.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAiRewriteForMessageNow, cancelAiRewriteTask } from '../src/aiRewrite/runtime.js';
import { applyAcceptedRewrites } from '../src/aiRewrite/apply.js';
import { installManualProxy, setupManualRewrite } from './helpers/manual-rewrite.mjs';

function checkSingleTarget(t, kind, { source, match, target, reply, expected, aiText }) {
    const rewrite = setupManualRewrite(t, kind, source);
    if (match) rewrite.settings.rules[0].subRules[0].targets = [match];
    const task = rewrite.buildTask();
    assert.equal(task.items.length, 1);
    const [item] = task.items;
    if (target !== undefined) assert.equal(item.text, target);

    const result = applyAcceptedRewrites(task, new Map([[item.id, reply]]));
    assert.equal(result.committed, true, result.reason);
    assert.equal(rewrite.message.mes, expected);
    const history = rewrite.metadata();
    assert.equal(history.originalMes, source);
    assert.equal(history.programMes, expected);
    if (aiText !== undefined) assert.equal(history.aiMes, aiText);
    rewrite.assertUntouched();
}

const inscription = '面板上，有一行用激光刻下的、如今已与涂层融为一体的银色花体铭文，';
const inscriptionSource = inscription + '“Archive”。\n他极其认真地记录。';
const copiedName = '面板上有一行用激光刻下的银色花体铭文，“Archive”，已与涂层融为一体。';
const revisedNote = '他认真地记录。';

function setupInscription(t, kind) {
    const rewrite = setupManualRewrite(t, kind, inscriptionSource);
    rewrite.settings.rules[0].subRules[0].targets = ['铭文', '极其'];
    return rewrite;
}

for (const kind of ['main', 'string', 'object']) {
    test(kind + ': copied quoted noun suffix is trimmed through actual writeback', t => {
        const tail = '“确认”的印记。';
        checkSingleTarget(t, kind, {
            source: '纸面留下了极其清晰的、名为' + tail,
            reply: '纸面留下了' + tail,
            expected: '纸面留下了' + tail,
        });
    });

    test(kind + ': contrast copy is removed without changing original negative facts or the next paragraph', t => {
        const tail = '\n\n那是归档，是备份，是保留。';
        checkSingleTarget(t, kind, {
            source: '那不再是草稿，也不是副本。' + tail,
            match: '不再是',
            reply: '那不再是草稿或副本，而是归档，是备份，是保留。',
            expected: '那不再是草稿或副本。' + tail,
        });
    });

    test(kind + ': synthetic sound suffix copy leaves the original message intact', t => {
        const source = '那只放在桌面的、带有金属搭扣的箱子，发出了轻微的“咔哒”声。';
        checkSingleTarget(t, kind, { source, match: '轻微', reply: source, expected: source });
    });

    test(kind + ': synthetic keeps word-order edit and removes only the copied subject', t => {
        const prefix = '架子上的铁盒“哐当”';
        const tail = '\n\n管理员没有回头，也不需要回头。';
        checkSingleTarget(t, kind, {
            source: prefix + '一声掉在了地上，发出清脆的声响。' + tail,
            match: '一声',
            reply: '铁盒掉在了地上，发出清脆的响声。',
            expected: prefix + '掉在了地上，发出清脆的响声。' + tail,
        });
    });

    test(kind + ': interior copied name preserves target facts and still applies independent edits', t => {
        const rewrite = setupInscription(t, kind);
        const task = rewrite.buildTask();
        assert.equal(task.items.length, 2);
        const replies = new Map(task.items.map(item => [item.id, item.text.includes('铭文') ? copiedName : revisedNote]));
        const result = applyAcceptedRewrites(task, replies);
        assert.equal(result.committed, true, result.reason);
        assert.equal(rewrite.message.mes, inscription + '“Archive”。\n' + revisedNote);
        assert.equal(rewrite.metadata().originalMes, inscriptionSource);
        rewrite.assertUntouched();
    });

    test(kind + ': preceding speech copied after cleaned narration is trimmed before punctuation and atomic writeback', t => {
        const quote = '“管理员甲，放下它！”';
        const target = '档案管理员的声音里第一次出现了罕见的、近乎严厉的急切。';
        const tail = '他拿来两个杯子——然后关上门。\n“保留后面的对白。”';
        const cleaned = '档案管理员的声音里第一次出现了罕见的急切。';
        checkSingleTarget(t, kind, {
            source: quote + target + tail,
            match: '近乎严厉',
            target,
            reply: cleaned + '：' + quote,
            aiText: quote + cleaned + tail,
            expected: quote + cleaned + tail.replace('——', '，'),
        });
    });
}

test('accepted naming-fragment completion preserves external term and dialogue through actual writeback', t => {
    const quote = '“好的。既然是读者的请求，我们当然会认真地、及时地回复。”';
    const tail = '“亲切”的笑意，' + quote;
    checkSingleTarget(t, 'main', {
        source: '管理员的语气里甚至带上了一丝可以称之为' + tail,
        match: '甚至',
        reply: '管理员的语气里带上了一丝笑意，' + quote,
        expected: '管理员的语气里带上了一丝' + tail,
    });
});

test('native target selection and writeback trim a copied short quote while preserving both source quotes', t => {
    checkSingleTarget(t, 'string', {
        source: '“别怕。”档案管理员的声音像是恶魔的低语，温柔地安抚着，“只是确认一下。”',
        match: '像是恶魔的低语',
        target: '档案管理员的声音像是恶魔的低语，温柔地安抚着，',
        reply: '“别怕。”档案管理员说道，',
        expected: '“别怕。”档案管理员说道，“只是确认一下。”',
    });
});

test('native writeback removes the reported narration copy before punctuation cleanup, preserving actions and counts', t => {
    const sentence = '档案管理员满意地看着这一切。';
    checkSingleTarget(t, 'object', {
        source: sentence + '他极其认真地整理文件——随后拿起两个杯子。\n“保留对白。”',
        reply: sentence + '他整理文件——随后拿起两个杯子。',
        expected: sentence + '他整理文件，随后拿起两个杯子。\n“保留对白。”',
    });
});

test('native selection around a quoted term trims an added long suffix without touching the term or other page', t => {
    const tail = '最重要、最珍视的职责，守护着这里的所有人。';
    const source = '他以身为“刀”' + tail;
    checkSingleTarget(t, 'string', { source, match: '职责', target: tail, reply: tail + '“刀”' + tail, expected: source });
});

test('native split targets keep earlier simile cleanup while trimming a comma/adverb variant of a copied quoted-term tail', t => {
    const first = '他像机器一样执行着';
    const tail = '的命令，每一次都用尽全力，将手中的两个零件，紧紧地固定在底座上。';
    const source = first + '“检查”' + tail;
    const rewrite = setupManualRewrite(t, 'object', source);
    rewrite.settings.rules[0].subRules[0].targets = ['像', '每一次'];
    const task = rewrite.buildTask();
    assert.equal(task.items.length, 2);
    const cleaned = '的命令，每一次都用尽全力，将手中的两个零件紧紧固定在底座上。';
    const replies = new Map(task.items.map(item => [item.id, item.text === first ? '他执行着' : cleaned + '“检查”' + tail]));
    const result = applyAcceptedRewrites(task, replies);
    assert.equal(result.committed, true, result.reason);
    assert.equal(rewrite.message.mes, '他执行着“检查”' + cleaned);
    assert.equal(rewrite.metadata().originalMes, source);
    assert.equal(rewrite.metadata().programMes, rewrite.message.mes);
    rewrite.assertUntouched();
});

function targetIds(prompt) {
    return [...prompt.matchAll(/<rewrite_target id="([^"]+)"/gu)].map(match => match[1]);
}

for (const succeeds of [true, false]) {
    test('bounded interior-copy repair: successful=' + succeeds, async t => {
        const rewrite = setupInscription(t, 'string');
        const corrected = '面板上有一行以激光刻下、已与涂层融为一体的银色花体铭文，';
        const prompts = installManualProxy(t, (prompt, attempt) => {
            const [first, second] = targetIds(prompt);
            if (attempt === 1) return { [first]: copiedName, [second]: revisedNote };
            return { [first]: succeeds ? corrected : copiedName };
        });
        const result = await runAiRewriteForMessageNow(1, { manual: true });

        assert.equal(prompts.length, 2);
        const originalIds = targetIds(prompts[0]);
        assert.equal(originalIds.length, 2);
        assert.deepEqual(targetIds(prompts[1]), [originalIds[0]]);
        assert.ok(prompts[1].includes('替换边界纠正'));
        assert.equal(result.status, succeeds ? 'applied' : 'partial');
        assert.equal(rewrite.message.mes, (succeeds ? corrected : inscription) + '“Archive”。\n' + revisedNote);
        assert.equal(rewrite.metadata().originalMes, inscriptionSource);
        rewrite.assertUntouched();
    });
}

for (const mode of ['cancel', 'stale', 'invalid-json']) {
    test('boundary correction respects ' + mode, async t => {
        const source = '那里有极其清晰的、已与纸面融为一体的铭文，“确认”。';
        const rewrite = setupManualRewrite(t, 'main', source);
        const prompts = installManualProxy(t, (_prompt, attempt) => {
            if (attempt === 1) return { 'hit-1': '那里有清晰的铭文，“确认”，已与纸面融为一体。' };
            if (mode === 'cancel') {
                cancelAiRewriteTask();
                throw new DOMException('Aborted', 'AbortError');
            }
            if (mode === 'invalid-json') return 'bad JSON';
            rewrite.message.mes = '用户新写的正文。';
            return { 'hit-1': '那里有清晰的、已与纸面融为一体的铭文，' };
        });
        await runAiRewriteForMessageNow(1, { manual: true });
        assert.equal(prompts.length, 2);
        assert.equal(rewrite.message.mes, mode === 'stale' ? '用户新写的正文。' : source);
        rewrite.assertUntouched();
    });
}
