/** Owns grouping, formatting and rendering of sanitized runtime log events. */
import { renderLogGroups } from './logView.js';
import { setDiagnosticCount } from './records.js';
import { formatLocalLogTime } from '../aiRewrite/logTime.js';

const debugLevels = { info: '信息', warn: '警告', error: '错误' };
const debugDisplayLabels = {
    generationId: '生成 ID',
    messageId: '消息 ID',
    branchKey: '分支',
    requestState: '请求状态',
    source: '来源',
    chatId: '会话 ID',
    validationMode: '校验模式',
    validationReason: '校验原因',
    mode: '模式',
    phase: '阶段',
    reason: '原因',
    status: '状态',
    attempt: '尝试次数',
    nextAttempt: '下次尝试',
    maxAttempts: '最多尝试',
    group: '请求组',
    groupItemCount: '本组目标数',
    promptLength: '提示词长度',
    responseLength: '响应长度',
    rawLength: '原始响应长度',
    elapsedMs: '耗时（毫秒）',
    timeoutMs: '超时限制（毫秒）',
    transport: '请求通道',
    expectedCount: '预期项目',
    returnedCount: '返回项目',
    acceptedCount: '接受项目',
    rejectedCount: '拒绝项目',
    unchangedCount: '其中保持原文',
    task: '任务',
    itemCount: '项目数',
    matchedAiRuleCount: '匹配 AI 规则',
    rawAiMatchCount: 'AI 原始匹配',
    sentenceTargetCount: '句子目标',
    index: '消息 ID',
    changedTargets: '写回目标',
    changedSwipeCount: 'Swipe 修改',
    targetCount: '候选单元格',
    changedCount: '实际修改',
    persistenceTargetCount: '持久化目标',
    newEntryCount: '新增日志项',
    operationKindCounts: '操作类型计数',
    rowUpsertCount: '行写入操作',
    candidateCellCount: '结构候选单元格',
    beforeLength: '修改前长度',
    afterLength: '修改后长度',
    appliedCount: '应用项目',
    skippedCount: '跳过项目',
    result: '结果',
    hasPending: '有等待目标',
    active: '正在处理',
    outcome: '存盘结果',
    integrityChanged: 'Integrity 已变化',
};
const debugStageDisplayLabels = {
    'target-edited': '目标消息已编辑',
    'run-start': '开始改写',
    'program-commit': '程序替换完成',
    'apply-success': '改写写入完成',
    'request-group': '准备请求',
    'fetch-start': '开始请求',
    'fetch-response': '收到响应',
    'parse-failed': '响应校验失败',
    'request-error': '请求失败',
    'retry': '准备重试',
    'run-error': '改写失败',
    'fallback-applied': '已应用程序回退',
    'shujuku-program-commit': 'Shujuku 改写完成',
    'shujuku-program-check': 'Shujuku 改写检查',
    'shujuku-pending-armed': 'Shujuku 等待目标已建立',
    'shujuku-callback-received': 'Shujuku 更新回调',
    'incremental-save': '增量存盘',
    'v1-migration-applied-mutation-failed': 'V1 迁移后修改保存失败',
};
const debugSourceDisplayLabels = {
    'message-cleanse': '普通消息',
    'manual-recleanse': '手动重新改写',
    'ai-finalization': 'AI 终稿内程序替换',
    'ai-fallback': 'AI 回退程序替换',
    'shujuku-auto': '自动回调',
    'shujuku-direct': '直接改写',
};
const compactDebugStageFields = {
    'program-commit': ['source', 'messageId', 'changedTargets', 'changedSwipeCount', 'beforeLength', 'afterLength'],
    'apply-success': ['index', 'appliedCount', 'unchangedCount', 'rejectedCount', 'skippedCount', 'beforeLength', 'afterLength'],
    'shujuku-program-commit': ['source', 'messageId', 'targetCount', 'changedCount'],
    'shujuku-program-check': [
        'source',
        'messageId',
        'persistenceTargetCount',
        'newEntryCount',
        'operationKindCounts',
        'rowUpsertCount',
        'candidateCellCount',
        'targetCount',
        'changedCount',
        'result',
    ],
    'shujuku-pending-armed': ['source', 'messageId'],
    'shujuku-callback-received': ['hasPending', 'active', 'messageId'],
};
const debugResultDisplayLabels = {
    'no-targets': '未取得候选单元格',
    'no-changes': '候选无需修改',
};
const firstDebugDisplayFields = ['generationId', 'messageId', 'requestState', 'source'];
const validationDebugDisplayFields = ['validationMode', 'validationReason'];

