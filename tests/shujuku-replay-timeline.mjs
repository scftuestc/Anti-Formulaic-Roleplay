import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCurrentShujukuV2CellChanges, projectLateV1ShujukuCells, readCurrentShujukuV2Cells } from '../src/shujuku/deepClean/replay.js';
import { archive, cell, change, entry, frame, loadReplaySql, message, sheet, sheetKey, timelineEvent } from './helpers/shujuku.mjs';

await loadReplaySql();

function namedSheet(uid, name, tableAliases = []) {
    const data = sheet();
    data.uid = uid;
    data.name = name;
    data.sourceData.tableAliases = tableAliases;
    return data;
}

function keyedEvent(ordinal, kind, data, afterSeq = 0) {
    const event = timelineEvent(ordinal, kind, afterSeq, data);
    event.checkpoint.sheetKey = data.uid;
    return event;
}

for (const [kind, current] of [
    ['same name', namedSheet('sheet_current', '  ＬＯＧ ')],
    ['renamed table', namedSheet('sheet_current', 'Journal', [' log '])],
]) {
    test(`V2 hides both historical keys without affecting another sheet (${kind})`, async () => {
        const root = frame(sheet());
        root.checkpoint.data.sheet_current = current;
        root.checkpoint.data.sheet_other = namedSheet('sheet_other', 'Other');
        const hide = keyedEvent(0, 'sheet_hide', current);
        if (kind === 'same name') root.perSheetCheckpoints = { sheet_current: hide.checkpoint };
        else root.sheetTimelineEvents = [hide];
        const chat = archive(root);
        const before = structuredClone(chat);
        const cells = await readCurrentShujukuV2Cells(chat);
        assert.deepEqual(cells.map(item => item.sheetKey), ['sheet_other', 'sheet_other']);
        for (const key of [sheetKey, 'sheet_current']) {
            const stale = change('label', 'A', 'X');
            stale.locator.sheetKey = key;
            await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [stale]), /not active/);
        }
        assert.deepEqual(chat, before);
    });
}

test('V2 redirects an unambiguous hide and reveal to the existing key, including later log entries', async () => {
    const other = namedSheet('sheet_current', 'New name', ['Log']);
    const root = frame(sheet(), entry(1, { kind: 'row_upsert', sheetKey: other.uid, rowId: '1', cells: ['1', 'new', 'B'] }));
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', other), keyedEvent(1, 'sheet_reveal', other)];
    const chat = archive(root);
    const before = structuredClone(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'new'), cell('memo', 'B')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'new', 'saved')]);
    const saved = chat[1].TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.deepEqual(saved.sheetTimelineEvents, before.sheetTimelineEvents);
    assert.deepEqual(saved.logEntries[0], before.logEntries[0]);
    assert.equal(saved.logEntries[1].operations[0].sheetKey, sheetKey);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'saved'), cell('memo', 'B')]);
});

test('V2 binds a replacement to the only matching table and checks pending events against that key', async () => {
    const other = namedSheet('sheet_current', 'Other', ['Log']);
    other.content[1][1] = 'replacement';
    const root = frame(sheet(), entry(1, { kind: 'sheet_replace', sheetKey: other.uid, sheet: other }));
    const chat = archive(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'replacement'), cell('memo', 'B')]);
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_rebase', other, 2)];
    const before = structuredClone(chat);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'replacement', 'x')]), /timeline/);
    assert.deepEqual(chat, before);
});

test('V2 keeps prior names across schema changes and hides by the old name under another key', async () => {
    const root = frame(sheet());
    root.sheetTimelineEvents = [
        keyedEvent(0, 'sheet_rebase', namedSheet(sheetKey, 'New name')),
        keyedEvent(1, 'sheet_hide', namedSheet('sheet_other', 'Log')),
    ];
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), []);
});

