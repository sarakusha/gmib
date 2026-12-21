#!/usr/bin/env bash
# Only for ephemeral signing runners. The certificate is trusted for the duration of the job.
set -euo pipefail
: "${RUNNER_TEMP:?run on GitHub Actions}"
: "${MACOS_CODESIGN_CERTIFICATE_BASE64:?missing secret MACOS_CODESIGN_CERTIFICATE_BASE64}"
: "${MACOS_CODESIGN_CERTIFICATE_PASSWORD:?missing secret MACOS_CODESIGN_CERTIFICATE_PASSWORD}"
: "${GMIB_MAC_CODESIGN_IDENTITY:?missing macOS code signing identity}"

certificate_path="$RUNNER_TEMP/gmib-codesign.p12"
certificate_pem_path="$RUNNER_TEMP/gmib-codesign.pem"
keychain_path="$RUNNER_TEMP/gmib-signing.keychain-db"
keychain_password="$(openssl rand -base64 32)"

printf '%s' "$MACOS_CODESIGN_CERTIFICATE_BASE64" | base64 --decode > "$certificate_path"

security create-keychain -p "$keychain_password" "$keychain_path"
security set-keychain-settings -lut 21600 "$keychain_path"
security unlock-keychain -p "$keychain_password" "$keychain_path"
security list-keychains -d user -s "$keychain_path" $(security list-keychains -d user | tr -d '"')
security import "$certificate_path" -k "$keychain_path" -P "$MACOS_CODESIGN_CERTIFICATE_PASSWORD" -A
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain_path"
security find-certificate -c "$GMIB_MAC_CODESIGN_IDENTITY" -p "$keychain_path" > "$certificate_pem_path"
sudo security add-trusted-cert -d -r trustRoot -p codeSign \
  -k /Library/Keychains/System.keychain "$certificate_pem_path"

security find-identity -v -p codesigning "$keychain_path"
if ! security find-identity -v -p codesigning "$keychain_path" | grep -F "$GMIB_MAC_CODESIGN_IDENTITY"; then
  echo "Cannot find macOS code signing identity: $GMIB_MAC_CODESIGN_IDENTITY" >&2
  exit 1
fi

{
  printf '%s\n' "CSC_NAME=$GMIB_MAC_CODESIGN_IDENTITY"
  printf '%s\n' "GMIB_MAC_CODESIGN_IDENTITY=$GMIB_MAC_CODESIGN_IDENTITY"
} >> "$GITHUB_ENV"
