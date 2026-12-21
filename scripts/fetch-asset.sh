# Verify both cached files and new downloads before unpacking.
fetch_asset() {
  local repo="$1" tag="$2" name="$3" hash="$4"
  if [ ! -f "$name" ]; then
    gh release download --clobber "$tag" --repo "$repo" --pattern "$name" --output "$name.part"
    printf "%s  %s\n" "$hash" "$name.part" | shasum -a 256 -c -
    mv "$name.part" "$name"
  fi
  printf "%s  %s\n" "$hash" "$name" | shasum -a 256 -c -
}