test('a pending multi-key hide does not prevent an append to an unrelated table', async () => {
    const current = namedSheet('sheet_current', 'Journal', ['Log']);
    const root = frame(sheet());
    root.checkpoint.data.sheet_current = current;
    root.checkpoint.data.sheet_other = namedSheet('sheet_other', 'Other');
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', current, 1)];
    const chat = archive(root);
    const update = change('label', 'A', 'safe');
    update.locator.sheetKey = 'sheet_other';
    await applyCurrentShujukuV2CellChanges(chat, [update]);
    const cells = await readCurrentShujukuV2Cells(chat);
    assert.deepEqual(cells.map(item => [item.sheetKey, item.originalText]), [['sheet_other', 'safe'], ['sheet_other', 'B']]);
});

test('V2 rejects a bulk replacement that brings a redirected key back into the active state', async () => {
    const other = namedSheet('sheet_current', 'New name', ['Log']);
    const root = frame(sheet(), entry(1, { kind: 'data_replace', data: { [other.uid]: other } }));
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_rebase', other)];
    const chat = archive(root);
    const before = structuredClone(chat);
    await assert.rejects(readCurrentShujukuV2Cells(chat), /表身份/);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /表身份/);
    assert.deepEqual(chat, before);
});

test('V2 ignores sheet key and own UID aliases when matching a hide', async () => {
    const root = frame(namedSheet('shared', 'Log', ['shared', 'sheet_link']));
    root.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', namedSheet('sheet_other', 'Other', ['shared', 'sheet_link']))];
    assert.deepEqual(await readCurrentShujukuV2Cells([message(root)]), [cell('label', 'A'), cell('memo', 'B')]);
});

test('ambiguous active identities never reach V1/V2 projection or a V2 append', async () => {
    const current = namedSheet('sheet_current', 'Other', ['Log']);
    const root = frame(sheet());
    root.checkpoint.data.sheet_current = current;
    const hidden = structuredClone(root);
    hidden.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', current), keyedEvent(1, 'sheet_reveal', current)];
    const transitive = structuredClone(root);
    transitive.checkpoint.data.sheet_third = namedSheet('sheet_third', 'Third', ['Other']);
    transitive.sheetTimelineEvents = [keyedEvent(0, 'sheet_hide', sheet())];
    const updated = frame(sheet(), entry(1, { kind: 'meta_update', sheetKey, meta: { sourceData: { tableAliases: ['Other'] } } }));
    updated.checkpoint.data.sheet_current = namedSheet('sheet_current', 'Other');
    await assert.rejects(projectLateV1ShujukuCells(root.checkpoint.data, 'a'), /表身份/);
    for (const data of [root, hidden, transitive, updated]) {
        const chat = archive(data);
        const before = structuredClone(chat);
        await assert.rejects(readCurrentShujukuV2Cells(chat), /表身份/);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'X')]), /表身份/);
        assert.deepEqual(chat, before);
    }
});

test('V2 orders repeated sheet events by afterSeq then ordinal across SQL, hide and reveal', async () => {
    const root = frame(sheet(), entry(1, { kind: 'sql_batch', statements: ["UPDATE notes SET label = 'old'"] }),
        entry(2, { kind: 'sql_batch', statements: ["UPDATE notes SET memo = 'latest'"] }));
    root.sheetTimelineEvents = [
        timelineEvent(2, 'sheet_reveal', 1, sheet('new')),
        timelineEvent(1, 'sheet_hide', 1),
    ];
    const chat = archive(root);
    const before = structuredClone(chat);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'new'), cell('memo', 'latest')]);
    assert.deepEqual(chat, before);
    root.sheetTimelineEvents.unshift(timelineEvent(0, 'sheet_hide', 2));
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), []);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'old', 'x')]), /not active/);
    assert.equal(root.logEntries.length, 2);
});

