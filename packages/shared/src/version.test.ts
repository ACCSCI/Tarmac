import { describe, expect, test } from 'bun:test';
import {
  TARMAC_VERSION,
  buildReleaseArchiveUrl,
  compareSemver,
  isAgentOutdated,
  parseSemver,
  resolveReleaseAsset,
  supportsSelfUpdate,
} from './version.ts';

describe('shared version utilities', () => {
  test('parses and compares semantic versions', () => {
    expect(parseSemver('0.2.2')).toEqual([0, 2, 2]);
    expect(parseSemver('v1.10.3-rc.1')).toEqual([1, 10, 3]);
    expect(parseSemver('invalid')).toBeNull();

    expect(compareSemver('0.2.1', '0.2.2')).toBe(-1);
    expect(compareSemver('v0.2.2', '0.2.2')).toBe(0);
    expect(compareSemver('0.3.0', '0.2.9')).toBe(1);
  });

  test('detects outdated agents without false positives on null/empty', () => {
    expect(isAgentOutdated(null, TARMAC_VERSION)).toBe(false);
    expect(isAgentOutdated(undefined, TARMAC_VERSION)).toBe(false);
    expect(isAgentOutdated('', TARMAC_VERSION)).toBe(false);
    expect(isAgentOutdated('0.2.1', '0.2.2')).toBe(true);
    expect(isAgentOutdated('0.2.2', '0.2.2')).toBe(false);
    expect(isAgentOutdated('0.2.3', '0.2.2')).toBe(false);
  });

  test('detects self-update support starting at 0.2.2', () => {
    expect(supportsSelfUpdate(null)).toBe(false);
    expect(supportsSelfUpdate('0.2.1')).toBe(false);
    expect(supportsSelfUpdate('0.2.2')).toBe(true);
    expect(supportsSelfUpdate('0.3.0')).toBe(true);
  });

  test('builds GitHub release archive URLs across OS/arch', () => {
    expect(resolveReleaseAsset('linux', 'x64')?.fileName).toBe('tarmac-linux-x64.tar.gz');
    expect(resolveReleaseAsset('linux', 'arm64')?.fileName).toBe('tarmac-linux-arm64.tar.gz');
    expect(resolveReleaseAsset('darwin', 'arm64')?.fileName).toBe('tarmac-darwin-arm64.tar.gz');
    expect(resolveReleaseAsset('win32', 'x64')?.fileName).toBe('tarmac-windows-x64.zip');
    expect(resolveReleaseAsset('win32', 'arm64')).toBeNull();

    expect(buildReleaseArchiveUrl('linux', 'x64')).toBe(
      'https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-linux-x64.tar.gz',
    );
    expect(buildReleaseArchiveUrl('win32', 'x64', '0.2.2')).toBe(
      'https://github.com/ACCSCI/Tarmac/releases/download/v0.2.2/tarmac-windows-x64.zip',
    );
  });
});
