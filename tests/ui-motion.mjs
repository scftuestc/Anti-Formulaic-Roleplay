import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installGlobals } from './helpers/globals.mjs';
import { motionMs, prefersReducedMotion } from '../src/ui/motion.js';

test('motion helpers respect the reduced-motion preference', t => {
    t.after(installGlobals({ matchMedia: undefined }));
    assert.equal(prefersReducedMotion(), false);
    assert.equal(motionMs(200), 200);

    globalThis.matchMedia = () => ({ matches: true });
    assert.equal(prefersReducedMotion(), true);
    assert.equal(motionMs(200), 0);

    globalThis.matchMedia = () => { throw new Error('unsupported'); };
    assert.equal(prefersReducedMotion(), false);
});
