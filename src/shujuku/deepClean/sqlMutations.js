// Owns persisted SQL statement normalization, alias rebinding and transactional execution.
import { matchesHeader, normalizeSqlStructure, parseDdlColumnInfos, parseDdlTableName } from './ddl.js';
import { canonicalizeDisplayName, resolvePhysicalTableNames, toAsciiSlug } from './sqlRuntime.js';

function splitSqlValueList(value) {
    const values = [];
    let current = '';
    let inString = false;
    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (inString) {
            current += char;
            if (char === "'") {
                if (value[index + 1] === "'") current += value[++index];
                else inString = false;
            }
        } else if (char === "'") {
            inString = true;
            current += char;
        } else if (char === ',') {
            values.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    if (current.trim()) values.push(current);
    return values;
}

function normalizeCodeIndexLiteral(value) {
    if (!(value.startsWith("'") && value.endsWith("'") && value.length >= 2)) return value;
    const inner = value.slice(1, -1).replace(/''/g, "'");
    const normalized = inner.trim().normalize('NFKC').toUpperCase();
    return normalized === inner ? value : `'${normalized.replace(/'/g, "''")}'`;
}

function normalizeStatementValues(sql) {
    const insert = sql.match(/^(INSERT\s+INTO\s+\w+\s*)\(([^)]+)\)(\s*VALUES\s*)\((.+)\)\s*;?\s*$/is);
    if (insert) {
        const columns = insert[2].split(',').map((value) => value.trim()).filter(Boolean);
        const values = splitSqlValueList(insert[4]).map((value) => value.trim());
        if (columns.length === values.length) {
            let changed = false;
            const normalized = values.map((value, index) => {
                if (columns[index].toLowerCase() !== 'code_index') return value;
                const next = normalizeCodeIndexLiteral(value);
                changed ||= next !== value;
                return next;
            });
            if (changed) {
                const suffix = sql.trimEnd().endsWith(';') ? ';' : '';
                return `${insert[1]}(${columns.join(', ')})${insert[3]}(${normalized.join(', ')})${suffix}`;
            }
        }
    }
    const update = sql.match(/^(UPDATE\s+\w+\s+SET\s+)(.+?)(\s+WHERE\s+.+)?$/is);
    if (!update) return sql;
    let changed = false;
    const assignments = splitSqlValueList(update[2]).map((assignment) => {
        const match = assignment.match(/^(\s*\w+\s*)=\s*(.+)$/s);
        if (!match || match[1].trim().toLowerCase() !== 'code_index') return assignment;
        const rawValue = match[2].trim();
        const normalized = normalizeCodeIndexLiteral(rawValue);
        if (normalized === rawValue) return assignment;
        changed = true;
        return `${match[1]}= ${normalized}`;
    });
    return changed ? `${update[1]}${assignments.join(', ')}${update[3] || ''}` : sql;
}

function splitSqlStatements(sql) {
    const statements = [];
    let current = '';
    let inString = false;
    let stringChar = '';
    const input = String(sql || '').replace(/<!--|-->/g, '').trim();
    for (let index = 0; index < input.length; index += 1) {
        const char = input[index];
        if (inString) {
            current += char;
            if (char === stringChar) {
                if (input[index + 1] === stringChar) current += input[++index];
                else inString = false;
            }
        } else if (char === "'" || char === '"') {
            inString = true;
            stringChar = char;
            current += char;
        } else if (char === ';') {
            if (current.trim()) statements.push(normalizeStatementValues(normalizeSqlStructure(current.trim())));
            current = '';
        } else {
            current += char;
        }
    }
    if (current.trim()) statements.push(normalizeStatementValues(normalizeSqlStructure(current.trim())));
    return statements;
}

function decodeSqlIdentifier(value) {
    const text = String(value || '').trim();
    if (text.length >= 2 && ((text[0] === '"' && text.at(-1) === '"') || (text[0] === '`' && text.at(-1) === '`'))) {
        return text.slice(1, -1).split(text[0] + text[0]).join(text[0]);
    }
    if (text.length >= 2 && text[0] === '[' && text.at(-1) === ']') return text.slice(1, -1).split(']]').join(']');
    return text;
}

function sqlWordStart(char) {
    return /^[A-Za-z_\u0080-\uFFFF]$/.test(char);
}

function sqlWordPart(char) {
    return /^[A-Za-z0-9_$\u0080-\uFFFF]$/.test(char);
}

