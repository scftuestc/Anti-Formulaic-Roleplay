// Owns canonical snapshot validation and SQLite hydration/materialization, not log ordering.
import { pinyin } from '../../../vendor/pinyin-pro/index.mjs';
import initSqlJs from '../../../vendor/sql.js/sql-wasm.mjs';
import { cloneJson, isRecord } from '../../util/primitives.js';
import {
    matchesHeader, normalizeSqlStructure, parseDdlColumnComments, parseDdlTableName, rebindCreateTableName,
} from './ddl.js';

const META_TABLE_NAME = '_acu_sheet_meta';
const META_TABLE_DDL = `CREATE TABLE IF NOT EXISTS ${META_TABLE_NAME} (
  sheet_key TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  name TEXT NOT NULL,
  order_no INTEGER DEFAULT 0,
  source_data_json TEXT,
  update_config_json TEXT,
  export_config_json TEXT,
  physical_table_name TEXT
);`;

export function assertCanonicalSheet(sheet, sheetKey) {
    if (!sheetKey.startsWith('sheet_') || !isRecord(sheet) || !Array.isArray(sheet.content)) {
        throw new Error(`Deep Clean Shujuku sheet is invalid: ${sheetKey}`);
    }
    const header = sheet.content[0];
    if (!Array.isArray(header) || header.length === 0 || header[0] !== 'row_id') {
        throw new Error(`Deep Clean Shujuku sheet has no canonical row_id header: ${sheetKey}`);
    }
    const rowIds = new Set();
    for (let rowIndex = 1; rowIndex < sheet.content.length; rowIndex += 1) {
        const row = sheet.content[rowIndex];
        if (!Array.isArray(row) || row.length !== header.length) {
            throw new Error(`Deep Clean Shujuku row width is invalid: ${sheetKey}/${rowIndex}`);
        }
        const rowId = String(row[0] ?? '').trim();
        if (!rowId || rowIds.has(rowId)) {
            throw new Error(`Deep Clean Shujuku row_id is invalid: ${sheetKey}/${rowIndex}`);
        }
        rowIds.add(rowId);
    }
}

export function assertCanonicalState(state) {
    if (!isRecord(state)) throw new Error('Deep Clean Shujuku replay state is invalid');
    Object.entries(state).forEach(([sheetKey, sheet]) => {
        if (sheetKey.startsWith('sheet_')) assertCanonicalSheet(sheet, sheetKey);
    });
}

// Only index a validated snapshot. Trimmed row IDs are unique within that sheet.
export function indexCanonicalRows(sheet) {
    const rows = new Map();
    for (let i = 1; i < sheet.content.length; i++) {
        const row = sheet.content[i];
        rows.set(String(row[0]).trim(), row);
    }
    return rows;
}

export function canonicalizeDisplayName(value) {
    return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

export function toAsciiSlug(value, maxLength = 48) {
    const canonical = canonicalizeDisplayName(value);
    if (!canonical) return '';
    return pinyin(canonical, {
        toneType: 'none',
        traditional: true,
        v: true,
        separator: '_',
        nonZh: 'consecutive',
    }).normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, Math.max(1, maxLength))
        .replace(/_+$/g, '');
}

const SQL_RESERVED_IDENTIFIERS = new Set([
    'abort', 'action', 'add', 'after', 'all', 'alter', 'analyze', 'and', 'as', 'asc', 'attach',
    'autoincrement', 'before', 'begin', 'between', 'by', 'cascade', 'case', 'cast', 'check',
    'collate', 'column', 'commit', 'conflict', 'constraint', 'create', 'cross', 'current_date',
    'current', 'current_time', 'current_timestamp', 'database', 'default', 'deferrable', 'deferred', 'delete',
    'desc', 'detach', 'distinct', 'drop', 'each', 'else', 'end', 'escape', 'except', 'exclude',
    'exclusive', 'exists', 'explain', 'fail', 'filter', 'first', 'following', 'for', 'foreign',
    'from', 'full', 'generated', 'glob', 'group', 'groups', 'having', 'if', 'ignore', 'immediate', 'in',
    'index', 'indexed', 'initially', 'inner', 'insert', 'instead', 'intersect', 'into', 'is',
    'isnull', 'join', 'key', 'last', 'left', 'like', 'limit', 'match', 'materialized', 'natural', 'no', 'not',
    'nothing', 'notnull', 'null', 'nulls', 'of', 'offset', 'on', 'or', 'order', 'others', 'outer',
    'over', 'partition', 'plan', 'pragma', 'preceding', 'primary', 'query', 'raise', 'range',
    'recursive', 'references', 'regexp', 'reindex', 'release', 'rename', 'replace', 'restrict',
    'returning', 'right', 'rollback', 'row', 'rowid', 'rows', 'savepoint', 'select', 'set', 'table', 'temp',
    'temporary', 'then', 'ties', 'to', 'transaction', 'trigger', 'unbounded', 'union', 'unique',
    'update', 'using', 'vacuum', 'values', 'view', 'virtual', 'when', 'where', 'window', 'with', 'without',
]);

