#!/usr/bin/env bash
set -euo pipefail

helper="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/scripts/gmib-wait-for-drm.sh"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
pci="$root/devices"
mkdir "$pci"
export PATH="$root:$PATH"
cat >"$root/modprobe" <<'STUB'
#!/bin/bash
[[ "$*" == "--resolve-alias pci:mock" ]] || exit 1
echo i915
echo xe
STUB
cat >"$root/udevadm" <<'STUB'
#!/bin/bash
echo "$*" > "$LOG"
exit "${UDEV_EXIT:-0}"
STUB
chmod +x "$root/modprobe" "$root/udevadm"
export LOG="$root/udev.log"

check() {
  local id="${1:-}" status=0
  : > "$LOG"
  bash "$helper" "$pci" || status=$?
  [[ $status == "${UDEV_EXIT:-0}" ]]
  if [[ -z "$id" ]]; then
    [[ ! -s "$LOG" ]]
  else
    local path="/dev/dri/by-path/pci-$id"
    [[ $(<"$LOG") == "wait --initialized=yes --timeout=30 $path-card $path-render" ]]
  fi
}

check # No PCI display.
intel=0000:00:02.0
amd=0000:03:00.0
mkdir "$pci/$intel" "$pci/$amd"
echo 0x030000 > "$pci/$intel/class"
echo 0x8086 > "$pci/$intel/vendor"
echo pci:mock > "$pci/$intel/modalias"
echo 0x030200 > "$pci/$amd/class"
echo 0x1002 > "$pci/$amd/vendor"
ln -s ../../drivers/amdgpu "$pci/$amd/driver"
check "$intel" # Driver still probing, other GPU is 3D only.
UDEV_EXIT=1 check "$intel" # The timeout must fail ExecStartPre.
ln -s ../../drivers/xe "$pci/$intel/driver"
check "$intel"
echo 0x030000 > "$pci/$amd/class"
check # Ambiguous, no known boot adapter.
echo 1 > "$pci/$amd/boot_vga"
check "$amd"
ln -sf ../../drivers/radeon "$pci/$amd/driver"
check # Legacy driver.
echo 0x1af4 > "$pci/$amd/vendor"
check # Virtual display is primary, Intel GPU is secondary.
echo "kiosk DRM wait tests passed"
