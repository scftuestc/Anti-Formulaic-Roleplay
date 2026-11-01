import assert from 'node:assert/strict';
import { test } from 'node:test';
import { motionMs, prefersReducedMotion } from '../src/ui/motion.js';

test('motion helpers respect the reduced-motion preference', () => {
    assert.equal(prefersReducedMotion(), false);
    assert.equal(motionMs(200), 200);

    globalThis.matchMedia = () => ({ matches: true });
    try {
        assert.equal(prefersReducedMotion(), true);
        assert.equal(motionMs(200), 0);
    } finally {
        delete globalThis.matchMedia;
    }

    globalThis.matchMedia = () => {
        throw new Error('unsupported');
    };
    try {
        assert.equal(prefersReducedMotion(), false);
    } finally {
        delete globalThis.matchMedia;
    }
});
