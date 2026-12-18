#!/usr/bin/env python3
"""Exercise the early disk selector on synthetic sysfs trees only."""
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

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
        for flag, value in [('ro', 0), ('removable', 0), ('size', size)]:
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
        return selector['select_install_disk'](self.root, disks)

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
        with self.assertRaisesRegex(RuntimeError, 'largest'):
            self.select()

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
                patch.dict(selector['main'].__globals__, scan=unittest.mock.Mock(side_effect=[{}, {SATA: 1}])):
            run.return_value.returncode = 1
            with self.assertRaisesRegex(RuntimeError, 'changed'):
                selector['main']()


if __name__ == '__main__':
    unittest.main()
