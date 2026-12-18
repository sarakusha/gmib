#!/usr/bin/env python3
"""Exercise the early disk selector on synthetic sysfs trees only."""
import curses
import json
import os
from pathlib import Path
import runpy
import select
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

selector = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'select-install-disk'))
SATA = 'pci0000:00/0000:00:17.0/ata1/host0/target0:0:0/0:0:0:0/block/sda'
NVME = 'pci0000:00/0000:01:00.0/nvme/nvme0/nvme0n1'
MMC = 'pci0000:00/0000:00:1c.0/mmc_host/mmc0/mmc0:0001/block/mmcblk0'


class DiskSelectionTest(unittest.TestCase):
    def setUp(self):
        udev = patch('subprocess.check_output', return_value='ID_ATA_SATA=1\n')
        self.udev = udev.start()
        self.addCleanup(udev.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        (self.root / 'class/block').mkdir(parents=True)
        (self.root / 'dev/block').mkdir(parents=True)
        self.usb = self.disk('pci0000:00/usb1/1-2/host1/block/sdb', 9999)
        self.mount(self.partition(self.usb))

    def disk(self, path, size):
        node = self.root / 'devices' / path
        (node / 'slaves').mkdir(parents=True)
        for flag, value in [('ro', 0), ('removable', 0), ('size', size), ('diskseq', 123)]:
            (node / flag).write_text(str(value) + '\n')
        (self.root / 'class/block' / node.name).symlink_to(node)
        return node

    def partition(self, disk):
        part = disk / (disk.name + '1')
        part.mkdir()
        (part / 'partition').write_text('1')
        (self.root / 'class/block' / part.name).symlink_to(part)
        return part

    def mount(self, device):
        link = self.root / 'dev/block/253:0'
        link.unlink(missing_ok=True)
        link.symlink_to(device)
        self.mountinfo = '26 1 253:0 / /cdrom ro - iso9660 /dev/mapper/ventoy ro\n'

    def select(self):
        disks = selector['eligible_disks'](self.root, self.mountinfo)
        choices = selector['disk_choices']({node: selector['disk_info'](node, size)
                                            for node, size in disks.items()}, 'largest', '')
        if not choices:
            raise RuntimeError('No eligible disks')
        return selector['select_install_disk'](self.root, *choices[0])

    def test_largest_across_buses(self):
        mmc = self.disk(MMC, 64)
        (mmc / 'device').mkdir()
        (mmc / 'device/type').write_text('MMC\n')
        with self.assertRaisesRegex(RuntimeError, 'No eligible'):
            self.select()
        for i in (0, 1):
            self.disk(MMC + f'boot{i}', 1)
        self.assertEqual(self.select()['path'], '/dev/mmcblk0')
        sata = self.disk(SATA, 512)
        self.partition(sata)
        nvme = self.disk(NVME, 256)
        (nvme.parent / 'transport').write_text('pcie\n')
        self.assertEqual(self.select()['path'], '/dev/sda')
        (nvme / 'size').write_text('1024')
        self.assertEqual(self.select(), {'path': '/dev/nvme0n1', 'devpath': '/devices/' + NVME, 'size': 'largest'})
        (nvme / 'size').write_text('512')
        candidates = {node: selector['disk_info'](node, 512) for node in (sata, nvme)}
        choices = selector['disk_choices'](candidates, 'largest', '')
        self.assertEqual([node for node, info in choices], [nvme, sata])

    def test_ventoy_multiple_backing_devices_and_direct_media(self):
        sata = self.disk(SATA, 1024)
        part = self.partition(sata)
        self.mount(part)
        with self.assertRaisesRegex(RuntimeError, 'No eligible'):
            self.select()
        dm = self.disk('virtual/block/dm-0', 4096)
        self.mount(dm)
        with self.assertRaisesRegex(RuntimeError, 'virtual'):
            self.select()
        (dm / 'slaves/sdb').symlink_to(self.usb)
        self.assertEqual(self.select()['path'], '/dev/sda')
        (dm / 'slaves/sda1').symlink_to(part)
        with self.assertRaisesRegex(RuntimeError, 'No eligible'):
            self.select()

    def test_reject_unsafe_targets(self):
        self.disk('pci0000:00/usb2/2-1/ata2/block/sdc', 65536)
        self.disk('virtual/block/loop0', 4096)
        self.disk('pci0000:00/virtio0/block/vda', 8192)
        self.disk('pci0000:00/host2/block/sdd', 2000)
        mmc = self.disk(MMC, 128)
        (mmc / 'device').mkdir()
        (mmc / 'device/type').write_text('SD')
        self.disk(MMC + 'boot0', 128)
        nvme = self.disk(NVME, 2048)
        (nvme.parent / 'transport').write_text('tcp')
        with self.assertRaisesRegex(RuntimeError, 'No eligible'):
            self.select()
        (nvme.parent / 'transport').write_text('pcie')
        (nvme.parents[2] / 'untrusted').write_text('1')
        sata = self.disk(SATA, 0)
        for attr, value in [('size', '0'), ('ro', '1'), ('removable', '1')]:
            (sata / attr).write_text(value)
            with self.assertRaisesRegex(RuntimeError, 'No eligible'):
                self.select()
            (sata / attr).write_text('1024' if attr == 'size' else '0')

    def test_loop_backing_file(self):
        disk = self.disk(SATA, 256)
        loop = self.disk('virtual/block/loop0', 1024)
        (loop / 'loop').mkdir()
        (loop / 'loop/backing_file').write_text(__file__ + '\n')
        dev = os.stat(__file__).st_dev
        (self.root / f'dev/block/{os.major(dev)}:{os.minor(dev)}').symlink_to(disk)
        self.mount(loop)
        with self.assertRaisesRegex(RuntimeError, 'No eligible'):
            self.select()

    def test_unknown_media_aborts(self):
        self.disk(SATA, 1024)
        self.mountinfo *= 2
        with self.assertRaisesRegex(RuntimeError, 'mounted'):
            self.select()
        self.mountinfo = ''
        with self.assertRaisesRegex(RuntimeError, 'mounted'):
            self.select()

    def test_pata_is_not_sata(self):
        self.disk(SATA, 128)
        self.udev.return_value = 'ID_ATA=1\n'
        with self.assertRaisesRegex(RuntimeError, 'No eligible'):
            self.select()

    def test_unstable_enumeration_aborts_before_writing(self):
        with patch('subprocess.run') as run, patch('time.sleep'), \
                patch.dict(selector['main'].__globals__, scan=Mock(side_effect=[{}, {SATA: 1}])):
            run.return_value.returncode = 1
            with self.assertRaisesRegex(RuntimeError, 'changed'):
                selector['main']('5.8.3', 'largest', '')


class MenuTest(unittest.TestCase):
    def setUp(self):
        self.large = dict(path='/dev/sda', sectors=1000000000, sequence=12, model='Test_SSD',
                          serial='ABC123', identifier='123', label='Test SSD', bus='SATA')
        self.small = dict(self.large, path='/dev/nvme0n1', sectors=500000000, sequence=34,
                          serial='XYZ123', identifier='456', label='Test NVMe', bus='NVMe')
        self.disks = {Path('/sys/devices/' + NVME): self.small, Path('/sys/devices/' + SATA): self.large}

    def menu(self, disks, *keys):
        screen = Mock()
        screen.getmaxyx.return_value = (24, 80)
        screen.getch.side_effect = keys
        with patch('curses.curs_set'), patch('curses.flushinp'):
            return selector['disk_menu'](screen, '5.8.3-patch6', disks)

    def test_confirm_single_or_non_default_disk(self):
        self.assertEqual(self.menu([self.large], curses.KEY_RIGHT, 10), '/dev/sda')
        self.assertEqual(self.menu([self.large, self.small], curses.KEY_DOWN, 10, curses.KEY_RIGHT, 10),
                         '/dev/nvme0n1')
        self.assertEqual(self.menu([self.large, self.small], 10, curses.KEY_RIGHT, 10), '/dev/sda')

    def test_no_implicit_confirmation(self):
        for disks, keys in [([], [10, curses.KEY_RIGHT, 10]), ([self.large], [10, 10, curses.KEY_RIGHT, 10]),
                            ([self.large], [curses.KEY_RIGHT, 27, 10]),
                            ([self.large], [curses.KEY_RIGHT, curses.KEY_LEFT, 10]),
                            ([self.large, self.small], [10, 10, 10]),
                            ([self.large, self.small], [10, curses.KEY_RIGHT, 127, 10, 10]),
                            ([self.large, self.small], [27, curses.KEY_RIGHT, 10])]:
            with self.subTest(keys=keys), self.assertRaisesRegex(RuntimeError, 'input failed'):
                self.menu(disks, *keys, curses.ERR)

    def test_linux_terminal_cancel_retry_and_select(self):
        # Exercise ncurses key decoding on a pseudo-terminal, never an actual VT.
        code = """import curses, json, runpy, sys
menu = runpy.run_path(sys.argv[1])['disk_menu']
choice = curses.wrapper(menu, '5.8.3-patch6', json.loads(sys.argv[2]))
print('Confirmed:', choice)
"""
        master, slave = os.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        env = dict(os.environ, TERM='linux', LC_ALL='C.UTF-8', LINES='24', COLUMNS='80')
        proc = subprocess.Popen([sys.executable, '-c', code, selector['__file__'],
                                 json.dumps([self.large, self.small])], env=env,
                                stdin=slave, stdout=slave, stderr=slave)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)

        def expect(text):
            data = b''
            while text.encode() not in data:
                if not select.select([master], [], [], 4)[0]:
                    self.fail(f'Missing {text!r}: {data.decode(errors="replace")!r}')
                data += os.read(master, 8192)

        expect('Выберите диск')
        os.write(master, b'\r')
        expect('ВНИМАНИЕ')
        os.write(master, b'\r')
        expect('отменена')
        self.assertIsNone(proc.poll())
        os.write(master, b'\x1b[[E')  # Linux F5
        expect('Выберите диск')
        os.write(master, b'\x1b[B\r')  # Down, Enter
        expect('ВНИМАНИЕ')
        os.write(master, b'\x1b[C\r')  # Right, Enter
        expect('Confirmed: /dev/nvme0n1')
        self.assertEqual(proc.wait(timeout=4), 0)

    def test_filters_only_narrow_menu(self):
        for field, pattern, expected in [('largest', '', [self.large, self.small]),
                                         ('path', '/dev/sda', [self.large]),
                                         ('serial', 'XYZ*', [self.small]), ('model', 'Other*', [])]:
            choices = selector['disk_choices'](self.disks, field, pattern)
            self.assertEqual([info for _, info in choices], expected)

    def run_installer(self, answer, last):
        configure = Mock()
        run = selector['main']
        with patch('subprocess.run') as cmd, patch('time.sleep'), patch.dict(
                run.__globals__, configure=configure, prompt=Mock(return_value=answer),
                scan=Mock(side_effect=[self.disks, self.disks, last])):
            cmd.return_value.returncode = 1
            try:
                run('5.8.3-patch6', 'largest', '')
            except Exception:
                configure.assert_not_called()
                raise
        return configure

    def test_only_confirmed_disk_reaches_subiquity(self):
        config = self.run_installer('/dev/nvme0n1', self.disks)
        config.assert_called_once_with(Path('/autoinstall.yaml'),
                                       dict(path='/dev/nvme0n1', devpath='/devices/' + NVME,
                                            serial='XYZ123', size='largest'))

    def test_replacement_or_invalid_choice_aborts(self):
        swapped = {node: dict(info, sequence=99) for node, info in self.disks.items()}
        for name, inventory in [('/dev/sda', swapped), ('/dev/sda', {}), ('', self.disks),
                                ('/dev/sdb', self.disks)]:
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                self.run_installer(name, inventory)


if __name__ == '__main__':
    unittest.main()
