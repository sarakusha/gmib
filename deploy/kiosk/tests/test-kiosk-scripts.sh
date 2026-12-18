#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
KIOSK_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
python3 "$SCRIPT_DIR/test-installer-kiosk-staging.py"
bash "$SCRIPT_DIR/test-wait-for-drm.sh"
work_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT INT TERM

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_contains() {
  local file="$1" expected="$2"
  grep -Fqx -- "$expected" "$file" || fail "$file does not contain: $expected"
}

assert_not_contains() {
  local file="$1" unexpected="$2"
  ! grep -Fq -- "$unexpected" "$file" || fail "$file contains secret/unexpected text: $unexpected"
}

root="$work_dir/root"
stub_bin="$work_dir/bin"
stub_state="$work_dir/stub-state"
mkdir -p "$root" "$stub_bin" "$stub_state"
export GMIB_PROVISION_LOCK_DIR="$work_dir"
export GMIB_PROVISION_CLONE_STATE="$work_dir/clone-state.json"

cat >"$stub_bin/systemctl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$STUB_STATE/systemctl.log"
if [[ -e "$STUB_STATE/provision.log" ]]; then
  printf 'systemctl %s\n' "$*" >>"$STUB_STATE/provision.log"
fi
if [[ "$*" == "is-active --quiet zabbix-agent2.service" ]]; then
  [[ -f "$STUB_STATE/active" ]]
  exit
fi
if [[ -n "${STUB_FAIL_SYSTEMCTL_MATCH:-}" && "$*" == *"$STUB_FAIL_SYSTEMCTL_MATCH"* ]]; then
  exit 1
fi
case "$1" in
  show)
    printf 'ActiveState=inactive\nJob=\n'
    ;;
  enable)
    touch "$STUB_STATE/active"
    ;;
  disable)
    rm -f "$STUB_STATE/active"
    ;;
