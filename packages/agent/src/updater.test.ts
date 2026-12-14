import { describe, expect, test } from 'bun:test';
import {
  buildUnixSwapScript,
  buildWindowsSwapScript,
  isCompiledAgentBinary,
  scheduleAgentSelfUpdate,
} from './updater.ts';

describe('agent self-updater helpers', () => {
  test('distinguishes compiled binary from bun/node runtimes', () => {
    expect(isCompiledAgentBinary('/usr/local/bin/bun')).toBe(false);
    expect(isCompiledAgentBinary('C:\\Users\\demo\\.bun\\bin\\bun.exe')).toBe(false);
    expect(isCompiledAgentBinary('/usr/bin/node')).toBe(false);
    expect(isCompiledAgentBinary('/opt/tarmac-agent/tarmac-agent')).toBe(true);
    expect(isCompiledAgentBinary('C:\\Users\\demo\\AppData\\Local\\TarmacAgent\\tarmac-agent.exe')).toBe(
      true,
    );
  });

  test('builds Linux and macOS swap scripts safely', () => {
    const linuxScript = buildUnixSwapScript(
      '/tmp/stage/tarmac-agent',
      '/opt/tarmac-agent/tarmac-agent',
      'linux',
      4321,
      '/tmp/stage',
    );
    expect(linuxScript).toContain("TARGET='/opt/tarmac-agent/tarmac-agent'");
    expect(linuxScript).toContain('systemctl restart tarmac-agent');
    expect(linuxScript).toContain('OLD_PID=4321');

    const macScript = buildUnixSwapScript(
      '/tmp/stage/tarmac-agent',
      '/Users/demo/.tarmac-agent/tarmac-agent',
      'darwin',
      9876,
      '/tmp/stage',
    );
    expect(macScript).toContain('com.tarmac.agent.plist');
    expect(macScript).toContain('launchctl kickstart -k');
  });

  test('builds Windows PowerShell swap script with retry copy loop', () => {
    const ps = buildWindowsSwapScript(
      "C:\\Temp\\o'hare\\tarmac-agent.exe",
      'C:\\ProgramData\\TarmacAgent\\tarmac-agent.exe',
      2468,
      'C:\\Temp\\stage',
    );
    expect(ps).toContain("Copy-Item -LiteralPath $Staged -Destination $Target -Force");
    expect(ps).toContain("o''hare");
    expect(ps).toContain("Stop-ScheduledTask -TaskName 'TarmacAgent'");
    expect(ps).toContain('$OldPid = 2468');
  });

  test('refuses self-update when invoked from bun/node dev runtime', async () => {
    await expect(
      scheduleAgentSelfUpdate(
        { targetVersion: '0.2.2' },
        { execPath: 'C:\\Users\\demo\\.bun\\bin\\bun.exe', platform: 'win32', arch: 'x64' },
      ),
    ).rejects.toThrow('compiled tarmac-agent binary');
  });
});
