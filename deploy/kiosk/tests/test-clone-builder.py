#!/usr/bin/env python3
"""Build synthetic ISOs to check the unified installer payload without touching a host."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

KIOSK = Path(__file__).resolve().parents[1]

STUB = r'''#!/usr/bin/env python3
import os
from pathlib import Path
import shutil
import sys
name = Path(sys.argv[0]).name
args = sys.argv[1:]
if name == 'file':
    print('ELF 64-bit LSB executable, x86-64')
elif name == 'dpkg-deb':
    package = 'zabbix-agent2' if 'zabbix' in args[1] else 'pritunl-client'
    print({'Package': package, 'Architecture': 'amd64', 'Version': '1:7.4.14-1+ubuntu24.04'}[args[2]])
elif name == 'mkfs.vfat':
    assert '-F' in args and args[args.index('-F') + 1] == '16'
    assert '-n' in args and args[args.index('-n') + 1] == 'GMIB-SETUP'
    assert Path(args[-1]).stat().st_size == 16 * 1024 * 1024
elif name == 'mcopy':
    assert args[-1] == '::authorized_keys'
    shutil.copyfile(args[-2], Path(os.environ['CAPTURE']) / 'setup-authorized_keys')
elif name == 'xorriso':
    if '-extract' in args:
        pos = args.index('-extract')
        source, destination = args[pos + 1:pos + 3]
        Path(destination).write_text('Ubuntu-Server 24.04.4 LTS amd64\n' if source == '/.disk/info'
            else 'linux /casper/vmlinuz ---\n')
    else:
        output = Path(args[args.index('-outdev') + 1])
        sys.path.insert(0, str(Path(os.environ['TEST_KIOSK_DIR']) / 'tests'))
        from iso_layout_fixture import make_iso
        make_iso(output)
        import json
        (Path(os.environ['CAPTURE']) / 'xorriso-args.json').write_text(json.dumps(args))
        capture = Path(os.environ['CAPTURE'])
        for i, arg in enumerate(args):
            if arg == '-map':
                source, destination = args[i + 1:i + 3]
                if destination == '/gmib-installer':
                    shutil.copytree(source, capture / 'payload')
                elif destination == '/autoinstall.yaml':
                    shutil.copyfile(source, capture / 'autoinstall.yaml')
else:
    raise SystemExit('unexpected test tool')
'''


class CloneBuilderTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='gmib-clone-builder-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        for name in ('file', 'dpkg-deb', 'xorriso', 'mkfs.vfat', 'mcopy'):
            script = self.bin / name
            script.write_text(STUB)
            script.chmod(0o755)
        self.capture = self.root / 'capture'
        self.capture.mkdir()
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ['PATH'],
                        CAPTURE=str(self.capture), TEST_KIOSK_DIR=str(KIOSK), PYTHONDONTWRITEBYTECODE='1')
        self.base = self.root / 'ubuntu.iso'
        self.base.write_bytes(b'synthetic base')
        for filename in ('gmib.AppImage', 'pritunl.deb', 'zabbix.deb'):
            (self.root / filename).write_bytes(b'fixture')
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(self.root / 'key')],
                       check=True, capture_output=True)

    def build(self, variant=False, revision=None, extra=()):
        suffix = f'-{revision}' if revision else ''
        output = self.root / f'gmib-kiosk-5.7.6{suffix}-ubuntu-24.04.4-amd64.iso'
        args = ['bash', str(KIOSK / 'build-autoinstall-iso.sh'),
                '--base-iso', str(self.base), '--base-iso-sha256', hashlib.sha256(self.base.read_bytes()).hexdigest(),
                '--appimage', str(self.root / 'gmib.AppImage'), '--gmib-version', '5.7.6',
                '--pritunl-deb', str(self.root / 'pritunl.deb'), '--zabbix-agent2-deb', str(self.root / 'zabbix.deb'),
                '--bootstrap-url', 'https://example.test/enroll/gmib', '--ssh-authorized-key', str(self.root / 'key.pub'),
                '--output', str(output)]
        if variant:
            args.append('--clone-image')
        if revision is not None:
            args += ['--image-revision', revision]
        return subprocess.run(args + list(extra), env=self.env, text=True, capture_output=True)

    def test_multiple_built_in_keys_are_rejected(self):
        first = (self.root / 'key.pub').read_text().split()[:2]
        second_path = self.root / 'second'
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(second_path)],
                       check=True, capture_output=True)
        second = second_path.with_suffix('.pub').read_text().split()[:2]
        (self.root / 'key.pub').write_bytes((
            "# customer and maintenance keys\r\n\r\n" + ' '.join(first) + " user's key\r\n"
            + ' '.join(second) + " second\r\n" + ' '.join(first) + " duplicate\r\n").encode())
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Exactly one built-in SSH key', result.stderr)
        self.assertFalse((self.capture / 'payload').exists())

    def test_duplicate_administrator_key_embeds_only_one_entry(self):
        key = ' '.join((self.root / 'key.pub').read_text().split()[:2])
        (self.root / 'key.pub').write_text('# administrator\n' + key + '\n' + key + ' duplicate\n')
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        yaml = (self.capture / 'autoinstall.yaml').read_text()
        entries = yaml.split('    authorized-keys:\n', 1)[1].split('  storage:', 1)[0].splitlines()
        self.assertEqual(entries, ["      - '" + key + "'"])

    def test_public_key_validation_rejects_unsafe_or_invalid_input(self):
        valid = (self.root / 'key.pub').read_text()
        invalid = ['', '# only a comment\n', 'ssh-ed25519 AAAATEST invalid\n',
                   '-----BEGIN OPENSSH PRIVATE KEY-----\n',
                   'command="echo unsafe" ' + valid, valid + 'not a key\n']
        for contents in invalid:
            with self.subTest(contents=contents[:35]):
                (self.root / 'key.pub').write_text(contents)
                result = subprocess.run(['bash', str(KIOSK / 'read-ssh-public-keys.sh'), str(self.root / 'key.pub')],
                                        text=True, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, '')

    def test_default_payload_complete_and_checksummed(self):
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = self.capture / 'payload'
        for name in ('clone.conf', 'gmib-prepare-clone', 'gmib-clone-personalize',
                     'gmib-clone-personalize.service', 'gmib-clone-identity.conf',
                     'gmib-configure', 'gmib-kiosk-setup', 'gmib-kiosk-setup.conf', 'setup.conf',
                     'select-install-disk', 'import-installer-ssh-keys', 'read-ssh-public-keys.sh',
                     'gmib-wait-for-drm.sh'):
            self.assertTrue((payload / name).is_file(), name)
            self.assertIn(f'  {name}\n', (payload / 'SHA256SUMS').read_text())
        self.assertIn('CLONE_IMAGE=1', (payload / 'clone.conf').read_text())
        release = (payload / 'image-release').read_text()
        self.assertIn("IMAGE_REVISION=''", release)
        self.assertIn("IMAGE_NAME='gmib-kiosk-5.7.6-ubuntu-24.04.4-amd64.iso'", release)
        self.assertEqual((payload / 'setup.conf').read_text(), "ADMIN_USER='admin'\n")
        subprocess.run(['sha256sum', '-c', 'SHA256SUMS'], cwd=payload, check=True, capture_output=True)

    def test_default_disk_selection_fails_closed(self):
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        config = (self.capture / 'autoinstall.yaml').read_text()
        self.assertIn("early-commands:\n    - [python3, /cdrom/gmib-installer/select-install-disk, '5.7.6', 'largest', '']", config)
        self.assertIn("path: '/dev/gmib-no-target-selected'", config)
        self.assertNotIn('size: largest', config)

    def test_explicit_target_still_requires_confirmation(self):
        for option, field, value in [('disk', 'path', '/dev/sdb'), ('model', 'model', 'SSD*'),
                                     ('serial', 'serial', 'X123')]:
            with self.subTest(option=option), tempfile.TemporaryDirectory() as capture:
                self.env['CAPTURE'] = capture
                result = self.build(revision=option, extra=('--target-' + option, value))
                self.assertEqual(result.returncode, 0, result.stderr)
                config = (Path(capture) / 'autoinstall.yaml').read_text()
                self.assertIn(f"select-install-disk, '5.7.6-{option}', '{field}', '{value}']", config)
                self.assertIn("path: '/dev/gmib-no-target-selected'", config)
                self.assertNotIn(f"{field}: '{value}'", config)

    def test_customer_partition_and_import_are_wired_into_default_image(self):
        import json
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        template = (self.capture / 'setup-authorized_keys').read_text()
        self.assertTrue(all(not line.strip() or line.startswith('#') for line in template.splitlines()))
        self.assertIn('authorized_keys', template)
        args = json.loads((self.capture / 'xorriso-args.json').read_text())
        index = args.index('-append_partition')
        self.assertEqual(args[index + 1:index + 3], ['3', '0x0c'])
        self.assertLess(args.index('replay'), index)
        self.assertIn('appended_part_as=gpt', args)
        yaml = (self.capture / 'autoinstall.yaml').read_text()
        self.assertIn("--target /target --admin-user 'admin'", yaml)
        self.assertLess(yaml.index('python3 /cdrom/gmib-installer/import-installer-ssh-keys'),
                        yaml.index('curtin in-target -- env'))

    def test_default_install_stages_configuration_and_identity_gates(self):
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = self.capture / 'payload'
        installer = (KIOSK / 'install-target.sh').read_text()
        block = installer.split('# Install configuration and gate boot services on clone identity.', 1)[1].split('# Keep the kiosk boot clean', 1)[0]
        # Execute only the staging block, redirecting every destination.
        for base in ('/etc', '/usr/local'):
            block = block.replace(base, str(self.root / 'target') + base)
        target = self.root / 'target'
        for base in ('etc/gmib', 'etc/systemd/system', 'usr/local/sbin'):
            (target / base).mkdir(parents=True, exist_ok=True)
        env = dict(self.env, PAYLOAD_DIR=str(payload))
        subprocess.run(['bash', '-euc', block], env=env, check=True)
        units = ('systemd-networkd.service', 'NetworkManager.service', 'networking.service',
                 'ssh.service', 'ssh.socket', 'pritunl-client.service', 'gmib-provision.service',
                 'gmib-cage@.service', 'zabbix-agent2.service')
        for unit in units:
            dropin = target / f'etc/systemd/system/{unit}.d/clone-identity.conf'
            self.assertEqual(dropin.read_bytes(), (payload / 'gmib-clone-identity.conf').read_bytes())
        self.assertEqual((target / 'usr/local/sbin/gmib-clone-personalize').stat().st_mode & 0o777, 0o755)
        for name in ('gmib-configure', 'gmib-kiosk-setup'):
            installed = target / 'usr/local/sbin' / name
            self.assertEqual(installed.stat().st_mode & 0o777, 0o755)
            self.assertEqual(installed.read_bytes(), (payload / name).read_bytes())
        self.assertEqual((target / 'etc/gmib/setup.conf').read_bytes(), (payload / 'setup.conf').read_bytes())
        self.assertEqual((target / 'etc/systemd/system/gmib-provision.service.d/setup-menu.conf').read_bytes(),
                         (payload / 'gmib-kiosk-setup.conf').read_bytes())

    def test_explicit_revision_keeps_the_gmib_version(self):
        result = self.build(revision='patch1')
        self.assertEqual(result.returncode, 0, result.stderr)
        release = (self.capture / 'payload' / 'image-release').read_text()
        self.assertIn("GMIB_VERSION='5.7.6'", release)
        self.assertIn("IMAGE_REVISION='patch1'", release)
        self.assertIn("IMAGE_NAME='gmib-kiosk-5.7.6-patch1-ubuntu-24.04.4-amd64.iso'", release)

    def test_deprecated_alias_builds_the_same_default_filename(self):
        result = self.build(variant=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('--clone-image is deprecated', result.stderr)
        self.assertTrue((self.root / 'gmib-kiosk-5.7.6-ubuntu-24.04.4-amd64.iso').is_file())

    def test_legacy_clone_and_invalid_revision_labels_are_rejected(self):
        for revision, error in (('clone1', 'reserved for legacy images'), ('../patch3', 'lowercase label')):
            with self.subTest(revision=revision):
                result = self.build(revision=revision)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(error, result.stderr)

    def test_server_build_rejects_legacy_destination_before_any_changes(self):
        for options in (['--public-dir', str(self.root / 'gmib-kiosk-clone')],
                        ['--public-base-url', 'https://example.test/downloads/gmib-kiosk-clone']):
            with self.subTest(options=options):
                result = subprocess.run(['bash', str(KIOSK / 'build-and-publish-on-server.sh'),
                                         '--clone-image', *options],
                                        env=self.env, text=True, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('reserved for legacy images', result.stderr)


if __name__ == '__main__':
    unittest.main()
