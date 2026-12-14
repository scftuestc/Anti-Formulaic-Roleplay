// Owns Shujuku SQL structure and DDL parsing, without executing statements or reading chat.

function skipSqlTrivia(value, start) {
    let index = start;
    while (index < value.length) {
        if (/\s/.test(value[index])) {
            index += 1;
            continue;
        }
        if (value[index] === '-' && value[index + 1] === '-') {
            index += 2;
            while (index < value.length && value[index] !== '\n' && value[index] !== '\r') index += 1;
            continue;
        }
        if (value[index] === '/' && value[index + 1] === '*') {
            const end = value.indexOf('*/', index + 2);
            return end < 0 ? value.length : skipSqlTrivia(value, end + 2);
        }
        break;
    }
    return index;
}

function consumeSqlKeyword(value, start, keyword) {
    const end = start + keyword.length;
    return value.slice(start, end).toUpperCase() === keyword
        && !/[A-Z0-9_$]/i.test(value[start - 1] || '')
        && !/[A-Z0-9_$]/i.test(value[end] || '')
        ? end
        : -1;
}

function skipSqlIdentifier(value, start) {
    const quote = value[start];
    if (quote === '"' || quote === '`' || quote === '[') {
        const close = quote === '[' ? ']' : quote;
        let index = start + 1;
        while (index < value.length) {
            if (value[index] === close) {
                if (value[index + 1] === close) {
                    index += 2;
                    continue;
                }
                return index + 1;
            }
            index += 1;
        }
        return value.length;
    }
    let index = start;
    while (index < value.length && !/\s|\(/.test(value[index])) index += 1;
    return index;
}

function findCreateTableBounds(value) {
    let index = skipSqlTrivia(value, 0);
    index = consumeSqlKeyword(value, index, 'CREATE');
    if (index < 0) return null;
    index = consumeSqlKeyword(value, skipSqlTrivia(value, index), 'TABLE');
    if (index < 0) return null;
    index = skipSqlTrivia(value, index);
    const afterIf = consumeSqlKeyword(value, index, 'IF');
    if (afterIf >= 0) {
        const afterNot = consumeSqlKeyword(value, skipSqlTrivia(value, afterIf), 'NOT');
        const afterExists = afterNot < 0 ? -1 : consumeSqlKeyword(value, skipSqlTrivia(value, afterNot), 'EXISTS');
        if (afterExists < 0) return null;
        index = skipSqlTrivia(value, afterExists);
    }
    const tableNameStart = index;
    const tableNameEnd = skipSqlIdentifier(value, index);
    if (tableNameEnd <= tableNameStart) return null;
    index = skipSqlTrivia(value, tableNameEnd);
    if (value[index] !== '(') return null;
    const openingIndex = index;
    let depth = 0;
    let quote = null;
    for (; index < value.length; index += 1) {
        const char = value[index];
        if (quote) {
            const close = quote === '[' ? ']' : quote;
            if (char === close) {
                if (value[index + 1] === close) index += 1;
                else quote = null;
            }
            continue;
        }
        if ((char === '-' && value[index + 1] === '-') || (char === '/' && value[index + 1] === '*')) {
            index = skipSqlTrivia(value, index) - 1;
            continue;
        }
        if (char === "'" || char === '"' || char === '`' || char === '[') {
            quote = char;
            continue;
        }
        if (char === '(') depth += 1;
        if (char === ')' && --depth === 0) {
            return { tableNameStart, tableNameEnd, openingIndex, closingIndex: index };
        }
    }
    return null;
}

export function normalizeSqlStructure(sql) {
    const replacements = {
        '＝': '=', '＞': '>', '＜': '<', '＋': '+', '－': '-', '＊': '*', '／': '/',
        '（': '(', '）': ')', '，': ',', '；': ';', '\u3000': ' ',
    };
    let result = '';
    let inString = false;
    let inComment = false;
    for (let index = 0; index < String(sql).length; index += 1) {
        const char = String(sql)[index];
        if (inComment) {
            result += char;
            if (char === '\n') inComment = false;
            continue;
        }
        if (inString) {
            result += char;
            if (char === "'") {
                if (String(sql)[index + 1] === "'") result += String(sql)[++index];
                else inString = false;
            }
            continue;
        }
        if (char === "'") inString = true;
        if (char === '-' && String(sql)[index + 1] === '-') inComment = true;
        result += replacements[char] ?? char;
    }
    return result;
}

export function rebindCreateTableName(ddl, tableName) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) throw new Error(`Invalid Shujuku table name: ${tableName}`);
    const normalized = normalizeSqlStructure(String(ddl || ''));
    const bounds = findCreateTableBounds(normalized);
    if (!bounds) throw new Error('Deep Clean Shujuku DDL is not a supported CREATE TABLE statement');
    return `${normalized.slice(0, bounds.tableNameStart)}${tableName}${normalized.slice(bounds.tableNameEnd)}`;
}

