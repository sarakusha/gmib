#!/usr/bin/env bash
# Build the pinned node-usb sources for the packaged gmib.exe (Windows 7 x64).
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
usb="$root/node_modules/usb"
lib="$usb/libusb/libusb"
addon=$(node -p "require('path').dirname(require.resolve('node-addon-api', {paths:[require('fs').realpathSync('./node_modules/usb')]}))")
headers=$(node -p "require('path').resolve(require('path').dirname(process.execPath), '../include/node')")
test -f "$headers/node_api.h"
mkdir -p dist/win7-cache/usb
cd dist/win7-cache/usb
export PATH="$root/dist/win7-cache/llvm-mingw-20261215-ucrt-macos-universal/bin:$PATH"
target=x86_64-w64-mingw32
flags=(-O2 -D_WIN32_WINNT=0x0601 -DNDEBUG -I"$lib")

# libusb's MSVC config.h cannot be included by MinGW.
"$target-clang" "${flags[@]}" -Wno-pragma-pack -I"$usb/libusb_config" -I"$lib/os" \
  -DPLATFORM_WINDOWS=1 -DENABLE_LOGGING=1 -DDEFAULT_VISIBILITY= '-DPRINTF_FORMAT(a,b)=' \
  -c "$lib"/{core,descriptor,hotplug,io,strerror,sync}.c \
  "$lib"/os/{events_windows,threads_windows,windows_common,windows_usbdk,windows_winusb}.c

# node-usb's windows.cc imports CM_Register_Notification (Win8+). Its standard
# libusb backend reports no hotplug capability on Win7 and JS polls instead.
"$target-clang++" "${flags[@]}" -std=c++17 -Wno-deprecated-declarations -DNAPI_VERSION=8 -DWIN32_LEAN_AND_MEAN \
  -I"$headers" -I"$addon" -I"$usb/src" -c "$usb"/src/{node_usb,device,transfer,thread_name,hotplug/libusb}.cc

# Only Node-API symbols are needed from the host, no V8 or platform Node ABI.
{
  echo 'LIBRARY gmib.exe'
  echo EXPORTS
  "$target-nm" -u ./*.o | awk '/ U (__imp_)?napi_/ {sub(/^__imp_/, "", $NF); print $NF}' | sort -u
} > node.def
"$target-dlltool" -d node.def -l libnode.a
"$target-clang++" -shared -static -s -Wl,--no-insert-timestamp -o node.napi.node ./*.o libnode.a