test('V2 normalizes legacy timeline barriers before same-seq events and appends without changing history', async () => {
    const root = frame(sheet(), { ...entry(1), createdAt: 2 });
    const hide = timelineEvent(0, 'sheet_hide', 2).checkpoint;
    root.perSheetCheckpoints = { [sheetKey]: { ...hide, createdAt: 3 } };
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_reveal', 1, sheet('revealed'))];
    const chat = archive(root);
    const before = structuredClone(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'revealed'), cell('memo', 'B')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'revealed', 'updated')]);
    const saved = chat[1].TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.deepEqual(saved.perSheetCheckpoints, before.perSheetCheckpoints);
    assert.deepEqual(saved.sheetTimelineEvents, before.sheetTimelineEvents);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'updated'), cell('memo', 'B')]);
});

test('V2 schema timeline retains prior rows by header and merges checkpoint rows by row_id', async () => {
    const previous = sheet();
    previous.content.push(['2', 'keep', 'keep too']);
    const next = sheet();
    next.content = [['row_id', 'memo', 'label'], ['1', 'new memo', 'new label']];
    const root = frame(previous);
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_rebase', 0, next)];
    const chat = archive(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('memo', 'new memo'), cell('label', 'new label'),
        cell('memo', 'keep too', 'a', '2'), cell('label', 'keep', 'a', '2'),
    ]);
    next.content.pop();
    assert.deepEqual((await readCurrentShujukuV2Cells(chat)).slice(0, 2), [cell('memo', 'B'), cell('label', 'A')]);
    next.content[0].pop();
    await assert.rejects(readCurrentShujukuV2Cells(chat), /column reuse/);
});

test('schema rebase reserves exact headers before matching declared former names and carries them into SQL', async () => {
    const previous = sheet('A');
    previous.sourceData.columnAliases = { label: ['older'] };
    const next = sheet();
    next.content = [['row_id', 'title', 'memo']];
    next.sourceData = {
        ddl: 'CREATE TABLE notes (row_id INTEGER PRIMARY KEY, title TEXT, memo TEXT);',
        columnAliases: { title: ['memo', 'label'] },
    };
    const root = frame(previous, entry(1, {
        kind: 'sql_sheet_batch', sheetKey, statements: ["UPDATE notes SET older = older || '!'"],
    }));
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_rebase', 0, next)];
    const chat = archive(root);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('title', 'A!'), cell('memo', 'B')]);
    await applyCurrentShujukuV2CellChanges(chat, [change('title', 'A!', 'D')]);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('title', 'D'), cell('memo', 'B')]);
    next.content[0][2] = 'other';
    await assert.rejects(readCurrentShujukuV2Cells(archive(root)), /column reuse/);
});

test('V2 rejects malformed frame events before scanning or appending to a stale snapshot', async () => {
    const valid = timelineEvent(0, 'sheet_hide', 0);
    for (const badEvents of [
        {}, [null], [valid, valid], [{ ...valid, ordinal: -1 }], [{ ...valid, ordinal: 0.2 }],
        [{ ordinal: 0 }], [{ ordinal: 0, checkpoint: { ...valid.checkpoint, timeline: undefined } }],
        [timelineEvent(0, 'invalid', 0)], [timelineEvent(1, 'sheet_reveal', -1)],
        [{ ordinal: 0, checkpoint: { ...valid.checkpoint, timeline: { ...valid.checkpoint.timeline, activateAtMessageIndex: -1 } } }],
    ]) {
        const chat = archive({ ...frame(sheet()), sheetTimelineEvents: badEvents });
        const before = structuredClone(chat);
        await assert.rejects(readCurrentShujukuV2Cells(chat), /timeline|checkpoint/i);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /timeline|checkpoint/i);
        assert.deepEqual(chat, before);
    }
});

test('V2 reads a late introduction but refuses an append that would precede it', async () => {
    const root = frame(sheet());
    root.checkpoint.data = {};
    root.sheetTimelineEvents = [timelineEvent(0, 'sheet_introduction', 1)];
    const chat = archive(root);
    const before = structuredClone(chat);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [cell('label', 'A'), cell('memo', 'B')]);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /timeline/);
    assert.deepEqual(chat, before);
});