export function parseDdlColumnComments(ddl) {
    const bounds = findCreateTableBounds(ddl);
    const comments = new Map();
    if (!bounds) return comments;
    ddl.slice(bounds.openingIndex + 1, bounds.closingIndex).split('\n').forEach((line) => {
        const match = line.trim().match(/^([^\s,()]+)\s+.*?--\s*(.+?)\s*,?\s*$/);
        if (match) comments.set(match[1], match[2]);
    });
    return comments;
}

function createTableBody(ddl) {
    const value = String(ddl || '');
    const bounds = findCreateTableBounds(value);
    return bounds ? value.slice(bounds.openingIndex + 1, bounds.closingIndex) : null;
}

export function parseDdlTableName(ddl) {
    const value = String(ddl || '');
    const bounds = findCreateTableBounds(value);
    return bounds ? value.slice(bounds.tableNameStart, bounds.tableNameEnd) : null;
}

function splitColumnDefinitions(body) {
    const definitions = [];
    let current = '';
    let depth = 0;
    let inLineComment = false;
    let inBlockComment = false;
    let quote = null;
    for (let index = 0; index < body.length; index += 1) {
        const char = body[index];
        if (quote) {
            current += char;
            const close = quote === '[' ? ']' : quote;
            if (char === close) {
                if (quote !== '[' && body[index + 1] === close) current += body[++index];
                else quote = null;
            }
            continue;
        }
        if (inBlockComment) {
            current += char;
            if (char === '*' && body[index + 1] === '/') {
                current += body[++index];
                inBlockComment = false;
            }
            continue;
        }
        if (char === '/' && body[index + 1] === '*') {
            inBlockComment = true;
            current += char;
            continue;
        }
        if (!inLineComment && char === '-' && body[index + 1] === '-') {
            inLineComment = true;
            current += char;
            continue;
        }
        if (inLineComment && char === '\n') {
            inLineComment = false;
            current += char;
            continue;
        }
        if (inLineComment) {
            current += char;
            continue;
        }
        if (char === "'" || char === '"' || char === '`' || char === '[') {
            quote = char;
            current += char;
        } else if (char === '(') {
            depth += 1;
            current += char;
        } else if (char === ')') {
            depth -= 1;
            current += char;
        } else if (char === ',' && depth === 0) {
            definitions.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    if (current.trim()) definitions.push(current);
    return definitions;
}

export function stripSqlLineComments(value) {
    let result = '';
    let quote = null;
    let inBlockComment = false;
    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (inBlockComment) {
            if (char === '*' && value[index + 1] === '/') {
                inBlockComment = false;
                index += 1;
            } else if (char === '\n') {
                result += '\n';
            }
            continue;
        }
        if (quote) {
            result += char;
            const close = quote === '[' ? ']' : quote;
            if (char === close) {
                if (quote !== '[' && value[index + 1] === close) result += value[++index];
                else quote = null;
            }
            continue;
        }
        if (char === "'" || char === '"' || char === '`' || char === '[') {
            quote = char;
            result += char;
            continue;
        }
        if (char === '/' && value[index + 1] === '*') {
            inBlockComment = true;
            index += 1;
            continue;
        }
        if (char === '-' && value[index + 1] === '-') {
            while (index < value.length && value[index] !== '\n') index += 1;
            if (index < value.length) result += '\n';
            continue;
        }
        result += char;
    }
    return result;
}

function extractTopLevelSqlTokens(definition) {
    const result = [];
    let current = '';
    let depth = 0;
    let quote = null;
    let inBlockComment = false;
    const flush = () => {
        if (current) result.push(current.toUpperCase());
        current = '';
    };
    for (let index = 0; index < definition.length; index += 1) {
        const char = definition[index];
        if (inBlockComment) {
            if (char === '*' && definition[index + 1] === '/') {
                inBlockComment = false;
                index += 1;
            }
            continue;
        }
        if (quote) {
            const close = quote === '[' ? ']' : quote;
            if (char === close) {
                if (quote !== '[' && definition[index + 1] === close) index += 1;
                else quote = null;
            }
            continue;
        }
        if (char === "'" || char === '"' || char === '`' || char === '[') {
            flush();
            quote = char;
        } else if (char === '/' && definition[index + 1] === '*') {
            flush();
            inBlockComment = true;
            index += 1;
        } else if (char === '(') {
            flush();
            depth += 1;
        } else if (char === ')') {
            flush();
            depth = Math.max(0, depth - 1);
        } else if (depth === 0 && /[A-Za-z0-9_]/.test(char)) {
            current += char;
        } else {
            flush();
        }
    }
    flush();
    return result;
}

function consumeDefaultLiteralToken(value, start) {
    if (value[start] === "'") {
        let index = start + 1;
        while (index < value.length) {
            if (value[index] === "'") {
                if (value[index + 1] === "'") {
                    index += 2;
                    continue;
                }
                return value.slice(start, index + 1);
            }
            index += 1;
        }
        return null;
    }
    const blob = value.slice(start).match(/^X'(?:[0-9A-F]{2})*'/i);
    if (blob) return blob[0];
    return value.slice(start).match(/^(?:NULL|TRUE|FALSE|[+-]?(?:\d+\.\d*|\d*\.\d+|\d+)(?:[eE][+-]?\d+)?)/i)?.[0] || null;
}

function extractDdlDefaultExpression(definition) {
    const value = stripSqlLineComments(definition);
    let quote = null;
    let depth = 0;
    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (quote) {
            const close = quote === '[' ? ']' : quote;
            if (char === close) {
                if (quote !== '[' && value[index + 1] === close) index += 1;
                else quote = null;
            }
            continue;
        }
        if (char === "'" || char === '"' || char === '`' || char === '[') {
            quote = char;
            continue;
        }
        if (char === '(') {
            depth += 1;
            continue;
        }
        if (char === ')') {
            depth = Math.max(0, depth - 1);
            continue;
        }
        if (depth !== 0 || value.slice(index, index + 7).toUpperCase() !== 'DEFAULT') continue;
        if (/[A-Z0-9_$]/i.test(value[index - 1] || '') || /[A-Z0-9_$]/i.test(value[index + 7] || '')) continue;
        const start = skipSqlTrivia(value, index + 7);
        return consumeDefaultLiteralToken(value, start) || value.slice(start).trim() || null;
    }
    return null;
}

