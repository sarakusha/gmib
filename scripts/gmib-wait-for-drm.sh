#!/bin/bash
set -euo pipefail

# The firmware framebuffer can already own card0 while the PCI GPU is still
# probing. Prefer the boot display on hybrid machines and ignore 3D-only GPUs.
displays=()
for device in "${1:-/sys/bus/pci/devices}"/*; do
  [[ -r "$device/class" ]] || continue
  case "$(<"$device/class")" in
    0x0300* | 0x0380*) ;;
    *) continue ;;
  esac
  if [[ -r "$device/boot_vga" && $(<"$device/boot_vga") == 1 ]]; then
    displays=("$device")
    break
  fi
  displays+=("$device")
done

# Leave unsupported or ambiguous display configurations to Cage.
((${#displays[@]} == 1)) || exit 0
gpu=${displays[0]}
case "$(<"$gpu/vendor")" in
  0x8086 | 0x1002) ;;
  *) exit 0 ;;
esac
if driver=$(readlink "$gpu/driver"); then
  drivers=${driver##*/}
else
  # Resolve the kernel's PCI alias without loading a module ourselves.
  drivers=$(modprobe --resolve-alias "$(<"$gpu/modalias")") || exit 0
fi
grep -Eq '^(i915|xe|amdgpu)$' <<<"$drivers" || exit 0

# udev's 60-drm.rules creates both links for the same PCI function. Waiting on
# both excludes simpledrm and does not depend on a monitor being connected.
prefix=/dev/dri/by-path/pci-${gpu##*/}
echo "Waiting for DRM devices at $prefix"
exec udevadm wait --initialized=yes --timeout=30 "$prefix-card" "$prefix-render"
