import { describe, expect, it } from 'vitest';
import { resolveDataDir } from '../src/data-dir.js';

describe('resolveDataDir', () => {
  it('uses %APPDATA% on Windows', () => {
    expect(
      resolveDataDir({ platform: 'win32', env: { APPDATA: 'C:\\Users\\An\\AppData\\Roaming' }, home: 'C:\\Users\\An' }),
    ).toBe('C:\\Users\\An\\AppData\\Roaming\\ModelBridge');
  });

  it('falls back to the home folder on Windows when APPDATA is missing', () => {
    expect(resolveDataDir({ platform: 'win32', env: {}, home: 'C:\\Users\\An' })).toBe(
      'C:\\Users\\An\\AppData\\Roaming\\ModelBridge',
    );
  });

  it('uses Application Support on macOS', () => {
    expect(resolveDataDir({ platform: 'darwin', env: {}, home: '/Users/an' })).toBe(
      '/Users/an/Library/Application Support/ModelBridge',
    );
  });

  it('uses XDG config on Linux', () => {
    expect(resolveDataDir({ platform: 'linux', env: {}, home: '/home/an' })).toBe('/home/an/.config/ModelBridge');
    expect(resolveDataDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' }, home: '/home/an' })).toBe(
      '/cfg/ModelBridge',
    );
  });

  it('honours MODELBRIDGE_HOME on every platform', () => {
    expect(resolveDataDir({ platform: 'darwin', env: { MODELBRIDGE_HOME: '/tmp/mb' }, home: '/Users/an' })).toBe('/tmp/mb');
    expect(resolveDataDir({ platform: 'win32', env: { MODELBRIDGE_HOME: 'D:\\Dữ liệu\\mb' }, home: 'C:\\x' })).toBe(
      'D:\\Dữ liệu\\mb',
    );
  });
});