function formatStageLabel(stage, details) {
    if (stage === 'apply-success') {
        if (details.mode === 'program') return '程序回退写入完成';
        if (details.rejectedCount || details.unchangedCount) return '写入结果含保留原文的目标';
        if (details.mode === 'ai') return 'AI 改写完成';
    }
    return Object.hasOwn(debugStageDisplayLabels, stage) ? debugStageDisplayLabels[stage] : '';
}

function formatDebugDisplayValue(value, field = '') {
    if (value === '') return '—';
    if (typeof value === 'string') {
        const labels = field === 'source' ? debugSourceDisplayLabels : field === 'result' ? debugResultDisplayLabels : null;
        const displayValue = labels && Object.hasOwn(labels, value) ? labels[value] : value;
        return displayValue.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    }
    if (typeof value === 'object' && value !== null) return JSON.stringify(value);
    return String(value);
}

function formatDebugDisplayFields(details, fields) {
    return fields
        .filter(field => Object.hasOwn(details, field))
        .map(field => `${debugDisplayLabels[field]}=${formatDebugDisplayValue(details[field], field)}`)
        .join(' | ');
}

function formatDebugDisplayEvent(event) {
    const details = event?.details && typeof event.details === 'object' ? event.details : {};
    const stage = String(event?.stage || '');
    const label = formatStageLabel(stage, details);
    const level = event.level ? ` [${debugLevels[event.level]}]` : '';
    const lines = [`[${formatLocalLogTime(event?.time)}]${level} ${label ? `${label} (${stage})` : stage}`];
    const compactFields = compactDebugStageFields[stage];
    if (Array.isArray(compactFields)) {
        const compactLine = formatDebugDisplayFields(details, compactFields);
        if (compactLine) lines.push(`  ${compactLine}`);
        return lines.join('\n');
    }
    const renderedFields = [...firstDebugDisplayFields, 'chatId', ...validationDebugDisplayFields];
    const firstLine = formatDebugDisplayFields(details, firstDebugDisplayFields);
    const chatLine = formatDebugDisplayFields(details, ['chatId']);
    const validationLine = formatDebugDisplayFields(details, validationDebugDisplayFields);
    const remainingLine = Object.keys(details)
        .filter(field => !renderedFields.includes(field))
        .map(field => `${debugDisplayLabels[field] || field}=${formatDebugDisplayValue(details[field], field)}`)
        .join(' | ');
    [firstLine, chatLine, validationLine, remainingLine].filter(Boolean).forEach(line => lines.push(`  ${line}`));
    return lines.join('\n');
}

