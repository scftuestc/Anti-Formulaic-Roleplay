// Shared workspace chrome and labels for all Deep Clean views.
import { closeModal, openModal } from '../ui/modal.js';
import { safeHtml } from '../ui/html.js';

export function deepCleanSafeHtml(value) {
    return safeHtml(String(value ?? ''));
}

// Localize only the error prefix. Resource names and review text may contain the same words.
export function formatDeepCleanError(message) {
    return String(message ?? '').replace(/^Deep Clean /u, '深度清理 · ');
}

export function setDeepCleanWorkspaceHeader(eyebrow, title, description, actionHtml = '', showTourHelp = false) {
    $('#blai-deep-clean-workspace .blai-deep-clean-eyebrow').text(eyebrow).prop('hidden', !eyebrow);
    $('#blai-deep-clean-title').text(title).prop('hidden', !title);
    $('#blai-deep-clean-description').text(description).prop('hidden', !description);
    const tourHelp = showTourHelp
        ? '<button id="blai-deep-clean-tour-help" type="button" class="blai-deep-clean-header-stop" title="深度清理导览" aria-label="深度清理导览"><i class="fas fa-question" aria-hidden="true"></i></button>'
        : '';
    $('#blai-deep-clean-header-actions').html(`${tourHelp}${actionHtml}`);
}

export function openDeepCleanInitialSelection(options = {}) {
    openModal('#blai-deep-clean-workspace', {
        display: 'grid',
        closeOnBackdrop: false,
        focusSelector: '#blai-deep-clean-close, #blai-deep-clean-stop, [data-deep-clean-resource-tab], #blai-deep-clean-workspace',
        onRequestClose: options.onRequestClose,
    });
    if (options.preserveContent === true) return;
    setDeepCleanWorkspaceHeader('', '深度清理', '初始选择');
    $('#blai-deep-clean-content').removeAttr('data-deep-clean-progress-key').html(`
        <section class="blai-deep-clean-state blai-deep-clean-loading-state" aria-label="正在读取可选资源" role="status" aria-live="polite">
            <i class="fas fa-spinner fa-spin" aria-hidden="true"></i>
            <h3>正在读取可选资源</h3>
            <p>正在枚举角色、聊天、世界书与人设，请稍候。</p>
        </section>
    `);
}

export function closeDeepCleanWorkspace() {
    closeModal('#blai-deep-clean-workspace');
}

export function deepCleanReviewIdentity(item = {}) {
    const locator = item.locator || {};
    const character = locator.characterKey ? `角色 · ${locator.characterKey}` : '角色';
    if (item.kind === 'character-description') return `${character} · 描述`;
    if (item.kind === 'character-personality') return `${character} · 性格`;
    if (item.kind === 'character-first-message') return `${character} · 首条消息`;
    if (item.kind === 'character-alternate-greeting') return `${character} · 备选开场白 ${Number(locator.alternateGreetingIndex) + 1}`;
    if (item.kind === 'embedded-world-book-entry') {
        const ownerName = String(item.ownerDisplayName || locator.characterKey || '').trim();
        const entryName = String(item.displayName || '').trim() || '世界书条目';
        return `角色 · ${ownerName} · 内嵌世界书 · ${entryName}`;
    }
    if (item.kind === 'user-message') return `聊天 · ${locator.chatId || '分支'} · 消息 ${Number(locator.messageIndex) + 1} · 用户`;
    if (item.kind === 'assistant-swipe') return `聊天 · ${locator.chatId || '分支'} · 消息 ${Number(locator.messageIndex) + 1}${Number.isInteger(locator.swipeIndex) ? ` · Swipe ${locator.swipeIndex + 1}` : ''}`;
    if (item.kind === 'persona-description') return `User 设定 · ${locator.personaKey || '描述'}`;
    if (item.kind === 'external-world-book-entry') {
        const entryName = String(item.displayName || '').trim() || '世界书条目';
        return `世界书 · ${locator.worldBookKey || '世界书'} · ${entryName}`;
    }
    if (item.kind === 'shujuku-cell') {
        const protocolLabel = item.storageProtocol === 'v1' ? 'Shujuku V1' : 'Shujuku V2';
        return `${protocolLabel} · ${locator.sheetKey || '表'} · 行 ${locator.rowId ?? ''} · ${locator.columnKey || '单元格'}`;
    }
    return '内容项';
}