export function mapSqlColumnIdentifiers(headers) {
    const used = new Set();
    return headers.map((header, index) => {
        const canonical = canonicalizeDisplayName(header);
        const isRowId = index === 0 && (canonical === 'row_id' || header == null);
        let base = isRowId ? 'row_id' : toAsciiSlug(String(header ?? '').normalize('NFKC').trim());
        base = base.replace(/^\d+/, (value) => `col_${value}`) || `col_${index + 1}`;
        if (!isRowId && (base === 'row_id' || SQL_RESERVED_IDENTIFIERS.has(base))) base = `col_${base}`;
        let sqlName = base;
        let suffix = 2;
        while (used.has(sqlName.toLowerCase())) sqlName = `${base}_${suffix++}`;
        used.add(sqlName.toLowerCase());
        return { index, sqlName, isRowId };
    });
}

function physicalTableName(sheet, sheetKey) {
    const displaySlug = toAsciiSlug(sheet?.name).replace(/_/g, '');
    const keySlug = toAsciiSlug(String(sheetKey).replace(/^sheet_/, '')).replace(/_/g, '');
    let candidate = (displaySlug || keySlug || 'sheet').slice(0, 48);
    if (/^[0-9]/.test(candidate) || ['sqlite_', '_acu_'].some((prefix) => candidate.startsWith(prefix))) {
        candidate = `table_${candidate}`;
    }
    return candidate.slice(0, 48) || 'table_sheet';
}

export function resolvePhysicalTableNames(state) {
    const result = new Map();
    const owners = new Map();
    Object.keys(state).filter((key) => key.startsWith('sheet_')).sort().forEach((sheetKey) => {
        const name = physicalTableName(state[sheetKey], sheetKey);
        const canonical = name.toLowerCase();
        if (owners.has(canonical)) throw new Error(`Deep Clean Shujuku physical table name collision: ${name}`);
        owners.set(canonical, sheetKey);
        result.set(sheetKey, name);
    });
    return result;
}

function quoteIdentifier(value) {
    return `"${String(value).replace(/"/g, '""')}"`;
}

function query(db, sql) {
    const results = db.exec(sql);
    return results.length > 0 ? results[0] : { columns: [], values: [] };
}

function tableInfo(db, tableName) {
    const result = query(db, `PRAGMA table_info(${quoteIdentifier(tableName)});`);
    return result.values.map((row) => ({
        name: String(row[1]),
        declaredType: String(row[2]),
        notNull: Number(row[3]) === 1,
        defaultValue: row[4],
        primaryKey: Number(row[5]) > 0,
    }));
}

export function createInsertPlan(sheet, schema, comments) {
    const headers = sheet.content[0].map((header) => String(header ?? '').trim());
    if (!sheet.sourceData?.ddl?.trim()) {
        const names = headers.map(canonicalizeDisplayName);
        if (names.some(name => !name) || new Set(names).size !== names.length || schema.length !== names.length) {
            throw new Error('Deep Clean Shujuku native sheet has invalid headers');
        }
        return schema.map((column, sourceIndex) => ({ column, sourceIndex }));
    }
    const nonEmptyHeaders = headers.filter(Boolean);
    if (new Set(nonEmptyHeaders).size !== nonEmptyHeaders.length) {
        throw new Error('Deep Clean Shujuku snapshot contains duplicate headers');
    }
    const mappings = [];
    const usedIndexes = new Set();
    schema.forEach((column) => {
        const candidates = headers
            .map((header, index) => ({ header, index }))
            .filter(({ header }) => matchesHeader(column.name, comments.get(column.name), header));
        if (candidates.length > 1) throw new Error(`Deep Clean Shujuku DDL column is ambiguous: ${column.name}`);
        if (candidates.length === 1) {
            const sourceIndex = candidates[0].index;
            if (usedIndexes.has(sourceIndex)) throw new Error(`Deep Clean Shujuku header is reused: ${headers[sourceIndex]}`);
            usedIndexes.add(sourceIndex);
            mappings.push({ column, sourceIndex });
        } else if (column.primaryKey || (column.notNull && column.defaultValue === null)) {
            throw new Error(`Deep Clean Shujuku required DDL column is missing: ${column.name}`);
        }
    });
    headers.forEach((header, sourceIndex) => {
        if (usedIndexes.has(sourceIndex)) return;
        const hasBusinessValue = sheet.content.slice(1).some((row) => row[sourceIndex] !== null && row[sourceIndex] !== undefined && row[sourceIndex] !== '');
        if (hasBusinessValue) throw new Error(`Deep Clean Shujuku header has no DDL column: ${header}`);
    });
    return mappings;
}

