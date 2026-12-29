// Owns Persona-description persistence through SillyTavern settings and post-save live Persona synchronization.

import { getDeepCleanHostOwnershipSnapshot, getSillyTavernContextSnapshot } from '../../host/context.js';
import { isLukerHost } from '../../integrations/luker.js';
import { DeepCleanWriteError } from '../writeErrors.js';
import { assertDeepCleanWriteAllowed, conditionalReplace, DeepCleanPartialWriteError, escapePointerSegment, isRecord, postJson, postLukerPatch, stableStringify, syncAfterConfirmedWrite } from './io.js';

export async function applyPersonaUnit(fetchImpl, context, changes, shouldStop) {
    const response = await postJson(
        fetchImpl,
        context,
        '/api/settings/get',
        {},
        'Deep Clean 人设设置读取失败',
    );
    if (typeof response?.settings !== 'string') throw new Error('Deep Clean 人设设置响应缺少 settings JSON');
    let settings;
    try {
        settings = JSON.parse(response.settings);
    } catch {
        throw new Error('Deep Clean 人设设置 JSON 无效');
    }
    const powerUser = settings?.power_user;
    const descriptions = powerUser?.persona_descriptions;
    if (!isRecord(settings) || !isRecord(powerUser) || !isRecord(descriptions)) {
        throw new Error('Deep Clean 人设设置所属者无效');
    }
    const initialSettingsFingerprint = stableStringify(settings);
    const livePowerUser = getSillyTavernContextSnapshot()?.powerUserSettings;
    if (!isRecord(livePowerUser) || !isRecord(livePowerUser.persona_descriptions)) {
        throw new Error('Deep Clean 当前人设不可用');
    }
    const liveUnchanged = (activeKey) => getSillyTavernContextSnapshot()?.powerUserSettings === livePowerUser
        && changes.every(({ locator: { personaKey }, originalText }) => (
            livePowerUser.persona_descriptions?.[personaKey]?.description === originalText
            && (activeKey !== personaKey || livePowerUser.persona_description === undefined
                || livePowerUser.persona_description === originalText)
        ));

    const operations = isLukerHost() ? [{ op: 'test', path: '/user_avatar', value: settings.user_avatar }] : null;
    for (const { locator: { personaKey }, originalText, reviewedText } of changes) {
        const descriptor = descriptions[personaKey];
        if (!isRecord(descriptor) || descriptor.description !== originalText) {
            throw new DeepCleanWriteError(isRecord(descriptor) ? 'conflict' : 'target_missing', `Deep Clean 人设描述在冻结后已变更: ${personaKey}`);
        }
        const active = settings.user_avatar === personaKey;
        const current = powerUser.persona_description;
        if (active && current !== undefined && current !== originalText) {
            throw new DeepCleanWriteError('conflict', 'Deep Clean 当前人设描述已变更');
        }
        if (operations) {
            const path = `/power_user/persona_descriptions/${escapePointerSegment(personaKey)}/description`;
            operations.push(...conditionalReplace(path, originalText, reviewedText));
            if (active) {
                // An omitted test value compares against a missing field in Luker.
                operations.push(...conditionalReplace('/power_user/persona_description', current, reviewedText));
            }
        } else {
            descriptor.description = reviewedText;
            if (active) powerUser.persona_description = reviewedText;
        }
    }

    const latestResponse = await postJson(
        fetchImpl,
        context,
        '/api/settings/get',
        {},
        'Deep Clean 人设设置重新读取失败',
    );
    let latestSettings;
    try {
        latestSettings = JSON.parse(String(latestResponse?.settings || ''));
    } catch {
        throw new Error('Deep Clean 人设设置在冻结期间已变更');
    }
    if (stableStringify(latestSettings) !== initialSettingsFingerprint
        || !liveUnchanged(getDeepCleanHostOwnershipSnapshot().currentPersonaIdentity)) {
        throw new DeepCleanWriteError('conflict', 'Deep Clean 人设设置在冻结期间已变更');
    }

    const label = 'Deep Clean 人设设置保存失败';
    if (operations) {
        await postLukerPatch(fetchImpl, context, 'settings', { operations }, label, shouldStop);
    } else {
        assertDeepCleanWriteAllowed(shouldStop);
        const saved = await postJson(fetchImpl, context, '/api/settings/save', settings, label);
        if (saved?.result !== 'ok') throw new DeepCleanWriteError('unconfirmed', 'Deep Clean 人设设置保存未确认');
    }

    syncAfterConfirmedWrite('人设', () => {
        const currentPersonaIdentity = getDeepCleanHostOwnershipSnapshot().currentPersonaIdentity;
        if (!liveUnchanged(currentPersonaIdentity)) {
            throw new DeepCleanPartialWriteError('人设已写入，但实时内容已变化，未同步本地人设。请保留当前编辑并核对人设。');
        }
        for (const change of changes) {
            const personaKey = change.locator.personaKey;
            livePowerUser.persona_descriptions[personaKey].description = change.reviewedText;
            if (currentPersonaIdentity === personaKey) livePowerUser.persona_description = change.reviewedText;
        }
    });
}