function tokenizeMutationSql(sql) {
    const tokens = [];
    let index = 0;
    let depth = 0;
    const commaDepths = new Set();
    while (index < sql.length) {
        const char = sql[index];
        const next = sql[index + 1];
        if (char === '-' && next === '-') {
            index += 2;
            while (index < sql.length && sql[index] !== '\n' && sql[index] !== '\r') index += 1;
        } else if (char === '/' && next === '*') {
            const end = sql.indexOf('*/', index + 2);
            if (end < 0) throw new Error('Deep Clean SQL has an unterminated comment');
            index = end + 2;
        } else if (char === "'") {
            index += 1;
            while (index < sql.length) {
                if (sql[index] !== "'") index += 1;
                else if (sql[index + 1] === "'") index += 2;
                else {
                    index += 1;
                    break;
                }
            }
            if (sql[index - 1] !== "'") throw new Error('Deep Clean SQL has an unterminated string');
        } else if (char === ',') {
            commaDepths.add(depth);
            index += 1;
        } else if (char === '(') {
            commaDepths.delete(depth);
            depth += 1;
            index += 1;
        } else if (char === ')') {
            depth = Math.max(0, depth - 1);
            index += 1;
        } else if (char === '"' || char === '`' || char === '[') {
            const quote = char;
            const close = quote === '[' ? ']' : quote;
            const start = index;
            let value = '';
            let closed = false;
            index += 1;
            while (index < sql.length) {
                if (sql[index] !== close) value += sql[index++];
                else if (sql[index + 1] === close) {
                    value += close;
                    index += 2;
                } else {
                    index += 1;
                    closed = true;
                    break;
                }
            }
            if (!closed) throw new Error('Deep Clean SQL has an unterminated quoted identifier');
            tokens.push({ start, end: index, value, quote, depth, commaBefore: commaDepths.delete(depth) });
        } else if (sqlWordStart(char)) {
            const start = index;
            index += 1;
            while (index < sql.length && sqlWordPart(sql[index])) index += 1;
            tokens.push({ start, end: index, value: sql.slice(start, index), quote: null, depth, commaBefore: commaDepths.delete(depth) });
        } else {
            index += 1;
        }
    }
    return tokens;
}

function isSqlKeyword(token, value) {
    return !!token && token.quote === null && token.value.toUpperCase() === value;
}

function qualifiedSqlTail(sql, tokens, start) {
    let token = tokens[start];
    if (!token) return undefined;
    let index = start;
    while (tokens[index + 1] && tokens[index + 1].depth === token.depth
        && /^\s*\.\s*$/.test(sql.slice(token.end, tokens[index + 1].start))) {
        token = tokens[++index];
    }
    return token;
}

function mutationTarget(sql, tokens) {
    const first = tokens[0];
    const actionIndex = isSqlKeyword(first, 'WITH')
        ? tokens.findIndex((token, index) => index > 0 && token.depth === 0
            && ['INSERT', 'REPLACE', 'UPDATE', 'DELETE'].includes(token.value.toUpperCase()))
        : 0;
    const action = tokens[actionIndex];
    if (!action) return undefined;
    if (isSqlKeyword(action, 'INSERT') || isSqlKeyword(action, 'REPLACE')) {
        let index = actionIndex + 1;
        if (isSqlKeyword(action, 'INSERT') && isSqlKeyword(tokens[index], 'OR')) index += 2;
        return isSqlKeyword(tokens[index], 'INTO') ? qualifiedSqlTail(sql, tokens, index + 1) : undefined;
    }
    if (isSqlKeyword(action, 'UPDATE')) {
        let index = actionIndex + 1;
        if (isSqlKeyword(tokens[index], 'OR')) index += 2;
        return qualifiedSqlTail(sql, tokens, index);
    }
    return isSqlKeyword(action, 'DELETE') && isSqlKeyword(tokens[actionIndex + 1], 'FROM')
        ? qualifiedSqlTail(sql, tokens, actionIndex + 2)
        : undefined;
}

function cteScopes(tokens) {
    const result = [];
    for (let withIndex = 0; withIndex < tokens.length; withIndex += 1) {
        const withToken = tokens[withIndex];
        if (!isSqlKeyword(withToken, 'WITH')) continue;
        const depth = withToken.depth;
        let index = withIndex + 1;
        if (isSqlKeyword(tokens[index], 'RECURSIVE')) index += 1;
        const names = [];
        let valid = false;
        while (tokens[index]) {
            const name = tokens[index];
            if (name.depth !== depth) break;
            index += 1;
            if (tokens[index]?.depth === depth + 1) {
                const columnDepth = tokens[index].depth;
                while (tokens[index] && tokens[index].depth >= columnDepth) index += 1;
            }
            if (!isSqlKeyword(tokens[index], 'AS')) break;
            names.push(name.value.toLowerCase());
            index += 1;
            if (!tokens[index] || tokens[index].depth !== depth + 1) break;
            const definitionDepth = tokens[index].depth;
            while (tokens[index] && tokens[index].depth >= definitionDepth) index += 1;
            valid = true;
            if (!tokens[index]?.commaBefore || tokens[index].depth !== depth) break;
        }
        if (!valid) continue;
        const end = tokens.findIndex((token, tokenIndex) => tokenIndex > index && token.depth < depth);
        names.forEach((name) => result.push({ name, depth, start: withIndex, end: end < 0 ? tokens.length : end }));
    }
    return result;
}

