import * as core from '@modelbridge/core';
import { describe, expect, it } from 'vitest';
import * as shared from '../src/shared/domain.js';

describe('shared/domain mirrors @modelbridge/core', () => {
  it('has identical constants', () => {
    expect(shared.CAPABILITIES).toEqual(core.CAPABILITIES);
    expect(shared.PROVIDER_IDS).toEqual(core.PROVIDER_IDS);
    expect(shared.TOOL_NAMES).toEqual(core.TOOL_NAMES);
    expect(shared.FREE_TOOLS).toEqual(core.FREE_TOOLS);
    expect(shared.PAID_TOOLS).toEqual(core.PAID_TOOLS);
    expect(shared.PROVIDER_SUPPORTED_CAPABILITIES).toEqual(core.PROVIDER_SUPPORTED_CAPABILITIES);
  });
});
