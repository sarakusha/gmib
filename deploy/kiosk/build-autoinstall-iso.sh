#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"

BASE_ISO=""
BASE_ISO_SHA256=""
APPIMAGE=""
GMIB_VERSION=""
IMAGE_REVISION=""
PRITUNL_DEB=""
ZABBIX_AGENT2_DEB=""
BOOTSTRAP_URL=""
BOOTSTRAP_TLS_PIN=""
SSH_KEY_FILE=""
OUTPUT_ISO=""
TARGET_SELECTOR="largest"
TARGET_VALUE=""
ADMIN_USER="admin"
KIOSK_USER="gmib"
HOSTNAME="gmib-kiosk"

usage() {
  cat <<'EOF'
Usage: deploy/kiosk/build-autoinstall-iso.sh [options]

Required:
  --base-iso PATH             Ubuntu 24.04 live-server amd64 ISO.
  --base-iso-sha256 SHA256    Expected SHA-256 of the Ubuntu ISO.
  --appimage PATH             Release gmib x86_64 AppImage.
  --gmib-version VERSION      GMIB version embedded in the image name and metadata.
  --pritunl-deb PATH          Pinned amd64 pritunl-client Debian package.
  --zabbix-agent2-deb PATH    Pinned Zabbix Agent 2 7.4 Ubuntu 24.04 amd64 package.
  --bootstrap-url URL         HTTPS endpoint returning enrollment JSON, raw OVPN, or Pritunl tar.
  --ssh-authorized-key PATH   Exactly one built-in administrator public SSH key.
  --output PATH               Output ISO path.

Optional:
  --clone-image              Deprecated alias. All images support preparation for cloning.
  --image-revision LABEL      Optional installer revision (e.g. patch1). No suffix by default.
  --bootstrap-tls-pin PIN     curl public-key pin, formatted sha256//BASE64.
  --target-disk PATH          Select the installation disk by Linux device path.
  --target-model GLOB         Select the installation disk by udev model glob.
  --target-serial GLOB        Select the installation disk by udev serial glob.
  --admin-user USER           SSH administrator. Default: admin.
  --kiosk-user USER           Unprivileged GMIB account. Default: gmib.
  --hostname HOSTNAME         Temporary hostname. Default: gmib-kiosk.
  -h, --help                  Show this help.

By default, the installer selects the largest internal SATA, PCIe NVMe or eMMC
disk, excluding installation media. No match or tied largest disks abort installation.
Explicit target options override this policy. The installer erases the selected
disk without confirmation and powers off. Remove the USB drive before first boot.
After writing the ISO in raw/DD mode, put customer public SSH keys in
authorized_keys on the GMIB-SETUP partition of the same USB drive.
EOF
}

while (($# > 0)); do
  case "$1" in
    --base-iso)
      BASE_ISO="${2:-}"
      shift 2
      ;;
    --base-iso-sha256)
      BASE_ISO_SHA256="${2:-}"
      shift 2
      ;;
    --appimage)
      APPIMAGE="${2:-}"
      shift 2
      ;;
    --clone-image)
      echo "Warning: --clone-image is deprecated. All GMIB kiosk images support preparation for cloning." >&2
      shift
      ;;
    --image-revision)
      IMAGE_REVISION="${2:-}"
      shift 2
      ;;
    --gmib-version)
      GMIB_VERSION="${2:-}"
      shift 2
      ;;
    --pritunl-deb)
      PRITUNL_DEB="${2:-}"
      shift 2
      ;;
    --zabbix-agent2-deb)
      ZABBIX_AGENT2_DEB="${2:-}"
      shift 2
      ;;
    --bootstrap-url)
      BOOTSTRAP_URL="${2:-}"
      shift 2
      ;;
    --bootstrap-tls-pin)
      BOOTSTRAP_TLS_PIN="${2:-}"
      shift 2
      ;;
    --ssh-authorized-key)
      SSH_KEY_FILE="${2:-}"
      shift 2
      ;;
    --output)
      OUTPUT_ISO="${2:-}"
      shift 2
      ;;
    --target-disk)
      if [[ "$TARGET_SELECTOR" != largest ]]; then
        echo "Use only one target disk selector." >&2
        exit 2
      fi
      TARGET_SELECTOR="path"
      TARGET_VALUE="${2:-}"
      shift 2
      ;;
    --target-model)
      if [[ "$TARGET_SELECTOR" != largest ]]; then
        echo "Use only one target disk selector." >&2
        exit 2
      fi
      TARGET_SELECTOR="model"
      TARGET_VALUE="${2:-}"
      shift 2
      ;;
    --target-serial)
      if [[ "$TARGET_SELECTOR" != largest ]]; then
        echo "Use only one target disk selector." >&2
        exit 2
      fi
      TARGET_SELECTOR="serial"
      TARGET_VALUE="${2:-}"
      shift 2
      ;;
    --admin-user)
      ADMIN_USER="${2:-}"
      shift 2
      ;;
    --kiosk-user)
      KIOSK_USER="${2:-}"
      shift 2
      ;;
    --hostname)
      HOSTNAME="${2:-}"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$IMAGE_REVISION" == clone* ]]; then
  echo "Clone revisions are reserved for legacy images. Use a revision such as patch1." >&2
  exit 1