function isCteReference(tokens, token, scopes) {
    const index = tokens.indexOf(token);
    return index >= 0 && scopes.some((scope) => (
        scope.name === token.value.toLowerCase()
        && index >= scope.start && index < scope.end && token.depth >= scope.depth
    ));
}

function mutationTableReferences(sql, tokens, target) {
    const result = new Map([[target.start, target]]);
    const scopes = cteScopes(tokens);
    const terminators = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'WINDOW', 'RETURNING', 'VALUES', 'SET']);
    const fromDepths = new Set();
    tokens.forEach((token, index) => {
        const value = token.quote === null ? token.value.toUpperCase() : '';
        if (terminators.has(value)) fromDepths.delete(token.depth);
        if (value === 'FROM') fromDepths.add(token.depth);
        if (value === 'FROM' || value === 'JOIN') {
            const reference = qualifiedSqlTail(sql, tokens, index + 1);
            if (reference && reference.depth === token.depth && !isCteReference(tokens, reference, scopes)) {
                result.set(reference.start, reference);
            }
        } else if (token.commaBefore && fromDepths.has(token.depth) && !isCteReference(tokens, token, scopes)) {
            result.set(token.start, token);
        }
    });
    return [...result.values()];
}

function formatSqlIdentifier(value, quote) {
    if (quote === '"') return `"${value.replace(/"/g, '""')}"`;
    if (quote === '`') return `\`${value.replace(/`/g, '``')}\``;
    if (quote === '[') return `[${value.replace(/]/g, ']]')}]`;
    return value;
}

