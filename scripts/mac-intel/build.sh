#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -s) == Darwin ]] || { echo "Mac Intel builds require macOS" >&2; exit 1; }
export GMIB_BUILD_PROFILE=mac-intel
mkdir -p dist/mac-intel-cache
cd dist/mac-intel-cache
source ../../scripts/fetch-asset.sh
fetch_asset TryGhost/node-sqlite3 v6.0.1 sqlite3-v6.0.1-napi-v6-darwin-x64.tar.gz 04c9e612a9fce5f62f1a779b44cb75f4d944c02dde615dbd8a1dff51569a2570
fetch_asset mifi/ffmpeg-build-script 9.1-1 ffmpeg-macos-X64 79552aecc401afdcae74edf20188afa5f7501b1e9b11d4c6d7ff42fcbd0b991a
fetch_asset mifi/ffmpeg-build-script 9.1-1 ffprobe-macos-X64 d06f36116a11b47c468a612615792cc95cd76671da85a124dbcb45d42f75ab3a
tar -xzf sqlite3-v6.0.1-napi-v6-darwin-x64.tar.gz build/Release/node_sqlite3.node
chmod +x ffmpeg-macos-X64 ffprobe-macos-X64
cd ../..
pnpm run build
node scripts/verify-production-artifacts.cjs packages/{main,preload,renderer}/dist-mac-intel
pnpm exec electron-builder --config scripts/mac-intel/builder.cjs --mac --x64 --publish never

version=$(node -p "require('./package.json').version")
cd dist/mac-intel
app=mac/gmib.app
resources="$app/Contents/Resources"
test ! -e "$resources/app-update.yml"
for binary in "$app/Contents/MacOS/gmib" "$resources/ffmpeg" "$resources/ffprobe" \
  "$resources"/app.asar.unpacked/node_modules/{sqlite3/build/Release/node_sqlite3.node,usb/prebuilds/darwin-x64+arm64/node.napi.node}; do
  lipo "$binary" -verify_arch x86_64
done
codesign --verify --deep --strict "$app"
identity="${GMIB_MAC_CODESIGN_IDENTITY:-${CSC_NAME:-gmib Self-Signed Code Signing}}"
codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx "Authority=$identity"
dmg="gmib-$version-mac-intel.dmg"
hdiutil verify "$dmg"
shasum -a 256 "$dmg" | tee SHA256SUMS
