// Owns synthetic AI connections, planned recovery runs and queued Luker replies for Deep Clean.
import { planDeepCleanAiRequests } from '../../src/deepClean/aiPlanning.js';
import { planningRun } from './deep-clean-planning.mjs';
import { installFakeHost } from './host.mjs';
import { installGlobals, restoreAfter } from './globals.mjs';

export function aiConnection(overrides = {}) {
    return { baseUrl: 'https://fixture.invalid', apiKey: 'fixture', model: 'fixture', ...overrides };
}

export function recoveryRun(sources, maxRetries = 2) {
    const run = planningRun(sources);
    run.input.aiConnection = aiConnection({ maxRetries });
    run.aiRequestPlan = planDeepCleanAiRequests(run);
    return run;
}

export function installProxyReplies(t, answers) {
    installFakeHost({ t });
    restoreAfter(t, installGlobals({ Luker: { getContext() {} } }));
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        bodies.push(JSON.parse(options.body));
        const reply = answers.shift();
        if (typeof reply === 'number') return new Response(null, { status: reply });
        return Response.json({ choices: [reply] });
    });
    return bodies;
}

export const proxyReply = (content, finish_reason = 'stop') => ({ finish_reason, message: { content } });