export function parseDdlColumnInfos(ddl) {
    const body = createTableBody(ddl);
    if (body === null) return [];
    const comments = parseDdlColumnComments(ddl);
    return splitColumnDefinitions(body).flatMap((rawDefinition) => {
        const definition = stripSqlLineComments(rawDefinition).trim();
        if (!definition || /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i.test(definition)) return [];
        const match = definition.match(/^([^\s,()]+)/);
        if (!match) return [];
        const sqlName = match[1];
        const tokens = extractTopLevelSqlTokens(definition);
        const defaultExpression = extractDdlDefaultExpression(definition);
        return [{
            sqlName,
            declaredType: tokens[1] || null,
            comment: comments.get(sqlName)?.trim() || null,
            normalizedDefinition: definition.replace(/\s+/g, ' ').trim(),
            isPrimaryKey: tokens.some((token, index) => token === 'PRIMARY' && tokens[index + 1] === 'KEY'),
            isNotNull: tokens.some((token, index) => token === 'NOT' && tokens[index + 1] === 'NULL'),
            hasDefault: defaultExpression !== null,
            defaultExpression,
        }];
    }).map((column, index) => ({ ...column, index }));
}

export function parseDdlTableConstraints(ddl) {
    const body = createTableBody(ddl);
    if (body === null) return [];
    return splitColumnDefinitions(body)
        .map((definition) => stripSqlLineComments(definition).replace(/\s+/g, ' ').trim())
        .filter((definition) => /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i.test(definition));
}

export function parseDdlTableSuffix(ddl) {
    const value = String(ddl || '');
    const bounds = findCreateTableBounds(value);
    return bounds
        ? stripSqlLineComments(value.slice(bounds.closingIndex + 1)).replace(/;\s*$/, '').replace(/\s+/g, ' ').trim()
        : '';
}

export function parseSafeDefaultLiteral(expression) {
    const value = String(expression || '').trim();
    if (!value) return null;
    if (/^NULL$/i.test(value)) return { kind: 'null', sql: 'NULL', value: null };
    if (/^TRUE$/i.test(value)) return { kind: 'boolean', sql: 'TRUE', value: true };
    if (/^FALSE$/i.test(value)) return { kind: 'boolean', sql: 'FALSE', value: false };
    if (/^X'(?:[0-9A-F]{2})*'$/i.test(value)) return { kind: 'blob', sql: value.toUpperCase(), value: value.slice(2, -1).toUpperCase() };
    if (/^[+-]?\d+$/.test(value)) {
        const numeric = Number(value);
        return Number.isSafeInteger(numeric) ? { kind: 'integer', sql: value, value: numeric } : null;
    }
    if (/^[+-]?(?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?$|^[+-]?\d+[eE][+-]?\d+$/.test(value)) {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? { kind: 'real', sql: value, value: numeric } : null;
    }
    if (value.startsWith("'") && value.endsWith("'")) {
        const inner = value.slice(1, -1);
        if (!/(^|[^'])'(?!')/.test(inner)) return { kind: 'string', sql: value, value: inner.replace(/''/g, "'") };
    }
    return null;
}

export function matchesHeader(columnName, comment, header) {
    return !!header && (header === columnName || (columnName === 'row_id' && header === '行号') || (!!comment && header === comment));
}