esac
EOF
cat >"$stub_bin/zabbix_agent2" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
config="${3:?missing -c config}"
cp "$config" "$STUB_STATE/validated.conf"
[[ -z "${STUB_FAIL_VALIDATE:-}" ]]
EOF
cat >"$stub_bin/getent" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == group && "$2" == zabbix ]]
EOF
cat >"$stub_bin/chown" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat >"$stub_bin/hostname" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' gmib-a1b2c3d4
EOF
chmod 0755 "$stub_bin"/*

export PATH="$stub_bin:$PATH"
export STUB_STATE="$stub_state"
export GMIB_ZABBIX_ROOT="$root"
export GMIB_ZABBIX_SYSTEMCTL="$stub_bin/systemctl"
export GMIB_ZABBIX_AGENT2="$stub_bin/zabbix_agent2"

valid_psk="$work_dir/valid-psk.json"
cat >"$valid_psk" <<'EOF'
{
  "enabled": true,
  "serverActive": "monitor.example:10051",
  "metadata": "gmib kiosk Москва",
  "tlsConnect": "psk",
  "pskIdentity": "gmib-a1b2c3d4",
  "psk": "0123456789abcdef0123456789abcdef"
}
EOF

"$KIOSK_DIR/gmib-zabbix-configure" apply "$valid_psk"
config="$root/etc/zabbix/zabbix_agent2.conf"
psk="$root/etc/zabbix/gmib-agent2.psk"
assert_contains "$config" 'ServerActive=monitor.example:10051'
assert_contains "$config" 'Hostname=gmib-a1b2c3d4'
assert_contains "$config" 'HostMetadata=gmib kiosk Москва'
assert_contains "$config" 'TLSConnect=psk'
assert_contains "$config" 'DenyKey=system.run[*]'
assert_contains "$config" 'TLSPSKFile=/etc/zabbix/gmib-agent2.psk'
! grep -Eq '^Server=' "$config" || fail 'passive Server directive enables TCP/10050'
psk_mode="$(stat -c %a "$psk" 2>/dev/null || stat -f %Lp "$psk")"
[[ "$psk_mode" == 640 ]] || fail 'PSK file mode is not 0640'
assert_contains "$psk" '0123456789abcdef0123456789abcdef'
status="$("$KIOSK_DIR/gmib-zabbix-configure" status)"
jq -e '.enabled and .service == "active" and .tlsConnect == "psk" and .pskConfigured' \
  <<<"$status" >/dev/null
[[ "$status" != *0123456789abcdef* ]] || fail 'status exposed the PSK'

# Invalid values must not replace a working configuration or leak their PSK.
cp "$config" "$work_dir/config.before"
invalid="$work_dir/invalid.json"
cat >"$invalid" <<'EOF'
{"enabled":true,"serverActive":"monitor.example\nInjected=1","metadata":"kiosk","tlsConnect":"psk","pskIdentity":"id","psk":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
EOF
invalid_output="$work_dir/invalid-output"
if "$KIOSK_DIR/gmib-zabbix-configure" apply "$invalid" >"$invalid_output" 2>&1; then
  fail 'newline injection was accepted'
fi
cmp -s "$config" "$work_dir/config.before" || fail 'invalid input replaced the live configuration'
assert_not_contains "$invalid_output" 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

# A validation failure cleans temporary configuration and PSK files.
export STUB_FAIL_VALIDATE=1
if "$KIOSK_DIR/gmib-zabbix-configure" apply "$valid_psk" >/dev/null 2>&1; then
  fail 'agent validation failure was ignored'
fi
unset STUB_FAIL_VALIDATE
if find "$root/etc/zabbix" -maxdepth 1 -name '.gmib-*' -print -quit | grep -q .; then
  fail 'validation failure left a temporary secret file'
fi

# Failure to stop/mask the service aborts before replacing the configuration.
export STUB_FAIL_SYSTEMCTL_MATCH='mask zabbix-agent2.service'
if "$KIOSK_DIR/gmib-zabbix-configure" apply "$valid_psk" >/dev/null 2>&1; then
  fail 'systemctl mask failure was ignored'
fi
unset STUB_FAIL_SYSTEMCTL_MATCH
cmp -s "$config" "$work_dir/config.before" || fail 'service-control failure replaced the configuration'

printf '%s\n' '{"enabled":false,"error":"configuration_unavailable"}' |
  "$KIOSK_DIR/gmib-zabbix-configure" apply -
[[ ! -e "$config" && ! -e "$psk" ]] || fail 'disabled response retained Zabbix credentials'
jq -e '.enabled == false and .service == "inactive"' \
  <<<"$("$KIOSK_DIR/gmib-zabbix-configure" status)" >/dev/null

# Exercise first-boot resume with a previously imported, now connected VPN
# profile. This verifies the crash-safe ordering without network or systemd.
cat >"$stub_bin/pritunl-client" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == list ]]; then
  printf '%s\n' '[{"id":"profile-1","connected":true}]'
fi
EOF
cat >"$stub_bin/gmib-zabbix-configure" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'zabbix %s\n' "$*" >>"$STUB_STATE/provision.log"
EOF
cat >"$stub_bin/timedatectl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  list-timezones) printf '%s\n' Europe/Moscow Asia/Yekaterinburg Etc/UTC UTC ;;
  set-timezone)
    printf 'timezone %s\n' "$2" >>"$STUB_STATE/provision.log"
    [[ "${STUB_FAIL_TIMEZONE:-0}" != 1 ]] || exit 1
    printf '%s\n' "$2" >"$STUB_STATE/timezone"
    ;;
  *) exit 2 ;;
esac
EOF
cat >"$stub_bin/hostnamectl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$2" >"$STUB_STATE/provision-hostname"
printf 'hostnamectl %s\n' "$*" >>"$STUB_STATE/provision.log"
EOF
cat >"$stub_bin/hostname" <<'EOF'
#!/usr/bin/env bash
cat "$STUB_STATE/provision-hostname"
EOF
cat >"$stub_bin/clear" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat >"$stub_bin/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
cat >"$stub_bin/timeout" <<'EOF'
#!/usr/bin/env bash
[[ "${1:-}" != --foreground ]] || shift
shift
exec "$@"
EOF
chmod 0755 "$stub_bin"/*

provision_config="$work_dir/provision.conf"
printf '%s\n' "BOOTSTRAP_URL='https://enroll.example.test'" >"$provision_config"
machine_id_a="$work_dir/machine-id-a"
machine_id_b="$work_dir/machine-id-b"
printf '%s\n' 11111111111111111111111aaaaaaaaa >"$machine_id_a"
printf '%s\n' 22222222222222222222222aaaaaaaaa >"$machine_id_b"
cp "$machine_id_a" "$work_dir/machine-id-a.before"
cp "$machine_id_b" "$work_dir/machine-id-b.before"

# Reject uninitialized or corrupt installed IDs before changing the hostname
# or starting Pritunl. A missing machine ID must not fall back to shared DMI.
cat >"$stub_bin/curl" <<'EOF'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >>"$STUB_STATE/provision.log"
exit 1
EOF
chmod 0755 "$stub_bin/curl"
for bad_id in missing empty zero malformed; do
  bad_file="$work_dir/machine-id-$bad_id"
  case "$bad_id" in
    empty) : >"$bad_file" ;;
    zero) printf '%032d\n' 0 >"$bad_file" ;;
    malformed) printf '%s\n' '11111111111111111111111aaaaaaaaZ' >"$bad_file" ;;
  esac
  : >"$stub_state/provision.log"
  if GMIB_PROVISION_CONFIG="$provision_config" \
    GMIB_PROVISION_STATE_DIR="$work_dir/invalid-state-$bad_id" \
    GMIB_PROVISION_MACHINE_ID_FILE="$bad_file" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
    "$KIOSK_DIR/first-boot-provision.sh" </dev/null >"$work_dir/invalid-$bad_id.log" 2>&1; then
    fail "$bad_id machine ID was accepted"
  fi
  ! grep -v '^systemctl show ' "$stub_state/provision.log" | grep -q . || fail "$bad_id machine ID changed hostname or started a service"
done
provision_state="$work_dir/provision-state"
mkdir -m 0700 "$provision_state"
printf '%s\n' profile-1 >"$provision_state/profile-id"
printf '%s\n' '{"enabled":false}' >"$provision_state/zabbix.pending.json"
: >"$stub_state/provision.log"
GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$provision_state" \
  GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_a" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
  "$KIOSK_DIR/first-boot-provision.sh" >/dev/null
[[ -s "$provision_state/complete" ]] || fail 'resumed provisioning did not commit completion'
[[ ! -e "$provision_state/zabbix.pending.json" ]] || fail 'completed provisioning retained Zabbix response'
apply_line="$(grep -n '^zabbix apply ' "$stub_state/provision.log" | cut -d: -f1)"
enable_line="$(grep -n '^systemctl enable gmib-cage@tty1.service$' "$stub_state/provision.log" | cut -d: -f1)"
reboot_line="$(grep -n '^systemctl reboot$' "$stub_state/provision.log" | cut -d: -f1)"
[[ -n "$apply_line" && -n "$enable_line" && -n "$reboot_line" ]] || fail 'provision service ordering was not logged'
timezone_line="$(grep -n '^timezone Europe/Moscow$' "$stub_state/provision.log" | cut -d: -f1)"
[[ -n "$timezone_line" ]] || fail 'legacy resume did not apply default Moscow timezone'
((timezone_line < apply_line && apply_line < enable_line && enable_line < reboot_line)) || fail 'completion was not ordered after Zabbix and Cage setup'

# Simulate power loss after the completion marker but before secret cleanup.
# With no ConditionPathExists gate, the next run must clean and finish recovery.
recovery_state="$work_dir/recovery-state"
mkdir -m 0700 "$recovery_state"
printf '%s\n' profile-1 >"$recovery_state/complete"
printf '%s\n' '{"enabled":true,"psk":"must-not-survive"}' >"$recovery_state/zabbix.pending.json"
GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$recovery_state" \
  GMIB_PROVISION_MACHINE_ID_FILE="$work_dir/missing-completed-machine-id" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
  "$KIOSK_DIR/first-boot-provision.sh" >/dev/null
[[ ! -e "$recovery_state/zabbix.pending.json" ]] || fail 'completed recovery retained pending secret'
grep -Fqx 'enable gmib-cage@tty1.service' "$stub_state/systemctl.log" || fail 'recovery did not enable Cage'
grep -Fqx 'disable gmib-provision.service' "$stub_state/systemctl.log" || fail 'recovery did not disable itself'

# Exercise a fresh enrollment twice: a raw OpenVPN response must be wrapped in
# the one-file tar expected by Pritunl, while an existing safe tar must pass
# through byte-for-byte unchanged.
cat >"$stub_bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
output=""
while (($# > 0)); do
  case "$1" in
    --output)
      output="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
cat >"$STUB_STATE/request-body"
cp "$STUB_RESPONSE_FILE" "$output"
EOF
cat >"$stub_bin/pritunl-client" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  list)
    if [[ -f "$STUB_STATE/profile-added" ]]; then
      connected=false
      [[ ! -f "$STUB_STATE/profile-connected" ]] || connected=true
      printf '[{"id":"profile-new","name":"gmib test (main)","connected":%s}]\n' "$connected"
    else
      printf '%s\n' '[]'
    fi
    ;;
  add)
    [[ "${STUB_FAIL_IMPORT:-0}" != 1 ]] || exit 1
    cp "$2" "$STUB_STATE/imported-profile"
    touch "$STUB_STATE/profile-added"
    ;;
  start)
    touch "$STUB_STATE/profile-connected"
    ;;
  disable | stop | remove)
    ;;
  *)
    exit 2
    ;;
esac
EOF
chmod 0755 "$stub_bin/curl" "$stub_bin/pritunl-client"

run_enrollment_import() {
  local response="$1" state="$2" machine_id_file="$3"
  rm -f \
    "$stub_state/profile-added" \
    "$stub_state/profile-connected" \
    "$stub_state/imported-profile"
  mkdir -m 0700 "$state"
  printf '%s\n' TEST-CODE |
    STUB_RESPONSE_FILE="$response" \
      GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$state" \
      GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_file" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
      "$KIOSK_DIR/first-boot-provision.sh" >/dev/null
  [[ -s "$state/complete" ]] || fail 'fresh enrollment did not complete'
  [[ -s "$stub_state/imported-profile" ]] || fail 'fresh enrollment did not import a profile'
}

raw_profile="$work_dir/raw.ovpn"
cat >"$raw_profile" <<'EOF'
client
dev tun
remote vpn.example.test 1194 udp
<ca>
TEST-CA
</ca>
EOF
run_enrollment_import "$raw_profile" "$work_dir/raw-import-state" "$machine_id_a"
cp "$stub_state/request-body" "$work_dir/request-a"
jq -e --arg id 11111111111111111111111aaaaaaaaa \
  --arg host "gmib-$(printf %s 11111111111111111111111aaaaaaaaa | sha256sum | cut -c1-12)" \
  '.device_id == $id and .hostname == $host' "$work_dir/request-a" >/dev/null ||
  fail 'enrollment request did not use the installed machine ID and full-ID hostname hash'
mapfile -t wrapped_names < <(tar -tf "$stub_state/imported-profile")
[[ ${#wrapped_names[@]} -eq 1 && "${wrapped_names[0]}" == gmib.ovpn ]] ||
  fail 'raw OpenVPN profile was not wrapped as one safe gmib.ovpn tar member'
wrapped_extract="$work_dir/wrapped-extract"
mkdir "$wrapped_extract"
tar -xf "$stub_state/imported-profile" -C "$wrapped_extract"
cmp -s "$raw_profile" "$wrapped_extract/gmib.ovpn" || fail 'wrapped OpenVPN payload changed'

existing_tar_dir="$work_dir/existing-tar"
mkdir "$existing_tar_dir"
cp "$raw_profile" "$existing_tar_dir/main.ovpn"
printf '%s\n' 'secondary profile marker' >"$existing_tar_dir/secondary.ovpn"
existing_tar="$work_dir/existing-profile.tar"
tar --format=ustar -cf "$existing_tar" -C "$existing_tar_dir" main.ovpn secondary.ovpn
run_enrollment_import "$existing_tar" "$work_dir/tar-import-state" "$machine_id_a"
cmp -s "$work_dir/request-a" "$stub_state/request-body" ||
  fail 'same machine ID did not produce a stable enrollment request on retry'
cmp -s "$existing_tar" "$stub_state/imported-profile" ||
  fail 'existing safe Pritunl tar was rewritten before import'
run_enrollment_import "$raw_profile" "$work_dir/second-machine-state" "$machine_id_b"
jq -e --arg id 22222222222222222222222aaaaaaaaa \
  '.device_id == $id' "$stub_state/request-body" >/dev/null ||
  fail 'second installed machine ID was not used'
[[ "$(jq -r .hostname "$work_dir/request-a")" != \
   "$(jq -r .hostname "$stub_state/request-body")" ]] ||
  fail 'distinct machine IDs with the same tail produced the same hostname'
! grep -Fq '/sys/class/dmi/id/product_uuid' "$KIOSK_DIR/first-boot-provision.sh" ||
  fail 'provisioning still depends on the shared DMI product UUID'
cmp -s "$machine_id_a" "$work_dir/machine-id-a.before" ||
  fail 'provisioning modified the first installed machine ID'
cmp -s "$machine_id_b" "$work_dir/machine-id-b.before" ||
  fail 'provisioning modified the second installed machine ID'

# Negotiated responses persist and apply the selected IANA zone; older JSON
# responses without it retain the Moscow default. Rejected zones never import VPN.
encoded_profile="$(base64 <"$raw_profile" | tr -d '\n')"
for zone in Asia/Yekaterinburg Europe/Moscow UTC missing; do
  response="$work_dir/enrollment-${zone//\//-}.json"
  jq -n --arg profile "$encoded_profile" --arg zone "$zone" \
    '{version:1,vpnProfile:$profile,zabbix:{enabled:false}} + (if $zone == "missing" then {} else {timezone:$zone} end)' >"$response"
  : >"$stub_state/provision.log"
  state="$work_dir/timezone-${zone//\//-}"
  run_enrollment_import "$response" "$state" "$machine_id_a"
  expected_zone="$zone"
  [[ "$zone" != missing ]] || expected_zone=Europe/Moscow
  assert_contains "$stub_state/timezone" "$expected_zone"
  [[ ! -e "$state/timezone.pending" ]] || fail 'successful enrollment retained pending timezone'
done
for invalid_zone in '../etc/passwd' '--help' 'Mars/Olympus' ''; do
  response="$work_dir/invalid-timezone.json"
  jq -n --arg profile "$encoded_profile" --arg zone "$invalid_zone" \
    '{version:1,vpnProfile:$profile,timezone:$zone}' >"$response"
  state="$(mktemp -d "$work_dir/invalid-zone.XXXXXXXX")"
  rm -f "$stub_state/imported-profile" "$stub_state/profile-added"
  if printf '%s\n' TEST-CODE | STUB_RESPONSE_FILE="$response" \
    GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$state" \
    GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_a" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
    "$KIOSK_DIR/first-boot-provision.sh" >/dev/null 2>&1; then
    fail 'invalid timezone completed enrollment'
  fi
  [[ ! -e "$state/complete" && ! -e "$stub_state/imported-profile" ]] ||
    fail 'invalid timezone imported a VPN profile or committed completion'
done

# A failed timedatectl must retain the chosen zone and profile for a retry;
# recovery must not silently fall back to Moscow or request another code.
state="$work_dir/timezone-retry"
mkdir "$state"
printf '%s\n' profile-new >"$state/profile-id"
printf '%s\n' Asia/Yekaterinburg >"$state/timezone.pending"
touch "$stub_state/profile-added" "$stub_state/profile-connected"
: >"$stub_state/provision.log"
if STUB_FAIL_TIMEZONE=1 GMIB_PROVISION_CONFIG="$provision_config" \
  GMIB_PROVISION_STATE_DIR="$state" GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_a" \
  GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' "$KIOSK_DIR/first-boot-provision.sh" </dev/null >/dev/null 2>&1; then
  fail 'failed timezone setting completed enrollment'
fi
[[ -s "$state/profile-id" && -s "$state/timezone.pending" && ! -e "$state/complete" ]] ||
  fail 'timezone failure lost recovery state or marked complete'
! grep -q 'systemctl enable gmib-cage' "$stub_state/provision.log" || fail 'timezone failure enabled Cage'
# Failure to enable the kiosk must also preserve retry state.
if STUB_FAIL_SYSTEMCTL_MATCH='enable gmib-cage@tty1.service' \
  GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$state" \
  GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_a" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
  "$KIOSK_DIR/first-boot-provision.sh" </dev/null >/dev/null 2>&1; then
  fail 'failed service enable completed enrollment'
fi
[[ -s "$state/profile-id" && -s "$state/timezone.pending" && ! -e "$state/complete" ]] ||
  fail 'service enable failure lost recovery state or marked complete'
GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$state" \
  GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_a" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
  "$KIOSK_DIR/first-boot-provision.sh" </dev/null >/dev/null
assert_contains "$stub_state/timezone" Asia/Yekaterinburg
[[ -s "$state/complete" ]] || fail 'timezone retry did not complete'

# The automated path runs with redirected stdin/stdout and TERM absent. It must
# complete normally, or exit on the first failure without asking retry questions.
cat >"$stub_bin/systemd-run" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_STATE/scheduled-reboot"
[[ "${STUB_FAIL_REBOOT:-0}" != 1 ]]
EOF
chmod 0755 "$stub_bin/systemd-run"
export GMIB_CONFIGURE_NONINTERACTIVE=1
unset TERM
run_enrollment_import "$raw_profile" "$work_dir/automated-success" "$machine_id_a"
assert_contains "$stub_state/scheduled-reboot" '--quiet --on-active=5s /usr/bin/systemctl reboot'
for failure in invalid-zone invalid-profile import timezone resume reboot; do
  state="$(mktemp -d "$work_dir/automated-failure.XXXXXXXX")"
  response="$raw_profile"
  rm -f "$stub_state/profile-added" "$stub_state/profile-connected" "$stub_state/imported-profile"
  case "$failure" in
    invalid-zone) response="$work_dir/invalid-timezone.json" ;;
    invalid-profile) response="$provision_config" ;;
    import) export STUB_FAIL_IMPORT=1 ;;
    timezone) export STUB_FAIL_TIMEZONE=1 ;;
    reboot)
      export STUB_FAIL_REBOOT=1
      printf '%s\n' profile-new >"$state/profile-id"
      touch "$stub_state/profile-added" "$stub_state/profile-connected"
      rm -f "$stub_state/request-body"
      ;;
    resume)
      export STUB_FAIL_TIMEZONE=1
      printf '%s\n' profile-new >"$state/profile-id"
      touch "$stub_state/profile-added" "$stub_state/profile-connected"
      ;;
  esac
  log="$work_dir/automated-$failure.log"
  if printf '%s\n' TEST-CODE | STUB_RESPONSE_FILE="$response" \
    GMIB_PROVISION_CONFIG="$provision_config" GMIB_PROVISION_STATE_DIR="$state" \
    GMIB_PROVISION_MACHINE_ID_FILE="$machine_id_a" GMIB_PROVISION_MAC_ADDRESSES_JSON='[]' \
    timeout 10 "$KIOSK_DIR/first-boot-provision.sh" >"$log" 2>&1; then
    fail "automated $failure incorrectly succeeded"
  else
    result=$?
    [[ "$result" == 1 ]] || fail "automated $failure did not exit promptly with failure: $result"
  fi
  ! grep -Eq 'Enter|Код:|TEST-CODE' "$log" || fail "automated $failure prompted or leaked code"
  if [[ "$failure" == reboot ]]; then
    [[ -e "$state/complete" && ! -e "$stub_state/request-body" ]] || fail 'reboot failure lost completion or redeemed code again'
  else
    [[ ! -e "$state/complete" ]] || fail "automated $failure marked complete"
  fi
  unset STUB_FAIL_IMPORT STUB_FAIL_TIMEZONE STUB_FAIL_REBOOT
done
unset GMIB_CONFIGURE_NONINTERACTIVE

# Static integration checks cover service ordering, response negotiation, and
# both layers of Cyrillic tty support (UTF-8 decoding and console glyphs).
assert_contains "$KIOSK_DIR/gmib-provision.service" 'EnvironmentFile=-/etc/default/locale'
grep -Eq '^After=.*console-setup\.service' "$KIOSK_DIR/gmib-provision.service" ||
  fail 'first-boot tty starts before the Cyrillic console font is loaded'
grep -Eq '^After=.*systemd-modules-load\.service' "$KIOSK_DIR/gmib-provision.service" ||
  fail 'first-boot tty starts before early kernel modules are loaded'
assert_contains "$KIOSK_DIR/gmib-provision.service" 'ExecStartPre=-/usr/bin/udevadm settle --timeout=30'
assert_contains "$KIOSK_DIR/gmib-provision.service" 'ExecStartPre=/usr/bin/setupcon --force'
! grep -Fq 'ConditionPathExists=' "$KIOSK_DIR/gmib-provision.service" ||
  fail 'completion recovery is blocked by a systemd path condition'
grep -Fq "Accept: application/vnd.gmib.enrollment+json" "$KIOSK_DIR/first-boot-provision.sh" ||
  fail 'versioned enrollment Accept header is missing'
! grep -Fq -- '--arg code' "$KIOSK_DIR/first-boot-provision.sh" || fail 'enrollment code is exposed in argv'
grep -Fq 'CODESET="CyrSlav"' "$KIOSK_DIR/install-target.sh" || fail 'Cyrillic console font is missing'
grep -Fq 'update-locale LANG=ru_RU.UTF-8' "$KIOSK_DIR/install-target.sh" || fail 'UTF-8 locale is not selected'
grep -Fq 'systemctl mask zabbix-agent2.service' "$KIOSK_DIR/install-target.sh" ||
  fail 'Zabbix is not masked during installation'

echo 'kiosk script tests passed'
