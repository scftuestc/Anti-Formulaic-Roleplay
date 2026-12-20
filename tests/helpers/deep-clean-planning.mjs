import { buildBuiltinPresetEntry, builtinPresetName } from '../../src/presets/builtin.js';

export function planningRun(sources, promptTemplate) {
    return {
        input: {
            processingMode: 'program-ai', messageAiScope: 'whole-message',
            preset: { aiRewrite: { promptTemplate } },
            aiConnection: {},
        },
        contentItems: sources.map(originalText => ({ kind: 'user-message', aiEligible: true, originalText })),
        programProposedResults: sources.map((programCandidate, itemIndex) => ({
            itemIndex, programCandidate,
            rewriteItems: [{
                id: 'item-' + itemIndex + '-hit-1', text: programCandidate[0], start: 0, end: 1, matches: [],
            }],
        })),
    };
}

export function builtinPlanningRun(targetCounts) {
    const run = planningRun(targetCounts.map(count => 'A'.repeat(count)));
    run.input.presetName = builtinPresetName;
    run.input.preset = buildBuiltinPresetEntry();
    for (const { itemIndex, programCandidate, rewriteItems } of run.programProposedResults) {
        for (let start = 1; start < programCandidate.length; start++) {
            rewriteItems.push({ id: 'item-' + itemIndex + '-hit-' + (start + 1), text: 'A', start, end: start + 1, matches: [] });
        }
    }
    return run;
}
