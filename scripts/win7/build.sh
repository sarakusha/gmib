#!/usr/bin/env bash
# Run from macOS with the same pnpm installation and local .env as a normal build.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -s) == Darwin ]] || { echo "Win7 cross-build requires macOS" >&2; exit 1; }
export GMIB_BUILD_PROFILE=win7
seven_zip=$(command -v 7z || command -v 7zz) || { echo "Install 7-Zip (7z or 7zz)" >&2; exit 1; }
mkdir -p dist/win7-cache
cd dist/win7-cache
fetch_asset() {
  local repo="$1" tag="$2" name="$3" hash="$4"
  if [ ! -f "$name" ]; then
    gh release download --clobber "$tag" --repo "$repo" --pattern "$name" --output "$name.part"
    printf "%s  %s\n" "$hash" "$name.part" | shasum -a 256 -c -
    mv "$name.part" "$name"
  fi
  printf "%s  %s\n" "$hash" "$name" | shasum -a 256 -c -
}
fetch_asset mstorsjo/llvm-mingw 20261215 llvm-mingw-20261215-ucrt-macos-universal.tar.xz b4351e7d29b9b0a706802a29e9006b0c617e06608d8d781d521d463c783bf46c
if [[ ! -x llvm-mingw-20261215-ucrt-macos-universal/bin/clang ]]; then
  tar -xf llvm-mingw-20261215-ucrt-macos-universal.tar.xz
fi
fetch_asset Alex313031/electron-legacy v44.12.2 electron-v44.12.2-win32-x64.zip b7d7d68fe43b3c1d88fd54e8c0dc2df5d4b4c8d08bcf66fefe9d7d27c819bda4
fetch_asset TryGhost/node-sqlite3 v6.0.1 sqlite3-v6.0.1-napi-v6-win32-x64.tar.gz e0bbbb6e43b45378e6d6e2c5cc096e61e4c8932dbc2d2c9c08b8e3aaa80c9adf
fetch_asset GyanD/codexffmpeg 9.1 ffmpeg-9.1-essentials_build.7z 835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c
tar -xzf sqlite3-v6.0.1-napi-v6-win32-x64.tar.gz build/Release/node_sqlite3.node
"$seven_zip" e -y -omedia ffmpeg-9.1-essentials_build.7z 'ffmpeg-9.1-essentials_build/bin/ffprobe.exe' \
  'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe' 'ffmpeg-9.1-essentials_build/LICENSE'
mv media/LICENSE media/LICENSE-FFmpeg.txt
cd ../..
bash scripts/win7/build-usb.sh
pnpm run build
node scripts/verify-production-artifacts.cjs packages/{main,preload,renderer}/dist-win7
pnpm exec electron-builder --config scripts/win7/builder.cjs --win --x64 --publish never

version=$(node -p "require('./package.json').version")
archive="gmib-$version-win7-x64.zip"
setup="gmib-setup-$version-win7-x64.exe"
cache="$PWD/dist/win7-cache"
cd dist/win7/win-unpacked
test -s winwrap.dll
test -s gmib.exe
test -s resources/ffmpeg.exe
test -s resources/ffprobe.exe
test ! -e resources/app-update.yml
cmp "$cache/usb/node.napi.node" resources/app.asar.unpacked/node_modules/usb/prebuilds/win32-x64/node.napi.node
cmp "$cache/build/Release/node_sqlite3.node" resources/app.asar.unpacked/node_modules/sqlite3/build/Release/node_sqlite3.node
cp ../../../scripts/win7/README.txt README.txt
# Always start with a fresh ZIP so obsolete bundle chunks cannot survive a rebuild.
tmp=$(mktemp -d "$cache/archive.XXXXXX")
"$seven_zip" a -tzip -mx=5 "$tmp/$archive" .
"$seven_zip" t "$tmp/$archive"
mv "$tmp/$archive" "../$archive"
rmdir "$tmp"
cd ..
shasum -a 256 "$archive" "$setup" | tee SHA256SUMS
