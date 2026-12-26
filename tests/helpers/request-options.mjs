import { buildAiRewriteGenerateRawConfig } from '../../src/aiRewrite/generation.js';

export const connection = { enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model' };

export function requestFor(settings, prompt = 'P') {
    return patch => buildAiRewriteGenerateRawConfig(prompt, { ...settings, ...patch }).custom_api;
}