test('V2 does not skip malformed timeline-only evidence after a valid root', async () => {
    const chat = [{}, message(frame(sheet())), message({ sheetTimelineEvents: [timelineEvent(0, 'sheet_hide', 0)] })];
    await assert.rejects(readCurrentShujukuV2Cells(chat), /frame is unsupported/);
});

test('V2 appends to a headless frame using the last revision in the same isolation', async () => {
    const tail = frame(null);
    delete tail.headRevision;
    const chat = [
        { chat_metadata: {} }, message(frame(sheet())), message({ ...frame(null), headRevision: 'next' }),
        message({ ...frame(sheet()), headRevision: 'unrelated' }, 'b'), message(tail),
    ];
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]);
    const saved = chat.at(-1).TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.equal(saved.logEntries[0].parentRevision, 'next');
    assert.equal(saved.logEntries[0].baseRevision, 'next');
    assert.equal(saved.logEntries[0].seq, 1);
    assert.deepEqual(await readCurrentShujukuV2Cells(chat), [
        cell('label', 'x'), cell('memo', 'B'), cell('label', 'A', 'b'), cell('memo', 'B', 'b'),
    ]);
});

test('V2 refuses a broken latest full checkpoint instead of falling back to stale rows', async () => {
    const broken = frame(null);
    broken.checkpoint = { kind: 'full', data: null };
    const chat = [{ chat_metadata: {} }, message(frame(sheet())), message(broken)];
    const before = structuredClone(chat);
    await assert.rejects(readCurrentShujukuV2Cells(chat), /checkpoint/);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /checkpoint/);
    assert.deepEqual(chat, before);
    chat.push(message(frame(sheet('fresh'))));
    assert.equal((await readCurrentShujukuV2Cells(chat))[0].originalText, 'fresh');
});

test('V2 never edits a full snapshot superseded by a private transition cutoff', async () => {
    for (const [key, kind] of [
        ['compatTransitionCheckpoint', 'compat_replay_transition'],
        ['spv79TransitionCheckpoint', 'spv79_duplicate_row_id_transition'],
    ]) {
        const chat = [{ chat_metadata: {} }, message(frame(sheet())), message(frame(sheet()))];
        chat[1].TavernDB_ACU_IsolatedData.a[key] = {
            version: 1, kind, createdAt: 10, tolerances: [],
            cutoff: { messageIndex: 1, seq: 0, operationIndex: -1 },
            data: { [sheetKey]: sheet('private') },
        };
        const before = structuredClone(chat);
        await assert.rejects(readCurrentShujukuV2Cells(chat), /transition checkpoint/);
        await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /transition checkpoint/);
        assert.deepEqual(chat, before);
        chat.push(message(frame(sheet('new full'))));
        assert.equal((await readCurrentShujukuV2Cells(chat))[0].originalText, 'new full');
    }
});

test('V2 retains the prior isolation head across a new full root with no revision', async () => {
    const chat = [
        { chat_metadata: {} }, message(frame(sheet(), entry(1, { kind: 'unsupported' }))),
        message({ ...frame(sheet('fresh')), headRevision: null }),
    ];
    await applyCurrentShujukuV2CellChanges(chat, [change('label', 'fresh', 'x')]);
    const saved = chat.at(-1).TavernDB_ACU_IsolatedData.a.storageFrame;
    assert.equal(saved.logEntries[0].parentRevision, 'prior');
    assert.equal((await readCurrentShujukuV2Cells(chat))[0].originalText, 'x');
});

test('V2 does not use a non-string revision as the parent of an appended log', async () => {
    const chat = [{ chat_metadata: {} }, message({ ...frame(sheet()), headRevision: 123 })];
    const before = structuredClone(chat);
    await assert.rejects(applyCurrentShujukuV2CellChanges(chat, [change('label', 'A', 'x')]), /revision/);
    assert.deepEqual(chat, before);
});
