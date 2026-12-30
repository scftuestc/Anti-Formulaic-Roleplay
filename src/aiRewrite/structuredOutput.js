import { openRouterSupports } from './openRouter.js';
import { normalizeCustomCapabilities } from './customCapabilities.js';

// Claude supports JSON Schema, but not a generic JSON Object fallback.
export function supportsClaudeSchema(model) {
    return /^claude-(?:(?:sonnet|opus)-4[.-][5-9]|haiku-4[.-]5|(?:sonnet|opus|haiku|fable|mythos)-5(?:[.-]\d)?)(?:-\d{8})?$/iu.test(model);
}

function supportsStrictOutput(settings, model) {
    const provider = settings.providerId;
    if (provider === 'custom') return normalizeCustomCapabilities(settings)?.json === 'json_schema';
    if (provider === 'openrouter') return openRouterSupports(settings, 'structured_outputs') === true;
    if (provider === 'anthropic') return supportsClaudeSchema(model);
    if (provider === 'openai') {
        const id = model.replace(/-\d{4}-\d\d-\d\d$/u, '');
        if (id === 'gpt-4o' || id === 'gpt-4o-mini') {
            const first = id === 'gpt-4o' ? '2024-08-06' : '2024-07-18';
            return id === model || model.slice(-10) >= first;
        }
        return /^(?:gpt-(?:4\.1|5(?:\.[1-5])?)(?:-mini|-nano)?|gpt-6(?:\.[1-3])?-(?:astra|sol)|o1|o3(?:-mini)?|o4-mini)$/u.test(id);
    }
    if (provider !== 'gemini' && provider !== 'vertexai') return false;
    const id = model.replace(/^google\//u, '');
    return /^gemini-(?:(?:2\.5|3(?:\.[15678])?)-(?:pro|flash(?:-lite)?)|(?:4-)?(?:argon|carbon|helium|hydrogen|neon))(?:-preview)?(?:-\d{2,4}(?:-\d\d){0,2})?$/u.test(id);
}

const schemaFields = ['response_format', 'json_schema', 'responseSchema', 'responseJsonSchema', 'responseMimeType'];

export function canConstrainTargets(api, settings, { additional, excluded }) {
    if (!supportsStrictOutput(settings, api.model.toLowerCase())) return false;
    const native = api.source === 'makersuite' || api.source === 'vertexai';
    if (settings.providerId === 'openrouter' && excluded.includes('structured_outputs')) return false;
    if (settings.providerId === 'anthropic') {
        if (settings.jsonMode === 'prompt' || additional.output_config?.format !== undefined || additional.output_format !== undefined
            || excluded.some(key => key === 'output_config' || key === 'output_format' || /^output_config\.format(?:\.|$)/u.test(key))) return false;
    } else if (native ? api.responseMimeType !== 'application/json' : api.custom_include_body.response_format?.type !== 'json_object') return false;
    if (native && excluded.includes('generationConfig')) return false;
    if (schemaFields.some(key => Object.hasOwn(additional, key) || Object.hasOwn(additional.generationConfig ?? {}, key))) return false;
    return !excluded.some(path => path.split('.').some(key => schemaFields.includes(key)));
}

export function applyTargetSchema(api, settings, options, targetIds) {
    if (!Array.isArray(targetIds) || !targetIds.length || targetIds.length > 5000
        || !canConstrainTargets(api, settings, options)) return;
    if (targetIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(targetIds).size !== targetIds.length) return;
    const schema = {
        type: 'object',
        properties: Object.fromEntries(targetIds.map(id => [id, { type: 'string' }])),
        required: [...targetIds],
        additionalProperties: false,
    };
    const extra = api.custom_include_body;
    if (api.source === 'claude') {
        extra.output_config = { ...extra.output_config, format: { type: 'json_schema', schema } };
    } else if (api.source === 'makersuite' || api.source === 'vertexai') {
        extra.generationConfig = { ...extra.generationConfig, responseJsonSchema: schema };
    } else {
        // Undo only the Claude template's protective exclusion of JSON Object.
        // A user exclusion already prevented schema generation above.
        if (settings.providerId === 'anthropic') {
            api.custom_exclude_body = api.custom_exclude_body.filter(key => key !== 'response_format');
        }
        extra.response_format = { type: 'json_schema', json_schema: { name: 'rewrite_targets', strict: true, schema } };
    }
}
