// Owns read-only update-status derivation and its Tools/Feedback projections.
import { getAppContext } from '../host/appContext.js';
import { logger } from '../log.js';
import { compareVersions } from './version.js';

const remoteManifestRepository = 'The-Veridis-Lion/Veridis-Rewrite';
let updateState = null;
let checkInFlight = false;

function makeElement(tagName, className, text = '') {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function releaseNoteItems(note) {
    return String(note || '').split(/[；;]/).map((item) => item.trim()).filter(Boolean);
}

function appendStatusRow(container, version, status, statusClass = '') {
    const row = makeElement('div', 'blai-tools-version-status-row');
    const current = makeElement('div', 'blai-tools-version-current');
    current.append(makeElement('span', 'blai-tools-version-label', '当前版本'));
    current.append(makeElement('strong', 'blai-tools-version-value', `v${version}`));
    row.append(current);
    row.append(makeElement('p', `blai-tools-version-status ${statusClass}`.trim(), status));
    container.append(row);
}

function appendReleaseNotes(container, note) {
    const items = releaseNoteItems(note);
    if (!items.length) return;
    const list = makeElement('ul', 'blai-tools-version-note-list');
    items.forEach(item => list.append(makeElement('li', '', item)));
    container.append(list);
}

function appendCheckButton() {
    const content = document.getElementById('blai-tools-version-content');
    if (!content || content.querySelector('[data-update-action="check"]')) return;
    const button = makeElement('button', 'blai-tools-version-update-action', '检查版本');
    button.type = 'button';
    button.dataset.updateAction = 'check';
    content.append(button);
}

function projectToolsVersion(message = '需要时点击检查版本。') {
    const content = document.getElementById('blai-tools-version-content');
    if (!content) return;
    content.replaceChildren();
    if (!updateState) {
        content.append(makeElement('p', 'blai-tools-version-status', message));
        appendCheckButton();
        return;
    }
    const details = makeElement('div', 'blai-tools-version-details');
    const body = makeElement('div', 'blai-tools-version-body');
    if (updateState.kind === 'latest') {
        appendStatusRow(details, updateState.localVersion, '已是最新版本', 'is-latest');
        appendReleaseNotes(body, updateState.updateNote);
    } else if (updateState.kind === 'formal') {
        appendStatusRow(details, updateState.localVersion, `检测到新版本 v${updateState.remoteVersion}`, 'is-update');
        appendReleaseNotes(body, updateState.updateNote);
    } else {
        appendStatusRow(details, updateState.localVersion, '检测到小型修复更新', 'is-update');
        appendReleaseNotes(body, updateState.updateNote);
    }
    details.append(body);
    content.append(details);
    appendCheckButton();
}

export function projectFeedbackUpdateWarning() {
    const form = document.getElementById('blai-feedback-form');
    if (!form) return;
    form.querySelector('.blai-feedback-update-warning')?.remove();
    if (!updateState || updateState.kind === 'latest') return;
    const warning = makeElement('p', 'blai-feedback-update-warning', '当前版本不是最新版本哦。建议先更新到最新版，如果问题仍然存在，再来反馈哦～');
    warning.setAttribute('role', 'note');
    form.prepend(warning);
}

function projectUpdateSurfaces() {
    projectToolsVersion();
    projectFeedbackUpdateWarning();
}

async function readRemoteJson(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
        const response = await fetch(url, { ...options, cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error(`Version request returned HTTP ${response.status}.`);
        return await response.json();
    } finally {
        clearTimeout(timeout);
    }
}

async function readRemoteManifest() {
    return readRemoteJson(`https://raw.githubusercontent.com/${remoteManifestRepository}/main/manifest.json`);
}

async function readRemoteMainCommitSha() {
    const reference = await readRemoteJson(`https://api.github.com/repos/${remoteManifestRepository}/git/ref/heads/main`, {
        headers: { Accept: 'application/vnd.github+json' },
    });
    return reference.object?.sha;
}

export async function initializeUpdateStatus({ versionInfo, isGlobal } = {}) {
    updateState = null;
    projectUpdateSurfaces();
    const appContext = getAppContext();
    let localManifest;
    try { localManifest = await appContext.readExtensionManifest(appContext.veridisExternalId); }
    catch (error) {
        logger.error('[Veridis Update] Failed to read local manifest.', error);
        projectToolsVersion('暂时无法确认版本状态。');
        return;
    }
    let remoteManifest;
    try { remoteManifest = await readRemoteManifest(); }
    catch (error) {
        logger.error('[Veridis Update] Failed to retrieve remote manifest.', error);
        projectToolsVersion('暂时无法确认版本状态。');
        return;
    }
    const localVersion = String(localManifest?.version || '').trim();
    const remoteVersion = String(remoteManifest?.version || '').trim();
    if (!localVersion || !remoteVersion) {
        projectToolsVersion('暂时无法确认版本状态。');
        return;
    }
    const comparison = compareVersions(remoteVersion, localVersion);
    if (comparison === null) {
        projectToolsVersion('暂时无法比较版本状态。');
        return;
    }
    if (comparison > 0) {
        updateState = { kind: 'formal', localVersion, remoteVersion, updateNote: String(remoteManifest?.update_note || '').trim(), isGlobal: isGlobal === true };
    } else if (comparison < 0) {
        updateState = { kind: 'latest', localVersion, remoteVersion, updateNote: String(localManifest?.update_note || '').trim(), isGlobal: isGlobal === true };
    } else {
        const localSha = String(versionInfo?.currentCommitHash || '').trim();
        let remoteSha;
        try { remoteSha = await readRemoteMainCommitSha(); }
        catch (error) {
            logger.error('[Veridis Update] Failed to retrieve remote main reference.', error);
            projectToolsVersion('暂时无法确认版本状态。');
            return;
        }
        if (!/^[0-9a-f]{40}$/u.test(localSha) || !/^[0-9a-f]{40}$/u.test(String(remoteSha || ''))) {
            projectToolsVersion('暂时无法确认版本状态。');
            return;
        }
        updateState = {
            kind: localSha === remoteSha ? 'latest' : 'minor',
            localVersion,
            remoteVersion,
            updateNote: String(((localSha === remoteSha) ? localManifest : remoteManifest)?.update_note || '').trim(),
            isGlobal: isGlobal === true,
        };
    }
    projectUpdateSurfaces();
}

export function bindUpdateStatusEvents(checkForUpdates) {
    $(document).off('click', '#blai-tools-version-section [data-update-action="check"]')
        .on('click', '#blai-tools-version-section [data-update-action="check"]', async function() {
            if (checkInFlight || typeof checkForUpdates !== 'function') return;
            checkInFlight = true;
            this.disabled = true;
            this.textContent = '正在检查…';
            try { await checkForUpdates(); }
            catch (error) {
                logger.warn('[Veridis Update] Version check failed.', error);
                projectToolsVersion('暂时无法确认版本状态。');
            } finally {
                checkInFlight = false;
                appendCheckButton();
                const currentButton = document.querySelector('#blai-tools-version-section [data-update-action="check"]');
                if (currentButton) {
                    currentButton.disabled = false;
                    currentButton.textContent = '检查版本';
                }
            }
        });
}