function rebindMutationTables(statements, aliases, ambiguousAliases) {
    const resolved = new Map([...aliases].map(([alias, physicalName]) => [decodeSqlIdentifier(alias).toLowerCase(), physicalName]));
    const ambiguous = new Set([...ambiguousAliases].map((alias) => decodeSqlIdentifier(alias).toLowerCase()));
    return statements.map((statement) => {
        try {
            const tokens = tokenizeMutationSql(statement);
            const target = mutationTarget(statement, tokens);
            if (!target) return statement;
            const references = mutationTableReferences(statement, tokens, target);
            if (references.some((reference) => ambiguous.has(reference.value.toLowerCase()))) {
                throw new Error(`Deep Clean SQL references an ambiguous table alias: ${target.value}`);
            }
            if (!resolved.has(target.value.toLowerCase())) return statement;
            const replacements = references
                .map((token) => ({ token, name: resolved.get(token.value.toLowerCase()) }))
                .filter((item) => !!item.name)
                .sort((left, right) => right.token.start - left.token.start);
            return replacements.reduce((result, { token, name }) => (
                `${result.slice(0, token.start)}${formatSqlIdentifier(name, token.quote)}${result.slice(token.end)}`
            ), statement);
        } catch {
            return statement;
        }
    });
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

function mapSqlColumnIdentifiers(headers) {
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

function buildReplayTableAliases(state, operation) {
    const physicalNames = resolvePhysicalTableNames(state);
    const aliases = new Map();
    const conflicts = new Set();
    const addAlias = (rawAlias, physicalName) => {
        const alias = canonicalizeDisplayName(decodeSqlIdentifier(rawAlias));
        if (!alias || conflicts.has(alias)) return;
        const existing = aliases.get(alias);
        if (existing && existing !== physicalName) {
            aliases.delete(alias);
            conflicts.add(alias);
        } else {
            aliases.set(alias, physicalName);
        }
    };
    physicalNames.forEach((physicalName, sheetKey) => {
        const sheet = state[sheetKey];
        const declaredAliases = Array.isArray(sheet?.sourceData?.tableAliases) ? sheet.sourceData.tableAliases : [];
        [parseDdlTableName(String(sheet?.sourceData?.ddl || '')), physicalName, ...declaredAliases,
            sheetKey, sheet?.uid, sheet?.name].forEach((alias) => addAlias(alias, physicalName));
        const shortKey = sheetKey.slice('sheet_'.length);
        if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(shortKey)) addAlias(shortKey, physicalName);
    });
    if (operation.kind === 'sql_sheet_batch') {
        let target = null;
        if (state[operation.sheetKey]) {
            target = physicalNames.get(operation.sheetKey);
            const historical = canonicalizeDisplayName(decodeSqlIdentifier(operation.tableName));
            const occupied = aliases.get(historical);
            if (historical && occupied && occupied !== target) {
                throw new Error(`Deep Clean sql_sheet_batch historical table name conflicts with another sheet: ${operation.tableName}`);
            }
        } else {
            target = aliases.get(canonicalizeDisplayName(decodeSqlIdentifier(operation.tableName))) || null;
        }
        if (target) addAlias(operation.tableName, target);
    }
    return { aliases, conflicts, physicalNames };
}

function buildReplayColumnAliases(state, sheetKey, physicalNames) {
    const sheet = state[sheetKey];
    const physicalName = physicalNames.get(sheetKey);
    const columns = new Map();
    const conflicts = new Set();
    const add = (source, target) => {
        const sourceKey = String(source).toLowerCase();
        const targetKey = String(target).toLowerCase();
        if (!sourceKey || sourceKey === targetKey || conflicts.has(sourceKey)) return;
        const existing = columns.get(sourceKey);
        if (existing && existing.toLowerCase() !== targetKey) {
            if (columns.get(existing.toLowerCase()) === existing) columns.delete(existing.toLowerCase());
            columns.delete(sourceKey);
            conflicts.add(sourceKey);
        } else if (!existing) {
            columns.set(sourceKey, target);
        }
    };
    const headers = sheet.content[0].map((header) => String(header ?? ''));
    const ddlColumns = parseDdlColumnInfos(String(sheet.sourceData?.ddl || ''));
    if (ddlColumns.length !== headers.length) throw new Error(`Deep Clean sql_sheet_batch DDL/header mismatch: ${sheetKey}`);
    ddlColumns.forEach((column, index) => {
        if (!matchesHeader(column.sqlName, column.comment, headers[index].trim())) {
            throw new Error(`Deep Clean sql_sheet_batch column mapping mismatch: ${column.sqlName}`);
        }
        columns.set(column.sqlName.toLowerCase(), column.sqlName);
        add(headers[index], column.sqlName);
    });
    const targetByIndex = new Map(ddlColumns.map((column, index) => [index, column.sqlName]));
    mapSqlColumnIdentifiers(headers).forEach((mapping) => {
        const target = targetByIndex.get(mapping.index);
        if (target) add(mapping.sqlName, target);
    });
    return {
        aliases: new Map([[physicalName, columns]]),
        conflicts: new Map([[physicalName, conflicts]]),
    };
}

const MUTATION_COLUMN_KEYWORDS = new Set([
    'SELECT', 'FROM', 'JOIN', 'AS', 'ON', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET',
    'UNION', 'EXCEPT', 'INTERSECT', 'WITH', 'RECURSIVE', 'DISTINCT', 'BY', 'AND', 'OR', 'NOT',
    'IN', 'IS', 'NULL', 'LIKE', 'BETWEEN', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'ASC', 'DESC',
    'COLLATE', 'USING',
]);

function isSqlFunctionCall(sql, token) {
    return /^\s*\(/.test(sql.slice(token.end));
}

function collectMutationColumnReplacements(sql, tokens, aliases, ambiguous) {
    const replacements = [];
    const handled = new Set();
    const add = (token) => {
        if (!token) return;
        const key = decodeSqlIdentifier(token.value).toLowerCase();
        if (ambiguous.has(key)) throw new Error(`Deep Clean SQL references an ambiguous column alias: ${token.value}`);
        const target = aliases.get(key);
        if (!target || target.toLowerCase() === key || handled.has(token.start)) return;
        handled.add(token.start);
        replacements.push({ token, value: target });
    };
    const first = tokens[0];
    const actionIndex = isSqlKeyword(first, 'WITH')
        ? tokens.findIndex((token, index) => index > 0 && token.depth === 0
            && ['INSERT', 'REPLACE', 'UPDATE', 'DELETE'].includes(token.value.toUpperCase()))
        : 0;
    const action = tokens[actionIndex];
    if (!action) return replacements;
    const actionValue = action.value.toUpperCase();
    const actionDepth = action.depth;
    if (actionValue === 'UPDATE') {
        let setIndex = -1;
        for (let index = actionIndex + 1; index < tokens.length; index += 1) {
            const token = tokens[index];
            if (token.depth !== actionDepth) continue;
            if (isSqlKeyword(token, 'SET')) {
                setIndex = index;
                break;
            }
            if (['WHERE', 'GROUP', 'ORDER', 'LIMIT'].includes(token.value.toUpperCase())) break;
        }
        if (setIndex >= 0) {
            for (let index = setIndex + 1; index < tokens.length; index += 1) {
                const token = tokens[index];
                if (token.depth !== actionDepth) continue;
                if (['WHERE', 'GROUP', 'ORDER', 'LIMIT', 'RETURNING'].includes(token.value.toUpperCase())) break;
                const next = tokens[index + 1];
                if (next && next.depth === token.depth && /=/.test(sql.slice(token.end, next.start))) add(token);
            }
        }
    } else if (actionValue === 'INSERT' || actionValue === 'REPLACE') {
        const openIndex = tokens.findIndex((token) => token.depth === actionDepth + 1 && token.start > action.start);
        if (openIndex >= 0) {
            let cursor = openIndex + 1;
            while (cursor < tokens.length && tokens[cursor].depth >= actionDepth + 1) {
                if (tokens[cursor].depth === actionDepth + 1) add(tokens[cursor]);
                cursor += 1;
            }
        }
    }
    tokens.forEach((token, index) => {
        if (token.quote !== null || MUTATION_COLUMN_KEYWORDS.has(token.value.toUpperCase()) || isSqlFunctionCall(sql, token)) return;
        const previous = tokens[index - 1];
        if (previous && previous.depth === token.depth && isSqlKeyword(previous, 'AS')) return;
        if (previous && previous.depth === token.depth && /^\s*\.\s*$/.test(sql.slice(previous.end, token.start))) return;
        add(token);
    });
    return replacements;
}

function rebindMutationColumns(statements, columnAliases, targetPhysicalName, ambiguousColumns) {
    const tableKey = decodeSqlIdentifier(targetPhysicalName).toLowerCase();
    const aliases = new Map();
    for (const [alias, physicalName] of columnAliases.get(tableKey) || []) {
        aliases.set(decodeSqlIdentifier(alias).toLowerCase(), physicalName);
    }
    const ambiguous = new Set([...(ambiguousColumns || [])].map((alias) => decodeSqlIdentifier(alias).toLowerCase()));
    return statements.map((statement) => {
        const tokens = tokenizeMutationSql(statement);
        const target = mutationTarget(statement, tokens);
        if (!target || decodeSqlIdentifier(target.value).toLowerCase() !== tableKey) return statement;
        if (tokens.some((token) => isSqlKeyword(token, 'SELECT'))) return statement;
        if (mutationTableReferences(statement, tokens, target).length > 1) {
            throw new Error('Deep Clean sql_sheet_batch column rebinding cannot prove cross-table column ownership');
        }
        const replacements = collectMutationColumnReplacements(statement, tokens, aliases, ambiguous)
            .sort((left, right) => right.token.start - left.token.start);
        return replacements.reduce((result, { token, value }) => (
            `${result.slice(0, token.start)}${formatSqlIdentifier(value, token.quote)}${result.slice(token.end)}`
        ), statement);
    });
}

function prepareSqlStatements(state, operation) {
    const statements = operation.statements.flatMap(splitSqlStatements);
    if (statements.length === 0) return statements;
    const { aliases, conflicts, physicalNames } = buildReplayTableAliases(state, operation);
    const tableRebound = rebindMutationTables(statements, aliases, conflicts);
    if (operation.kind !== 'sql_sheet_batch' || !state[operation.sheetKey]) return tableRebound;
    const targetPhysicalName = physicalNames.get(operation.sheetKey);
    const columnRegistry = buildReplayColumnAliases(state, operation.sheetKey, physicalNames);
    const normalizedAliases = new Map([...columnRegistry.aliases].map(([tableName, columns]) => [tableName.toLowerCase(), columns]));
    return rebindMutationColumns(
        tableRebound,
        normalizedAliases,
        targetPhysicalName,
        columnRegistry.conflicts.get(targetPhysicalName),
    );
}

export function runSqlOperation(runtime, state, operation) {
    const statements = prepareSqlStatements(state, operation);
    if (statements.length === 0) return;
    const params = Array.isArray(operation.params) ? operation.params : [];
    runtime.db.run('BEGIN TRANSACTION;');
    try {
        statements.forEach((statement, index) => runtime.db.run(statement, params[index]));
        runtime.db.run('COMMIT;');
    } catch (error) {
        try {
            runtime.db.run('ROLLBACK;');
        } catch {
            // The original SQL error is authoritative.
        }
        throw error;
    }
}
