#!/usr/bin/env bash
# Deploy openface.live from a staged export of a clean, committed site checkout.
# Never upload site/ itself: the export hides sections the source still contains.
set -euo pipefail
cd "$(dirname "$0")/.."
site=site

fail() { echo "deploy-site: $*" >&2; exit 1; }

[[ -e $site/.git ]] || fail "$site is not its own Git checkout"
prefix=$(git -C "$site" rev-parse --show-prefix) || fail "cannot read $site's Git checkout"
[[ -z $prefix ]] || fail "$site is inside another repository, not its own checkout"

check_clean() {
  local dirty
  dirty=$(git -C "$site" status --porcelain --untracked-files=all) || fail "cannot read $site's status"
  [[ -z $dirty ]] || fail "$site has uncommitted changes"
}
check_clean
rev=$(git -C "$site" rev-parse --verify HEAD) || fail "$site has no commit"

out=$(bun "$site/tests/stage-pages.mjs") || fail "staging failed"
out=$(printf '%s\n' "$out" | tail -n 1)
[[ -n $out && -d $out && -f $out/index.html && -f $out/_headers ]] || fail "staging did not produce an export"
# A real export is a separate folder with versioned assets and the guide's manifest.
[[ ! $out -ef $site ]] || fail "staging returned the checkout instead of an export"
hosted=("$out"/r/*/assets/hosted.js)
[[ -f $out/docs/faces/index.json && ${#hosted[@]} -eq 1 && -f ${hosted[0]} ]] || fail "staging output is not a versioned export"

# The checkout must not have changed while it was being staged.
check_clean
[[ $(git -C "$site" rev-parse --verify HEAD) == "$rev" ]] || fail "$site changed during staging"

echo "deploy-site: $rev from $out" >&2
wr pages deploy "$out" --project-name=openface --branch=main --commit-hash="$rev" --commit-dirty=false