// Derive groups from existing lifecycle IDs; never change the stored events.
function groupDebugEvents(events) {
    const groups = [];
    const latest = new Map();
    let previous = null;
    let pending = [];
    let manual = null;
    const make = (id, chatId = '') => {
        const group = { id, chatId, events: [], order: 0 };
        groups.push(group);
        return group;
    };
    let other = null;
    let ignored = null;
    const addOther = (items) => {
        if (!items.length) return;
        other ||= make('');
        other.events.push(...items);
    };
    for (const [index, event] of (Array.isArray(events) ? events : []).entries()) {
        const d = event.details || {};
        const id = d.generationId;
        // Incremental saves can flush another task. Never attach them to a nearby generation.
        if (event.stage === 'incremental-save' || event.stage === 'v1-migration-applied-mutation-failed') {
            const save = make('');
            save.save = true;
            save.label = '聊天保存';
            save.events.push(event);
            continue;
        }
        if (event.stage === 'generation-start-ignored') {
            if (event.details?.dryRun === true || event.details?.reason === 'dry-run') {
                ignored ||= make('');
                ignored.label = '试运行已忽略';
                ignored.events.push(event);
            } else addOther([event]);
            continue;
        }
        if (!id) {
            const last = manual?.events.at(-1)?.stage;
            if (event.stage === 'task-built' || event.stage === 'task-ready'
                || (event.stage === 'manual-request' && last !== 'task-ready')
                || (event.stage === 'run-start' && !['task-built', 'task-ready', 'manual-request'].includes(last))) {
                addOther(pending); pending = [];
                manual = make('手动改写', d.chatId || '');
                previous = manual;
            }
            if (manual) {
                manual.events.push(event);
                const next = events[index + 1];
                const fallback = next?.stage === 'apply-start' && !next.details?.generationId;
                if (['run-success', 'task-cancelled', 'run-no-change', 'fallback-applied',
                    'run-unchanged-targets', 'run-stale', 'run-stale-before-apply', 'run-skip'].includes(event.stage)
                    || (!fallback && ['run-cancelled', 'run-error', 'run-apply-failed'].includes(event.stage))
                    || (event.stage === 'apply-success' && d.rejectedCount > 0)) manual = null;
            } else pending.push(event);
            continue;
        }
        manual = null;
        let group = latest.get(id);
        // IDs restart after page reload; a creation boundary must start a new group.
        if (!group || event.stage === 'generation-created' || d.chatId && group.chatId && d.chatId !== group.chatId) {
            group = make(id, d.chatId || '');
            latest.set(id, group);
        }
        if (d.chatId) group.chatId = d.chatId;
        for (const item of pending) {
            const start = item.stage === 'generation-start-observed' && event.stage === 'generation-created';
            const sameChat = !item.details?.chatId || item.details.chatId === group.chatId;
            if (sameChat && (previous === group || start)) group.events.push(item);
            else addOther([item]);
        }
        pending = [];
        group.events.push(event);
        previous = group;
    }
    addOther(pending);
    const positions = new Map((events || []).map((event, index) => [event, index]));
    return groups.filter(group => group.events.length).map(group => {
        group.events.sort((a, b) => positions.get(a) - positions.get(b));
        const first = group.events[0];
        const last = group.events.at(-1);
        return {
            title: `${group.id ? `改写记录 · ${group.id}` : (group.label || '历史记录缺少归属信息')} · ${formatLocalLogTime(first.time)}`,
            id: group.id, label: group.label, save: group.save,
            events: group.events,
            order: positions.get(last),
        };
    }).sort((a, b) => b.order - a.order);
}

export function groupDebugDisplayEvents(events) {
    return groupDebugEvents(events).map(({ title, events, order }) => ({
        title, text: events.map(formatDebugDisplayEvent).join('\n\n'), order,
    }));
}

export function formatDebugDisplayEvents(events) {
    return groupDebugDisplayEvents(events)
        .map(group => `━━━━━━━━━━━━━━━━━━━━━━━━\n【${group.title}】\n\n${group.text}`)
        .join('\n\n');
}

export function renderRuntimeEvents(output, events) {
    const groups = groupDebugEvents(events);
    const visible = renderLogGroups(output, groups, events, formatStageLabel, formatDebugDisplayEvent);
    const total = document.getElementById('blai-diagnostics-log-count');
    setDiagnosticCount(document, 'blai-diagnostics-log-count', events.length,
        ['blai-diagnostics-copy-log', 'blai-diagnostics-export-log', 'blai-diagnostics-clear-log']);
    if (total && visible !== events.length) total.textContent = visible + ' / ' + events.length;
    const date = document.getElementById('blai-diagnostics-log-date');
    if (date) {
        const stamp = formatLocalLogTime(events.at(-1)?.time);
        const first = formatLocalLogTime(events[0]?.time).slice(0, 10);
        const last = stamp.slice(0, 10);
        const days = first && first !== last ? first + ' 至 ' + last : last;
        date.textContent = stamp ? days + ' · ' + stamp.slice(24) : '';
    }
}

export function refreshMountedDebugDisplay(events) {
    try {
        const element = document?.getElementById?.('blai-ai-debug-log');
        const workspace = element?.closest?.('#blai-diagnostics-workspace');
        if (workspace?.getAttribute?.('aria-hidden') === 'false') {
            renderRuntimeEvents(element, events);
        }
    } catch {
        // Ignore absent or unavailable DOM; runtime/storage logging still works.
    }
}