function normalizeCell(value, columnName) {
    if (value == null) return null;
    const text = String(value);
    return columnName.toLowerCase() === 'code_index' ? text.trim().normalize('NFKC').toUpperCase() : text;
}

function sqlLiteral(text) {
    if (text === null) return 'NULL';
    if (/^-?\d+(\.\d+)?$/.test(text)) return text;
    return `'${text.replace(/'/g, "''")}'`;
}

// Native snapshots may omit DDL. Only generated identifiers enter the temporary schema.
function nativeSheetDdl(sheet, tableName) {
    const fields = mapSqlColumnIdentifiers(sheet.content[0]).map(({ isRowId, sqlName }) =>
        isRowId ? 'row_id INTEGER PRIMARY KEY' : `${quoteIdentifier(sqlName)} TEXT`);
    return `CREATE TABLE ${quoteIdentifier(tableName)} (${fields.join(', ')})`;
}

function hydrateState(SQL, state) {
    assertCanonicalState(state);
    const physicalNames = resolvePhysicalTableNames(state);
    const preserveText = state.mate?.sqliteTextHydrationMode === 'preserve_text';
    const sheets = new Map();
    const db = new SQL.Database();
    try {
        db.run('PRAGMA foreign_keys = ON;');
        db.run(META_TABLE_DDL);
        Object.keys(state).filter((sheetKey) => sheetKey.startsWith('sheet_')).forEach((sheetKey) => {
            const sheet = state[sheetKey];
            const tableName = physicalNames.get(sheetKey);
            const sourceDdl = sheet.sourceData?.ddl ?? '';
            const ddl = sourceDdl.trim() ? rebindCreateTableName(sourceDdl, tableName) : nativeSheetDdl(sheet, tableName);
            db.run(ddl);
            const schema = tableInfo(db, tableName);
            if (schema.length === 0 || schema[0].name !== 'row_id'
                || schema[0].declaredType.toUpperCase() !== 'INTEGER' || !schema[0].primaryKey) {
                throw new Error(`Deep Clean Shujuku DDL has no row_id primary key: ${sheetKey}`);
            }
            const comments = parseDdlColumnComments(normalizeSqlStructure(sourceDdl));
            const insertPlan = createInsertPlan(sheet, schema, comments);
            const columns = insertPlan.map(({ column }) => quoteIdentifier(column.name)).join(', ');
            const insert = `INSERT OR ABORT INTO ${quoteIdentifier(tableName)} (${columns}) VALUES`;
            const boundInsert = `${insert} (${insertPlan.map(() => '?').join(', ')});`;
            for (const row of sheet.content.slice(1)) {
                const values = insertPlan.map(({ column, sourceIndex }) => normalizeCell(row[sourceIndex], column.name));
                // Hydrating a snapshot must never silently ignore or replace a conflicting row.
                if (preserveText) db.run(boundInsert, values);
                else db.run(`${insert} (${values.map(sqlLiteral).join(', ')});`);
            }
            db.run(
                `INSERT OR REPLACE INTO ${META_TABLE_NAME} (
                    sheet_key, uid, name, order_no, source_data_json,
                    update_config_json, export_config_json, physical_table_name
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
                [
                    sheetKey,
                    sheet.uid || sheetKey,
                    sheet.name || sheetKey,
                    sheet.orderNo ?? 0,
                    JSON.stringify(sheet.sourceData || {}),
                    JSON.stringify(sheet.updateConfig || {}),
                    JSON.stringify(sheet.exportConfig || {}),
                    tableName,
                ],
            );
            sheets.set(sheetKey, { schema, insertPlan });
        });
        return { db, sheets };
    } catch (error) {
        db.close();
        throw error;
    }
}

function sqliteValueToCell(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Uint8Array) return '[BLOB]';
    return String(value);
}

// Compare with the hydrated table on both sides so SQLite affinity alone never creates a target.
export function snapshotSqlRows(runtime, state, sheetKey) {
    const metadata = runtime.sheets.get(sheetKey);
    const sheet = state[sheetKey];
    if (!metadata || !sheet) throw new Error('Missing Shujuku SQL target');
    const name = resolvePhysicalTableNames(state).get(sheetKey);
    const result = query(runtime.db, `SELECT * FROM ${quoteIdentifier(name)};`);
    const headers = sheet.content[0];
    const positions = metadata.insertPlan.map(({ column, sourceIndex }) => [sourceIndex, result.columns.indexOf(column.name)]);
    const rows = new Map();
    for (const values of result.values) {
        const cells = Array(headers.length).fill(null);
        for (const [index, position] of positions) cells[index] = sqliteValueToCell(values[position]);
        if (!cells[0] || rows.has(cells[0])) throw new Error('Invalid Shujuku SQL row identity');
        rows.set(cells[0], cells);
    }
    return rows;
}

function parseMetadataJson(value, fieldName) {
    try {
        const parsed = JSON.parse(String(value ?? '{}'));
        if (!isRecord(parsed)) throw new Error();
        return parsed;
    } catch {
        throw new Error(`Deep Clean Shujuku SQL metadata is invalid: ${fieldName}`);
    }
}

export function materializeRuntime(runtime, state) {
    if (!runtime) return state;
    try {
        const metaResult = query(runtime.db, `SELECT * FROM ${META_TABLE_NAME};`);
        const metaColumnIndexes = new Map(metaResult.columns.map((name, index) => [name, index]));
        const metadataRows = metaResult.values.map((row) => {
            const at = (name) => metaColumnIndexes.has(name) ? row[metaColumnIndexes.get(name)] : null;
            return {
                sheetKey: String(at('sheet_key')),
                uid: String(at('uid')),
                name: String(at('name')),
                orderNo: Number(at('order_no')) || 0,
                sourceData: parseMetadataJson(at('source_data_json'), 'source_data_json'),
                updateConfig: parseMetadataJson(at('update_config_json'), 'update_config_json'),
                exportConfig: parseMetadataJson(at('export_config_json'), 'export_config_json'),
                physicalTableName: at('physical_table_name') == null ? '' : String(at('physical_table_name')),
            };
        });
        const metadataState = { mate: {} };
        metadataRows.forEach((metadata) => {
            metadataState[metadata.sheetKey] = {
                uid: metadata.uid,
                name: metadata.name,
                sourceData: metadata.sourceData,
                content: [],
            };
        });
        let currentPhysicalNames = null;
        try {
            currentPhysicalNames = resolvePhysicalTableNames(metadataState);
        } catch {
            // Match Shujuku's strict export lookup: a current-name resolution
            // failure still permits the persisted physical and DDL identities.
        }
        const findMetadata = (tableName) => {
            const stored = metadataRows.find((metadata) => metadata.physicalTableName === tableName);
            if (stored) return stored;
            const current = currentPhysicalNames
                ? metadataRows.find((metadata) => currentPhysicalNames.get(metadata.sheetKey) === tableName)
                : null;
            if (current) return current;
            const ddlMatches = metadataRows.filter((metadata) => parseDdlTableName(String(metadata.sourceData?.ddl || '')) === tableName);
            return ddlMatches.length === 1 ? ddlMatches[0] : null;
        };
        const tableNames = query(runtime.db, `SELECT name FROM sqlite_master
            WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '${META_TABLE_NAME}' ORDER BY rowid;`)
            .values.map((row) => String(row[0]));
        const next = Object.prototype.hasOwnProperty.call(state, 'mate') ? { mate: cloneJson(state.mate) } : {};
        tableNames.forEach((tableName) => {
            const metadata = findMetadata(tableName);
            if (!metadata || !metadata.sheetKey.startsWith('sheet_')) {
                throw new Error(`Deep Clean Shujuku SQL created an unowned table: ${tableName}`);
            }
            const result = query(runtime.db, `SELECT * FROM ${quoteIdentifier(tableName)};`);
            const ddlResult = query(runtime.db, `SELECT sql FROM sqlite_master WHERE type='table' AND name=${sqlLiteral(tableName)};`);
            const ddl = String(ddlResult.values[0]?.[0] || '');
            const comments = parseDdlColumnComments(ddl);
            const columns = result.columns.length > 0
                ? result.columns
                : tableInfo(runtime.db, tableName).map((column) => column.name);
            const header = metadata.sourceData.ddl?.trim()
                ? columns.map((column) => column === 'row_id' ? 'row_id' : (comments.get(column) || column))
                : [...state[metadata.sheetKey].content[0]];
            next[metadata.sheetKey] = {
                uid: metadata.uid,
                name: metadata.name,
                orderNo: metadata.orderNo,
                sourceData: metadata.sourceData,
                updateConfig: metadata.updateConfig,
                exportConfig: metadata.exportConfig,
                content: [header, ...result.values.map((row) => row.map(sqliteValueToCell))],
            };
        });
        assertCanonicalState(next);
        return next;
    } finally {
        runtime.db.close();
    }
}

export async function createSqlRuntime(state) {
    const SQL = await initSqlJs({
        locateFile: () => new URL('../../../vendor/sql.js/sql-wasm.wasm', import.meta.url).href,
    });
    return hydrateState(SQL, state);
}

export async function describeStateSchemas(state) {
    const runtime = await createSqlRuntime(state);
    try {
        return runtime.sheets;
    } finally {
        runtime.db.close();
    }
}