fi

for command in awk dd dpkg-deb file mcopy mkfs.vfat python3 xorriso sha256sum openssl sed; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Missing required command: $command" >&2
    exit 1
  fi
done

for value_name in BASE_ISO BASE_ISO_SHA256 APPIMAGE GMIB_VERSION PRITUNL_DEB ZABBIX_AGENT2_DEB BOOTSTRAP_URL \
  SSH_KEY_FILE OUTPUT_ISO; do
  if [[ -z "${!value_name}" ]]; then
    echo "Missing required option for $value_name" >&2
    usage >&2
    exit 1
  fi
done
if [[ -n "$IMAGE_REVISION" && ! "$IMAGE_REVISION" =~ ^[a-z0-9]+([.-][a-z0-9]+)*$ ]]; then
  echo "--image-revision must be a lowercase label such as patch1." >&2
  exit 1
fi
if [[ ! "$GMIB_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
  echo "--gmib-version must be a semantic version such as 5.4.1." >&2
  exit 1
fi

for input_file in "$BASE_ISO" "$APPIMAGE" "$PRITUNL_DEB" "$ZABBIX_AGENT2_DEB" "$SSH_KEY_FILE"; do
  if [[ ! -f "$input_file" ]]; then
    echo "Input file does not exist: $input_file" >&2
    exit 1
  fi
done
if ! file "$APPIMAGE" | grep -Eq 'ELF 64-bit.*x86-64'; then
  echo "--appimage must be an x86_64 AppImage." >&2
  exit 1
fi
if [[ "$(dpkg-deb --field "$PRITUNL_DEB" Package)" != pritunl-client ]] ||
  [[ "$(dpkg-deb --field "$PRITUNL_DEB" Architecture)" != amd64 ]]; then
  echo "--pritunl-deb must be the amd64 pritunl-client package." >&2
  exit 1
fi
if [[ "$(dpkg-deb --field "$ZABBIX_AGENT2_DEB" Package)" != zabbix-agent2 ]] ||
  [[ "$(dpkg-deb --field "$ZABBIX_AGENT2_DEB" Architecture)" != amd64 ]] ||
  [[ ! "$(dpkg-deb --field "$ZABBIX_AGENT2_DEB" Version)" =~ ^1:7\.4\.[0-9]+-[0-9]+\+ubuntu24\.04$ ]]; then
  echo "--zabbix-agent2-deb must be an official Zabbix 7.4 Ubuntu 24.04 amd64 package." >&2
  exit 1
fi
if [[ -e "$OUTPUT_ISO" ]]; then
  echo "Output already exists: $OUTPUT_ISO" >&2
  exit 1
fi
if [[ ! "$BASE_ISO_SHA256" =~ ^[a-fA-F0-9]{64}$ ]]; then
  echo "--base-iso-sha256 must contain 64 hexadecimal characters." >&2
  exit 1
fi
if [[ "$BOOTSTRAP_URL" != https://* ]] || [[ "$BOOTSTRAP_URL" =~ [[:space:]\'] ]]; then
  echo "--bootstrap-url must be an HTTPS URL without whitespace or single quotes." >&2
  exit 1
fi
if [[ -n "$BOOTSTRAP_TLS_PIN" ]] &&
  { [[ "$BOOTSTRAP_TLS_PIN" != sha256//* ]] || [[ "$BOOTSTRAP_TLS_PIN" =~ [[:space:]\'] ]]; }; then
  echo "Invalid --bootstrap-tls-pin." >&2
  exit 1
fi
early_commands=""
case "$TARGET_SELECTOR" in
  largest)
    # Never leave a generic disk match if the early command is skipped.
    storage_match="        path: '/dev/gmib-no-target-selected'"
    early_commands='  early-commands:
    - [python3, /cdrom/gmib-installer/select-install-disk]'
    ;;
  path)
    if [[ ! "$TARGET_VALUE" =~ ^/dev/[a-zA-Z0-9._-]+$ ]]; then
      echo "Invalid --target-disk path." >&2
      exit 1
    fi
    storage_match="        path: '$TARGET_VALUE'"
    ;;
  model | serial)
    if [[ -z "$TARGET_VALUE" ]] || [[ "$TARGET_VALUE" =~ [[:space:]\'] ]]; then
      echo "The target $TARGET_SELECTOR glob must not contain whitespace or single quotes." >&2
      exit 1
    fi
    storage_match="        $TARGET_SELECTOR: '$TARGET_VALUE'"
    ;;
esac
if [[ ! "$ADMIN_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] ||
  [[ ! "$KIOSK_USER" =~ ^[a-z_][a-z0-9_-]*$ ]]; then
  echo "Invalid Linux user name." >&2
  exit 1
fi
if [[ ! "$HOSTNAME" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$ ]]; then
  echo "Invalid hostname." >&2
  exit 1
fi

actual_base_iso_sha256="$(sha256sum "$BASE_ISO" | awk '{print tolower($1)}')"
if [[ "$actual_base_iso_sha256" != "${BASE_ISO_SHA256,,}" ]]; then
  echo "Ubuntu ISO checksum mismatch." >&2
  exit 1
fi

ssh_keys="$(bash "$SCRIPT_DIR/read-ssh-public-keys.sh" "$SSH_KEY_FILE")"
if [[ "$ssh_keys" == *$'\n'* ]]; then
  echo 'Exactly one built-in SSH key is required; add customer keys through GMIB-SETUP/authorized_keys.' >&2
  exit 1
fi
ssh_authorized_keys="$(while IFS= read -r key; do printf "      - '%s'\n" "$key"; done <<<"$ssh_keys")"

work_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT INT TERM

xorriso -osirrox on -indev "$BASE_ISO" -extract /.disk/info "$work_dir/iso-info" >/dev/null 2>&1
if ! grep -Eq 'Ubuntu-Server 24\.04(\.[0-9]+)* LTS.*amd64' "$work_dir/iso-info"; then
  echo "The base image is not an Ubuntu Server 24.04 amd64 ISO." >&2
  exit 1
fi
ubuntu_version="$(sed -nE 's/^Ubuntu-Server ([0-9]+\.[0-9]+(\.[0-9]+)?) LTS.*$/\1/p' "$work_dir/iso-info")"
if [[ -z "$ubuntu_version" ]]; then
  echo "Could not determine the Ubuntu version from the base ISO." >&2
  exit 1
fi
expected_output_name="gmib-kiosk-${GMIB_VERSION}${IMAGE_REVISION:+-$IMAGE_REVISION}-ubuntu-${ubuntu_version}-amd64.iso"
if [[ "$(basename "$OUTPUT_ISO")" != "$expected_output_name" ]]; then
  echo "Output filename must be: $expected_output_name" >&2
  exit 1
fi

payload_dir="$work_dir/gmib-installer"
install -d -m 0755 "$payload_dir"
install -m 0755 "$APPIMAGE" "$payload_dir/gmib.AppImage"
install -m 0644 "$PRITUNL_DEB" "$payload_dir/pritunl-client.deb"
install -m 0644 "$ZABBIX_AGENT2_DEB" "$payload_dir/zabbix-agent2.deb"
install -m 0755 "$SCRIPT_DIR/first-boot-provision.sh" "$payload_dir/"
install -m 0755 "$SCRIPT_DIR/select-install-disk" "$payload_dir/"
install -m 0755 "$SCRIPT_DIR/import-installer-ssh-keys" "$SCRIPT_DIR/read-ssh-public-keys.sh" "$payload_dir/"
install -m 0755 "$SCRIPT_DIR/gmib-zabbix-configure" "$payload_dir/"
install -m 0644 "$SCRIPT_DIR/gmib-provision.service" "$payload_dir/"
install -m 0755 "$SCRIPT_DIR/install-target.sh" "$payload_dir/"
install -m 0755 "$REPO_ROOT/scripts/setup-linux-kiosk.sh" "$payload_dir/"
install -m 0755 "$REPO_ROOT/scripts/gmib-kiosk-launch.sh" "$payload_dir/"
install -m 0644 "$REPO_ROOT/scripts/gmib-hide-cursor.c" "$payload_dir/"

install -m 0755 "$SCRIPT_DIR/gmib-prepare-clone" "$SCRIPT_DIR/gmib-clone-personalize" \
  "$SCRIPT_DIR/gmib-configure" "$SCRIPT_DIR/gmib-kiosk-setup" "$payload_dir/"
install -m 0644 "$SCRIPT_DIR/gmib-clone-personalize.service" "$SCRIPT_DIR/gmib-clone-identity.conf" \
  "$SCRIPT_DIR/gmib-kiosk-setup.conf" "$payload_dir/"
printf "ADMIN_USER='%s'\n" "$ADMIN_USER" >"$payload_dir/setup.conf"
chmod 0644 "$payload_dir/setup.conf"
cat >"$payload_dir/clone.conf" <<EOF
CLONE_IMAGE=1
KIOSK_USER='$KIOSK_USER'
KIOSK_HOME='/home/$KIOSK_USER'
EOF
chmod 0644 "$payload_dir/clone.conf"

cat >"$payload_dir/image-release" <<EOF
GMIB_VERSION='$GMIB_VERSION'
IMAGE_REVISION='$IMAGE_REVISION'
UBUNTU_VERSION='$ubuntu_version'
IMAGE_NAME='$expected_output_name'
ARCHITECTURE='amd64'
CLONE_IMAGE='true'
SETUP_PARTITION_LABEL='GMIB-SETUP'
EOF
chmod 0644 "$payload_dir/image-release"

cat >"$payload_dir/provision.conf" <<EOF
BOOTSTRAP_URL='$BOOTSTRAP_URL'
BOOTSTRAP_TLS_PIN='$BOOTSTRAP_TLS_PIN'
EOF
chmod 0644 "$payload_dir/provision.conf"

random_password="$(openssl rand -base64 32)"
password_hash="$(openssl passwd -6 "$random_password")"
unset random_password

cat >"$work_dir/autoinstall.yaml" <<EOF
#cloud-config
autoinstall:
  version: 1
$early_commands
  source:
    id: ubuntu-server-minimal
  locale: ru_RU.UTF-8
  keyboard:
    layout: us
  network:
    version: 2
    ethernets:
      taurus-rndis:
        match:
          driver: rndis_host
        dhcp4: true
        link-local: [ipv4, ipv6]
        dhcp4-overrides:
          use-routes: false
          use-dns: false
        optional: true
      wired:
        match:
          name: "e*"
        dhcp4: true
        optional: true
  identity:
    hostname: '$HOSTNAME'
    username: '$ADMIN_USER'
    password: '$password_hash'
  ssh:
    install-server: true
    allow-pw: false
    authorized-keys:
$ssh_authorized_keys
  storage:
    layout:
      name: direct
      match:
$storage_match
  packages:
    - ca-certificates
    - curl
    - ffmpeg
    - jq
    - openssh-server
  late-commands:
    - mkdir -p /target/usr/local/libexec/gmib-installer
    - cp -a /cdrom/gmib-installer/. /target/usr/local/libexec/gmib-installer/
    - python3 /cdrom/gmib-installer/import-installer-ssh-keys --target /target --admin-user '$ADMIN_USER'
    - curtin in-target -- env GMIB_ADMIN_USER='$ADMIN_USER' GMIB_KIOSK_USER='$KIOSK_USER' /usr/local/libexec/gmib-installer/install-target.sh
  shutdown: poweroff
EOF

printf '%s\n' 'instance-id: gmib-kiosk-installer' >"$work_dir/meta-data"

xorriso -osirrox on -indev "$BASE_ISO" -extract /boot/grub/grub.cfg "$work_dir/grub.cfg" >/dev/null 2>&1
sed -E '/^[[:space:]]*linux[[:space:]]/ { /[[:space:]]autoinstall([[:space:]]|$)/! s/[[:space:]]---([[:space:]]*)$/ autoinstall ---\1/; }' \
  "$work_dir/grub.cfg" >"$work_dir/grub.cfg.patched"
mv "$work_dir/grub.cfg.patched" "$work_dir/grub.cfg"
if ! grep -Eq '^[[:space:]]*linux[[:space:]].*[[:space:]]autoinstall([[:space:]]|$)' "$work_dir/grub.cfg"; then
  echo "Could not add the autoinstall kernel argument to GRUB." >&2
  exit 1
fi

manifest="$payload_dir/SHA256SUMS"
(
  cd "$payload_dir"
  sha256sum \
    first-boot-provision.sh \
    select-install-disk \
    import-installer-ssh-keys \
    read-ssh-public-keys.sh \
    gmib-hide-cursor.c \
    gmib-kiosk-launch.sh \
    gmib-provision.service \
    gmib.AppImage \
    image-release \
    install-target.sh \
    pritunl-client.deb \
    provision.conf \
    setup-linux-kiosk.sh \
    gmib-zabbix-configure \
    zabbix-agent2.deb
  sha256sum clone.conf gmib-prepare-clone gmib-clone-personalize \
    gmib-clone-personalize.service gmib-clone-identity.conf \
    gmib-configure gmib-kiosk-setup gmib-kiosk-setup.conf setup.conf
) >"$manifest"

# A normal GPT data partition remains writable after a raw/DD USB write. Keep
# it separate from Ubuntu's EFI partition (2) and the read-only ISO filesystem.
# Do not add customer keys to the downloadable ISO: only the commented template
# is shipped, and each customer edits their own physical installation media.
dd if=/dev/zero of="$work_dir/setup.fat" bs=1048576 count=16 2>/dev/null
mkfs.vfat -F 16 -n GMIB-SETUP "$work_dir/setup.fat" >/dev/null
mcopy -i "$work_dir/setup.fat" "$SCRIPT_DIR/setup-authorized_keys" ::authorized_keys

xorriso \
  -indev "$BASE_ISO" \
  -outdev "$OUTPUT_ISO" \
  -map "$work_dir/autoinstall.yaml" /autoinstall.yaml \
  -map "$work_dir/meta-data" /meta-data \
  -map "$payload_dir" /gmib-installer \
  -map "$work_dir/grub.cfg" /boot/grub/grub.cfg \
  -volid GMIB_KIOSK_2404 \
  -boot_image any replay \
  -append_partition 3 0x0c "$work_dir/setup.fat" \
  -boot_image any appended_part_as=gpt \
  -padding 0

# Native xorriso may round the final output write up to a block boundary even
# with padding disabled. The ISO volume and both GPT copies must agree before
# removing that zero-only tail. The finalizer also sets No Block IO only on
# GMIB-SETUP, preventing an extra UEFI boot entry without hiding it from the OS.
python3 "$SCRIPT_DIR/trim-iso-padding.py" "$OUTPUT_ISO"

(
  cd "$(dirname "$OUTPUT_ISO")"
  sha256sum "$(basename "$OUTPUT_ISO")"
) >"$OUTPUT_ISO.sha256"
echo "Created $OUTPUT_ISO"
echo "Checksum: $OUTPUT_ISO.sha256"
