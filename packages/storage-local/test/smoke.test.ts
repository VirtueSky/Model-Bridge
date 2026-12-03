import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index.js';

describe('package smoke', () => {
  it('exports its name', () => {
    expect(PACKAGE_NAME).toMatch(/^@modelbridge\//);
  });
});
