import { describe, expect, it } from 'vitest';
import config from '../vite.config';

/** F10: the production web bundle must not ship source maps. */
describe('production build config', () => {
  it('disables source maps', () => {
    expect(config.build?.sourcemap).toBe(false);
  });
});
