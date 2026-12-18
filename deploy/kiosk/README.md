# GMIB kiosk image

## Configure or prepare a clone

One image supports both installation and cloning. Download it from the
[GMIB kiosk catalog](https://app.nata-info.ru/gmib/kiosk). New builds use the `downloads/gmib-kiosk` publication
route and do not use a separate clone download namespace. Existing clone3 download URLs remain
available for devices or instructions that already use them.

After installation, the boot menu shows the kiosk IP, a short SSH command, and a visible text cursor
at the input prompt. Run
`sudo gmib-configure` in the current terminal to begin VPN enrollment and enter the code there.
`sudo gmib-configure --advanced` opens a menu to choose VPN enrollment or preparation for cloning;
the latter requires typing `CLONE` and shuts the system down. `gmib-configure --help` displays usage.
The compatibility wrapper `sudo gmib-kiosk-setup` opens the advanced menu by default. Prepared copies
skip this menu and enroll directly on first boot.

For unattended VPN enrollment, run `sudo gmib-configure --code CODE`. For example:

```sh
ssh admin@192.168.0.120 'sudo -n gmib-configure --code ABCD-1234'
```

No PTY, prompts, or interactive retries are required. Codes contain 4–20 ASCII letters, digits, or
hyphens. Exit status is 0 on success or an already configured device, and nonzero on failure. The
existing pending/imported profile is resumed without redeeming the supplied code again. Successful
enrollment schedules a reboot in 5 seconds, allowing the command to return status 0 over SSH before
the kiosk restarts. This command configures VPN; GMIB licensing remains separate. A code supplied on the command line can appear in
shell history or process listings; configure automation logging accordingly.

An SSH configuration session uses its own terminal for code entry. The local screen waits while it
runs and restores its prompt if the SSH setup is cancelled or disconnected before completion. SSH
never interrupts an enrollment exchange already in progress, and a second concurrent SSH invocation
is rejected. Existing installations do not receive these scripts from an AppImage update; install
the new kiosk image to get them.

After installing and testing customer software, prepare the reference and wait for shutdown before
capturing the entire disk externally. Preparation clears GMIB/VPN/monitoring identity, preserves
administrator authorized keys, and arms first-boot identity personalization. Each copy gets a new
machine ID and SSH host keys, reboots before network access, then requests its own VPN enrollment
code. GMIB licensing follows separately. Customer software identity remains the customer's
responsibility. See the [Russian client guide](CLONING.ru.md) for the rollout procedure.

The image and configure scripts have not been physically validated on a pair of cloned computers.

This directory builds an Ubuntu Server 24.04 amd64 installer for dedicated GMIB players. The image
contains the GMIB AppImage plus pinned Pritunl Client and Zabbix Agent 2 7.4 packages. Installation erases one explicitly
selected disk, installs the Cage service, and powers the computer off.

On the first boot, `gmib-provision.service` owns `tty1` and opens the configuration menu.
Choose VPN enrollment to enter a short one-time code. It exchanges the code for a device-specific Pritunl profile over HTTPS, imports
and starts the profile, erases the downloaded archive, and reboots into the GMIB Cage kiosk. The
image and installed computer never contain the bootstrap API key. Zabbix is installed masked and
disabled; it is enabled only after the stable hostname and VPN identity are established. The
generated configuration uses active checks only, so the agent does not listen on TCP port 10050.
Enrollment uses the installed `/etc/machine-id` as the stable device ID. The hostname is `gmib-`
followed by the first 12 hexadecimal characters of its SHA-256 hash. Computers with the same OEM
DMI product UUID therefore receive separate enrollment identities and VPN profiles. A missing,
uninitialized, or invalid machine ID stops provisioning before changing the hostname or contacting
the enrollment service. Cloned operating systems must have distinct machine IDs before activation;
do not regenerate the machine ID on an already activated installation.

Before starting Cage, the service waits for udev to initialize both DRM devices (`card` and
`render`) on the primary Intel (`i915`, `xe`) or AMD (`amdgpu`) graphics adapter. Cage starts
as soon as both devices are ready. If they are still missing after 30 seconds, systemd retries
two seconds later. The check does not require a connected monitor. On machines with multiple
display adapters, the service selects the boot adapter via `boot_vga`. If the selection is
ambiguous or the driver differs, Cage starts without this extra wait. Updating the AppImage
alone does not install this check.

Normal kiosk boots hide kernel and systemd status messages while retaining them in `journalctl`.
The Ubuntu installer remains verbose so installation failures are visible.
The installed system uses Ubuntu's `ffmpeg` package and provides `/usr/bin/ffmpeg` and
`/usr/bin/ffprobe` for GMIB media conversion and inspection.
The system locale, provisioning tty, and Cage/GMIB service use `ru_RU.UTF-8`. A Unicode Cyrillic
console font is configured separately: the locale controls byte decoding, while the font provides
the decoded glyphs on tty1. Provisioning waits for pending udev work and reapplies that font just
before drawing its prompt, because a late DRM/i915 console takeover can reset the earlier font.
The installer also grants the kiosk user access to serial ports through `dialout` and direct
`libusb` access to all USB device nodes through `plugdev` (`0660`). This dedicated-kiosk policy
covers FTDI, Silicon Labs CP210x, and NovaStar controllers without a VID/PID allowlist; it does not
grant access to every system user. Updating only the AppImage on an existing kiosk does not update
these system rules.
NovaStar Taurus USB connections appear as RNDIS network adapters. The kiosk requests an address over
DHCP and falls back to IPv4 link-local when DHCP is unavailable. It ignores RNDIS-provided gateways
and DNS servers so the controller cannot take over the primary internet route.

If the Pritunl organization is attached to multiple VPN servers, provisioning enables only the
profile whose name ends in `(main)`. Other imported profiles are disabled because running `main`
and `mikrotik` together creates overlapping routes. Publish all required remote networks as routes
of the primary Pritunl server instead.

See [`README.ru.md`](README.ru.md) for the Russian build and installation guide.

## Quick server release

On the prepared app-server, the normal release is deliberately short:

```bash
cd /home/user/appliance-build/gmib-repo
git pull --ff-only
deploy/kiosk/build-and-publish-on-server.sh --replace-current
```

The flag is required only on a small disk. It permits the script to unpublish the previous GMIB
kiosk image when there is not enough room to build both versions side by side. It never removes the
cached Ubuntu ISO or a GGS image. The one-time server preparation and input filenames are documented
in [`README.ru.md`](README.ru.md#быстрый-выпуск-образа-на-app-server).
The server build reuses `/home/user/appliance-build/input/pritunl-client.deb` and
`/home/user/appliance-build/input/zabbix-agent2.deb`. The build validates them before it may remove
the old image. Downloading a package into another directory does not update this cache.

### Updating Pritunl Client or Zabbix Agent 2 on the server

Update one package at a time, separately from a normal GMIB release. From the server clone on
Ubuntu amd64, run **one** helper into a fresh staging directory. Neither helper changes the
builder's cached input yet:

```bash
cd /home/user/appliance-build/gmib-repo
stage=$(mktemp -d /home/user/appliance-build/package-update.XXXXXX)
deploy/kiosk/download-pritunl-client-deb.sh "$stage"
# Instead of the preceding command for Zabbix:
# ZABBIX_AGENT2_VERSION='<reviewed exact 1:7.4.x-1+ubuntu24.04 version>' \
#   deploy/kiosk/download-zabbix-agent2-deb.sh "$stage"
```

Without `PRITUNL_CLIENT_VERSION`, the Pritunl helper selects the latest available package from its
repository; set that variable to pin a reviewed version. Without `ZABBIX_AGENT2_VERSION`, the Zabbix
helper downloads the existing `1:7.4.14-1+ubuntu24.04` pin again, so set an exact reviewed version
for an update.

Inspect the single downloaded `.deb`, its checksum, package name, version, and architecture:

```bash
deb=$(find "$stage" -maxdepth 1 -type f -name '*.deb' -print -quit)
test -n "$deb" || exit 1
sha256sum -c "$deb.sha256" || exit 1
dpkg-deb --field "$deb" Package Version Architecture
```

After reviewing the output, back up and atomically replace only the selected cached package. Then
run the normal image build above:

```bash
package=$(dpkg-deb --field "$deb" Package)
case "$package" in pritunl-client|zabbix-agent2) ;; *) echo 'Unexpected package' >&2; exit 1;; esac
cached="/home/user/appliance-build/input/$package.deb"
cp -p "$cached" "$cached.$(date -u +%Y%m%dT%H%M%SZ).bak" || exit 1
install -m 0644 "$deb" "$cached.new" || exit 1
mv -f "$cached.new" "$cached"
```

Replacing the cache affects future image builds only; published ISOs and installed kiosks stay as
they are. Retain the `stage` directory until the new ISO has been verified.

## Security model

- Do not encrypt a permanent API key with a short shared password. Anyone with the ISO can copy the
  ciphertext and brute-force that password offline.
- Put only the bootstrap URL, an optional TLS public-key pin, and an SSH public key in the image.
  None of these values are secret.
- Use single-use enrollment codes with at least 40 random bits (for example, eight unambiguous
  Base32 characters), a 10-minute lifetime, and limits of five attempts per code, device, and source
  address.
- Scope each code to its product. The server atomically binds it to the first device that redeems
  it, so simultaneous requests cannot both succeed.
- Generate a separate Pritunl identity for every device. A shared fleet VPN profile turns one stolen
  player into a fleet-wide credential leak.
- Keep the imported VPN identity in `/var/lib/pritunl-client`; it is required for reconnecting. The
  enrollment code and Zabbix PSK are never logged. Pending response files are root-only and erased
  after provisioning; the installed PSK is readable only by root and the `zabbix` service group.

The administrator account accepts the single public SSH key embedded at image-build time and all
customer keys imported from the installer USB. Its random
password is discarded, and it has passwordless sudo. The unprivileged `gmib` account owns the GMIB
configuration and cannot use sudo.

## Bootstrap API contract

The image sends this HTTPS request. When an optional curl pin is configured, the server public key
must also match it:

```http
POST /api/vpn/enroll/gmib HTTP/1.1
Content-Type: application/json
Accept: application/vnd.gmib.enrollment+json

{
  "code": "7K4M-P9TX",
  "device_id": "32-character-lowercase-installed-machine-id",
  "hostname": "gmib-12-character-sha256-prefix",
  "mac_addresses": ["00:11:22:33:44:55"]
}
```

A successful versioned response is JSON. `vpnProfile` is base64 of the raw OpenVPN profile or
Pritunl profile tar accepted by `pritunl-client add`. A validated raw profile is wrapped locally in
a one-file tar before import; an existing safe Pritunl tar is passed through unchanged:

```json
{
  "version": 1,
  "vpnProfile": "BASE64",
  "timezone": "Europe/Moscow",
  "zabbix": {
    "enabled": true,
    "serverActive": "zabbix.internal:10051",
    "metadata": "gmib kiosk",
    "tlsConnect": "psk",
    "pskIdentity": "gmib-device-id",
    "psk": "32-or-more-hex-characters"
  }
}
```

For an unencrypted active connection, use `tlsConnect: "unencrypted"` and omit both PSK fields.
Disabled monitoring is `{"enabled":false}`; temporary absence may additionally use
`"error":"configuration_unavailable"`. Invalid optional monitoring data never blocks VPN or GMIB.
The legacy raw VPN response body remains supported during rollout. Recommended HTTP errors are
`403`, `409`, and `429` with `Retry-After`. Do not put codes, profiles, or PSKs in URLs or argv.

Generate the pin from the bootstrap server certificate:

```bash
openssl s_client -connect bootstrap.example.com:443 -servername bootstrap.example.com </dev/null 2>/dev/null \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform der \
  | openssl dgst -sha256 -binary \
  | openssl base64
```

Prefix the result with `sha256//`. Plan certificate rotation with overlapping pins or rebuild the
image before the server key changes.

## Build

Build the x86_64 AppImage in the manual `Release` workflow with `dry-run` enabled and `platforms`
set to `linux`. Download the `gmib-linux-x64-*` artifact. The x64 job deliberately runs on Ubuntu
22.04 so native modules remain compatible with Ubuntu 22.04 and 24.04 targets.

For a manual build, obtain the amd64 Pritunl Client and Zabbix Agent 2 Debian packages on Ubuntu
using the helpers described above and pass their paths as `--pritunl-deb` and `--zabbix-agent2-deb`.
The helpers use isolated APT state and do not add repositories to the builder permanently.

Run the build from the repository root on Linux or macOS. Check that the AppImage version
matches `package.json`. Install the tools with apt on Ubuntu or Homebrew on macOS.

```bash
sudo apt-get install jq xorriso dosfstools mtools
# or: brew install xorriso dosfstools mtools dpkg coreutils openssl@3

version=$(jq -er .version package.json)
deploy/kiosk/build-autoinstall-iso.sh \
  --base-iso ubuntu-24.04.4-live-server-amd64.iso \
  --base-iso-sha256 e907d92eeec9df64163a7e454cbc8d7755e8ddc7ed42f99dbc80c40f1a138433 \
  --appimage gmib-x86_64.AppImage \
  --gmib-version "$version" \
  --pritunl-deb pritunl-client_amd64.deb \
  --zabbix-agent2-deb zabbix-agent2_1_7.4.14-1+ubuntu24.04_amd64.deb \
  --bootstrap-url https://app.nata-info.ru/api/vpn/enroll/gmib \
  --ssh-authorized-key id_ed25519.pub \
  --output "gmib-kiosk-${version}-ubuntu-24.04.4-amd64.iso"
```

The build verifies the Ubuntu ISO checksum and writes a `.sha256` file next to the ISO. Every embedded
payload file also has an entry in `/gmib-installer/SHA256SUMS` on the ISO.

### Building directly on app-server

For a slow upload link, build on app-server and reuse the verified Ubuntu ISO kept in
`/home/user/appliance-build/input`. The server script downloads only the approximately 150 MB
AppImage and verifies the asset digest returned by the GitHub API.

Keep at least 6 GiB free before starting: approximately 3.5 GiB for the new ISO and 2 GiB of reserve.
After the one-time setup, update the server clone and run
`deploy/kiosk/build-and-publish-on-server.sh`. It reads the version from `package.json`, downloads and
verifies the matching release AppImage, builds the ISO, publishes it locally, and checks HTTP Range.
Use `--replace-current` explicitly on a small disk; that mode unpublishes only the old GMIB kiosk
image when there is not enough room for both versions. Keep the cached Ubuntu ISO for subsequent
GMIB and GGS builds.

Normal public-CA HTTPS validation is used by default. `--bootstrap-tls-pin` can add a curl SPKI pin
when the endpoint has a deliberately stable TLS private key. Do not pin an ordinary rotating
Let's Encrypt key: an installer kept in storage would stop enrolling after certificate renewal.

## Installation

Starting with **5.8.3-patch4**, copy the ISO file to a Ventoy USB drive and select it in the
Ventoy menu. When booting a virtual ISO or when the installation device cannot be uniquely
identified, the installer skips customer SSH key import and retains the built-in administrator key.

To add customer SSH keys, write the ISO in raw/DD mode with Rufus or Etcher. After the raw
write, the same USB automatically exposes a 16 MiB FAT partition labeled `GMIB-SETUP` with
`authorized_keys`. Add customer public keys there before booting or installing. The customer private
keys stay on their laptop. An empty or comments-only file keeps the built-in administrator key. A bad,
malformed, or private key stops installation with an explicit error; correct the file and retry.
Password SSH login is disabled. The installer merges customer keys with built-in administrator key,
and reads keys only from this partition on the installation USB. It does not import USB keys on an
already installed OS. Prepared clones keep the reference machine's keys, because the importer does not
run again on cloned targets. No manual formatting or second USB is needed. Verify the ISO checksum
before writing; editing `authorized_keys` changes USB data, so its checksum will no longer match the
ISO checksum. Partition 3 has the GPT No Block IO attribute (bit 1), which prevents UEFI from
exposing it as a filesystem while keeping it available to the OS. The extra boot-menu entry
disappeared on the tested AMI firmware; reading the partition was verified on macOS and Linux.
Windows visibility and other firmware implementations have not been physically verified.

Starting with 5.8.3-patch6 the local console asks for confirmation before partitioning.
Use Up/Down and Enter to select a disk. The largest appears first. If only one disk qualifies,
the installer goes straight to confirmation. **Installation erases the entire selected disk.**
Check its model, capacity and serial number. Cancel is selected by default. Press Right and Enter
to install. Backspace returns to the list. Esc cancels. After cancellation, press F5 to retry
or use the power button to shut down. Older images can erase a disk without confirmation.

The menu lists detected internal SATA, PCIe NVMe and eMMC disks (eMMC requires boot0 and boot1).
USB, SD cards, virtual devices and the physical disks backing the installer, including Ventoy,
are excluded. Missing targets, console errors or disk changes during selection stop partitioning.
Back up data and disconnect unnecessary drives, especially external eSATA drives.
As of patch6, `--target-disk`, `--target-model` and `--target-serial` narrow the eligible list
and still require local confirmation.

The installer powers the computer off when complete. Remove the USB drive, power it on, select option 1,
and enter a one-time enrollment code. After the VPN connects, the machine reboots and
starts the GMIB kiosk automatically.

Use `sudo gmib-zabbix-configure status` for sanitized monitoring state or
`sudo gmib-zabbix-configure disable` to stop, mask, and remove its managed credentials. Feed an
updated JSON object through stdin or a root-only file; never put a PSK on the command line.

## Publishing

Publish the versioned ISO and its checksum to app-server with:

```bash
version=$(jq -er .version package.json)
deploy/kiosk/publish-image.sh \
  --iso "gmib-kiosk-${version}-ubuntu-24.04.4-amd64.iso"
```

The public catalog is `https://app.nata-info.ru/gmib/kiosk`. The publisher validates the checksum,
uploads atomically, and refuses an upload that would leave less than 2 GiB free on the server. It
removes superseded files only after the new image and manifest have been published successfully.
App-server discovers manifests and streams versioned files at request time, so publishing another
image does not require rebuilding or restarting the application.

When images are built on app-server to avoid a slow multi-gigabyte upload, keep the verified official
Ubuntu ISO in a private build directory. It can be reused for later GMIB and GGS builds; only replace
it when the chosen Ubuntu release changes, and always retain its expected SHA-256 check.

## Enrollment timezone and image revisions

Issue codes with `npm run enrollment:create -- gmib 1 60 --organization <ORG_ID> --timezone Asia/Yekaterinburg`.
The IANA timezone defaults to `Europe/Moscow`. Provisioning applies it before committing completion
and starting GMIB; failures retain the selected zone and imported profile for retry. Older JSON
responses without `timezone`, raw VPN responses, and pre-existing pending profiles use Moscow.
Already provisioned kiosks are not changed by issuing a new code.

Both builders default to `gmib-kiosk-<version>-ubuntu-24.04.4-amd64.iso`.
For a rebuild of the same version, pass `--image-revision patch1` to add `-patch1` before
`-ubuntu`. The server script forwards the revision to the publisher automatically.
For manual builds, include the suffix in the filename and pass the same option to both
the builder and `publish-image.sh`. The manifest and `/etc/gmib/image-release` record the
revision separately from the GMIB version. The 5.8.3 Ventoy fix explicitly uses revision `patch4`.

Since version 5.6.7, supervised updates avoid launching a second AppImage. The kiosk service
restarts the session with its full arguments and cleans up child processes.

The `--ssh-authorized-key` file must contain exactly one unique administrator public key.
All customer keys are supplied through `authorized_keys` on GMIB-SETUP. Blank/comment lines are ignored, duplicates removed,
and each key validated with `ssh-keygen`; comments are not embedded. Private keys and
`authorized_keys` options are rejected. Use `--keep-existing` when publishing to retain
previous ISO versions; it cannot be combined with `--replace-current`.

## Image verification

Verify GPT, the FAT partition and multiple-key writes on a temporary partition copy, without
changing the built ISO:

```sh
python3 deploy/kiosk/tests/test-installer-ssh-keys.py
python3 deploy/kiosk/tests/test-iso-padding.py
python3 deploy/kiosk/tests/verify-setup-partition.py /path/to/image.iso
```

The final check requires `sfdisk` (util-linux), `mcopy` (mtools), and `ssh-keygen`.
