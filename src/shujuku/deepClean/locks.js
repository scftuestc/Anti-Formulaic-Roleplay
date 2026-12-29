// Owns read-only lock lookup for saved chats. The live API always describes the open chat.
import { DeepCleanWriteError } from '../../deepClean/writeErrors.js';
import { isRecord } from '../../util/primitives.js';
import { parseShujukuIsolatedData } from '../storageEvidence.js';

function invalidLocks() {
    throw new DeepCleanWriteError('shujuku_validation', '无法核对 Shujuku 的表格锁定设置。');
}

export function readChatLocks({ context, chatId } = {}, isolationKey) {
    if (!chatId) return {};
    const slot = isolationKey ? encodeURIComponent(isolationKey) : '__default__';
    const namespace = context?.extensionSettings?.__userscripts?.shujuku_v120__userscript_settings_v1;
    const raw = namespace?.[`shujuku_v120_profile_v1__${slot}__settings`];
    if (raw == null) return {};
    const settings = parseShujukuIsolatedData(raw);
    if (!settings || (settings.tableUpdateLocks != null && !isRecord(settings.tableUpdateLocks))) invalidLocks();
    const name = String(chatId).split(/[\\/]/).at(-1).replace(/\.jsonl?$/, '').trim();
    const locks = settings.tableUpdateLocks?.[`${name}::${isolationKey}`] ?? {};
    if (!isRecord(locks)) invalidLocks();
    return locks;
}

export function lockedCells(bucket, sheet) {
    if (bucket == null) return () => false;
    if (!isRecord(bucket) || (bucket.v != null && bucket.v !== 2)) invalidLocks();
    const { rowIds = [], colNames = [], cells = [], rows = [], cols = [] } = bucket;
    if (![rowIds, colNames, cells, rows, cols].every(Array.isArray)) invalidLocks();
    const lockedRows = new Set(rowIds.map(String));
    const lockedColumns = new Set(colNames.map(String));
    const lockedPairs = new Set();
    const rowAt = index => String(sheet.content[Number(index) + 1]?.[0] ?? '').trim();
    const columnAt = index => sheet.content[0][Number(index) + 1];
    if (bucket.v !== 2) {
        for (const index of rows) lockedRows.add(rowAt(index));
        for (const index of cols) lockedColumns.add(columnAt(index));
    }
    for (const cell of cells) {
        if (bucket.v === 2) {
            if (!Array.isArray(cell) || cell.length !== 2) invalidLocks();
            lockedPairs.add(`${cell[0]}\u0000${cell[1]}`);
        } else {
            const match = /^(\d+):(\d+)$/.exec(cell);
            if (!match) invalidLocks();
            lockedPairs.add(`${rowAt(match[1])}\u0000${columnAt(match[2])}`);
        }
    }
    return (id, name) => lockedRows.has(id) || lockedColumns.has(name) || lockedPairs.has(`${id}\u0000${name}`);
}

// Profile changes do not advance the chat integrity token.
export function guardChatLocks(options, changes) {
    const keys = [...new Set(changes.map(change => change.locator.isolationKey))];
    const snapshot = () => JSON.stringify(keys.map(key => readChatLocks(options, key)));
    const initial = snapshot();
    return () => {
        if (snapshot() !== initial) throw new DeepCleanWriteError('conflict', 'Shujuku 的表格锁定设置已改变，请重新扫描。');
    };
}
