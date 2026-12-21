import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { WindowsTaurusRouteStatus } from '../../common/windowsTaurusRoutes';
import {
  buildTaurusAutomaticCommand,
  buildTaurusRouteCommand,
  createWindowsTaurusRoutes,
  validateTaurusUsbId,
  windowsTaurusScript,
} from '../src/windowsTaurusRoutes';

type ScenarioResult = {
  writes: string[];
  failure: string | null;
  routes: unknown[];
  status: WindowsTaurusRouteStatus;
  registration: { xml: string; flags: number } | null;
  sleeps: number;
};

const id = 'USB\\VID_2207&PID_0013\\26707A000004040';
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const powerShellTimeout = 15_000;

function runPowerShellScenarios(): boolean {
  // The Windows job exercises the same PowerShell executable as GMIB.
  if (process.platform === 'win32') return true;
  if (process.env.GITHUB_ACTIONS === 'true') return false;
  try {
    execFileSync(powershell, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('Taurus route commands', () => {
  it('chooses netsh only on NT 6.1 and never changes DNS or route metrics', () => {
    const legacy = windowsTaurusScript('6.1.7601');
    expect(legacy).toContain('ignoredefaultroutes=enabled');
    expect(legacy).not.toMatch(
      /Set-NetIPInterface|Get-PnpDeviceProperty|ConvertTo-Json|set dnsservers|metric=/i,
    );
    for (const kernel of ['10.0.19045', '10.0.26100', '6.10.0']) {
      const current = windowsTaurusScript(kernel);
      expect(current).toContain('Set-NetIPInterface');
      expect(current).not.toContain('netsh.exe');
    }
    const eventCode = legacy.split('#region Task Scheduler configuration')[0];
    expect((Buffer.byteLength(eventCode, 'utf16le') * 4) / 3 + 700).toBeLessThan(32767);
  });

  it('rejects aliases, interface indices and command injection', () => {
    for (const bad of [
      47,
      'Ethernet 47',
      `${id}'; exit`,
      'USB\\VID_2207&PID_0013\\6&generated',
      undefined,
    ]) {
      expect(() => validateTaurusUsbId(bad)).toThrow();
    }
    expect(validateTaurusUsbId(id.toLowerCase())).toBe(id);
  });
  it('uses the same re-resolving script for repair and copy, and propagates failures', async () => {
    const run = vi.fn().mockRejectedValue(new Error('Access denied'));
    const service = createWindowsTaurusRoutes(run);
    await expect(service.repair(id)).rejects.toThrow('Access denied');
    expect(run).toHaveBeenCalledWith(service.commands(id));
    expect(buildTaurusRouteCommand(id)).not.toMatch(
      /Remove-NetRoute|RegisterTask|Schedule.Service/,
    );
    expect(buildTaurusRouteCommand(id)).toContain(`Repair-GmibTaurusRoute '${id}'`);
  });

  it('keeps the inline event action below the Windows command-line limit', () => {
    const command = buildTaurusAutomaticCommand(`USB\\VID_2207&PID_0013\\${'X'.repeat(64)}`, true);
    const payload = command.match(/\$true '([A-Za-z0-9+/=]+)'/)?.[1];
    expect(payload).toBeDefined();
    expect(payload!.length + 300).toBeLessThan(32_767);
  });
});

describe.skipIf(!runPowerShellScenarios())(
  'actual PowerShell remediation with mocked Windows providers',
  // A cold PowerShell start on Windows CI can exceed the default five seconds.
  { timeout: powerShellTimeout },
  () => {
    const scenario = (name: string, generated?: string) => {
      const folder = mkdtempSync(path.join(tmpdir(), 'gmib-taurus-'));
      try {
        const source = path.join(folder, 'source.ps1');
        writeFileSync(
          source,
          windowsTaurusScript(name.startsWith('win7-') ? '6.1.7601' : '10.0.19045'),
        );
        const args = [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-File',
          path.join(import.meta.dirname, 'windowsTaurusRoutes.fixture.ps1'),
          '-Source',
          source,
          '-Scenario',
          name,
        ];
        if (generated !== undefined) {
          const scriptPath = path.join(folder, 'command.ps1');
          writeFileSync(scriptPath, generated);
          args.push('-AutomaticScript', scriptPath);
        }
        return JSON.parse(
          execFileSync(powershell, args, { encoding: 'utf8', timeout: powerShellTimeout }),
        ) as ScenarioResult;
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    };

    it('protects the persistent and active Win7 stores and retains the USB path', () => {
      const result = scenario('win7-repair');
      expect(result.failure).toBeNull();
      expect(result.writes).toEqual(['netsh:persistent', 'netsh:active']);
      expect(result.status).toMatchObject({
        hasOtherDefaultRoute: true,
        adapters: [
          {
            deviceId: id,
            interfaceAlias: 'USB LAN',
            protection: 'enabled',
            defaultRoutes: [{ nextHop: '192.169.110.254', metric: 10 }],
            dnsServers: ['192.169.110.254'],
            autoEnabled: false,
          },
        ],
      });
      expect(scenario('win7-protected').writes).toEqual([]);
    });

    it.each(['win7-only-usb', 'win7-ignored-lan'])('hides warnings on %s', name => {
      expect(scenario(name).status.hasOtherDefaultRoute).toBe(false);
    });

    it.each([
      'win7-ambiguous',
      'win7-no-ip',
      'win7-unknown',
      'win7-location',
      'win7-adb',
      'win7-not-taurus',
    ])('rejects %s without writing', name => {
      const result = scenario(name);
      expect(result.failure).toBeTruthy();
      expect(result.writes).toEqual([]);
    });

    it.each(['win7-failed', 'win7-replug', 'win7-ignored'])(
      'checks both writes and the final Win7 flag on %s',
      name => {
        const result = scenario(name);
        expect(result.failure).toBeTruthy();
        expect(result.writes).toEqual(
          name === 'win7-ignored' ? ['netsh:persistent', 'netsh:active'] : ['netsh:persistent'],
        );
      },
    );

    it('resolves the new name/index, protects it, and preserves internet/subnet routes', () => {
      const result = scenario('renamed', buildTaurusRouteCommand(id));
      expect(result.failure).toBeNull();
      expect(result.writes).toEqual(['protect:47']);
      expect(result.routes).toHaveLength(3);
      expect(result.status.adapters[0]).toMatchObject({
        interfaceAlias: 'Ethernet 47',
        protection: 'enabled',
        defaultRoutes: [{ nextHop: '192.169.110.254', metric: 100 }],
        dnsServers: ['192.169.110.254'],
      });
    });
    it.each(['no-admin', 'disconnected', 'ambiguous', 'unrelated-usb', 'location-id', 'unknown'])(
      'fails closed for %s',
      name => {
        const result = scenario(name);
        expect(result.failure).toBeTruthy();
        expect(result.writes).toEqual([]);
      },
    );
    it('allows manual protection before DHCP adds a route and skips an enabled adapter', () => {
      expect(scenario('no-default')).toMatchObject({ failure: null, writes: ['protect:47'] });
      expect(scenario('already-protected')).toMatchObject({ failure: null, writes: [] });
    });

    it.each(['permission-error', 'replug-during-repair', 'setting-ignored'])(
      'checks the adapter and setting after repair on %s',
      name => {
        const result = scenario(name);
        expect(result.failure).toBeTruthy();
        expect(result.writes).toEqual(['protect:47']);
      },
    );

    it.each([
      ['inspect-only-usb', false],
      ['inspect-no-gateway', false],
      ['inspect-second-taurus', false],
      ['inspect-down', false],
      ['inspect-ignored', false],
      ['inspect-lan', true],
      ['inspect-lan-only-gateway', true],
    ])('detects an independent Windows default route on %s', (name, expected) => {
      const result = scenario(name);
      expect(result.writes).toEqual([]);
      expect(result.status.adapters).toHaveLength(name === 'inspect-second-taurus' ? 2 : 1);
      expect(result.status.hasOtherDefaultRoute).toBe(expected);
    });

    it('creates a protected SYSTEM task with startup and connected events only', () => {
      const result = scenario('enable-auto', buildTaurusAutomaticCommand(id, true));
      expect(result.failure).toBeNull();
      expect(result.writes).toEqual(['register-task', 'enabled:True', 'run-task']);
      assert(result.registration);
      expect(result.registration).toMatchObject({
        name: 'GMIB-Taurus-26707A000004040',
        flags: 18,
        user: 'S-1-5-18',
        logon: 5,
        sddl: 'O:SYG:SYD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;BU)',
      });
      expect(result.registration.xml).toContain('<BootTrigger>');
      expect(result.registration.xml).toContain('<EventTrigger>');
      expect(result.registration.xml).toContain('Microsoft-Windows-NetworkProfile/Operational');
      expect(result.registration.xml).toContain('EventID=10000');
      expect(result.registration.xml).not.toMatch(/<TimeTrigger|<CalendarTrigger|<Repetition/);
      expect(result.status.adapters[0].autoEnabled).toBe(true);
    });

    it('disables the verified task before stopping and deleting it', () => {
      const result = scenario('disable-auto', buildTaurusAutomaticCommand(id, false));
      expect(result.failure).toBeNull();
      expect(result.writes).toEqual(['enabled:False', 'stop-task', 'delete-task']);
      expect(result.status.adapters[0].autoEnabled).toBe(false);
    });

    it.each(['collision-description', 'collision-owner', 'collision-dacl', 'cannot-read-task'])(
      'does not touch an unrelated or unreadable task: %s',
      name => {
        for (const enabled of [true, false]) {
          const result = scenario(name, buildTaurusAutomaticCommand(id, enabled));
          expect(result.failure).toBeTruthy();
          expect(result.writes).toEqual([]);
          expect(result.status.adapters[0]).not.toHaveProperty('autoEnabled');
        }
      },
    );

    it('does not overwrite a task that appears after the initial lookup', () => {
      const result = scenario(
        'collision-during-registration',
        buildTaurusAutomaticCommand(id, true),
      );
      expect(result.failure).toContain('Task already exists');
      assert(result.registration);
      expect(result.registration.flags & 4).toBe(0);
      expect(result.writes).toEqual([]);
    });

    it('leaves a newly registered task disabled if its ACL does not match', () => {
      const result = scenario('unexpected-new-acl', buildTaurusAutomaticCommand(id, true));
      expect(result.failure).toContain('Could not verify the new task permissions');
      expect(result.writes).toEqual(['register-task']);
    });

    it('waits briefly for IPv4 and protects the adapter before DHCP adds a default', () => {
      const command = buildTaurusAutomaticCommand(id, true);
      const payload = command.match(/\$true '([A-Za-z0-9+/=]+)'/)?.[1];
      const automatic = Buffer.from(payload!, 'base64').toString('utf16le');
      expect(scenario('event-delayed', automatic)).toMatchObject({
        failure: null,
        sleeps: 2,
        writes: ['protect:47'],
      });
      expect(scenario('event-disconnected', automatic)).toMatchObject({
        failure: null,
        sleeps: 5,
        writes: [],
      });
    });
  },
);
