#!/usr/bin/env bash
# review_worktree.sh -- a code reviewer's own worktree of a pull request's head, with its own packages.
#
#   tools/review_worktree.sh take <commit> <tag> [hours]
#       takes the first free slot k, makes (or reuses) its worktree omp-<k>, detached at <commit> and cleaned of
#       everything the last review left, installs its packages, and prints:
#       slot=<k>, tree=<path>, packages=<installed | no package.json | no package-lock.json>
#   tools/review_worktree.sh release <slot> [tag]   (with a tag: only while the slot is still that tag's)
#   tools/review_worktree.sh list
#
# Run it from any checkout of the repository (Windows, Git Bash). The trees and slots are in the main checkout's
# git-ignored .run/: .run/review-trees/omp-<k> and .run/review-slots/omp-<k>. A slot is a folder made with mkdir, so one
# take gets it; its lease names the tag and an end ([hours], default 4), after which the slot is free again.
# tools/omp_watch.ps1 takes and releases its slots itself.
#
# Packages: `npm ci --ignore-scripts` on every take whose commit has a package-lock.json, never a link to another
# checkout's node_modules nor an earlier install, so what is there always matches the lock file under review. Without
# one, node_modules is an empty folder: it stops npm, which looks for the nearest package.json or node_modules
# upwards, from running the main checkout's scripts (the trees are inside it).

set -u
usage() { sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
fail() { echo "review_worktree: $*" >&2; exit 1; }

commonDir="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || { echo "review_worktree: not in a git checkout" >&2; exit 2; }
[[ "$(basename "$commonDir")" == .git ]] || fail "no main checkout beside $commonDir"
mainRepo="$(dirname "$commonDir")"
treeRoot="$mainRepo/.run/review-trees"
slotDir="$mainRepo/.run/review-slots"
maxSlots=8

lease_value() { sed -n "s/^$2=//p" "$1/lease" 2>/dev/null | head -1; }

# lease_ended <slot folder>: its end has passed (or it has no readable lease and is more than a minute old: a take
# that died between the mkdir and the write)
lease_ended() {
    local leaseEnd
    leaseEnd="$(lease_value "$1" until)"
    if [[ ! "$leaseEnd" =~ ^[0-9]+$ ]]; then [[ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]]; return; fi
    (( leaseEnd < $(date +%s) ))
}

write_lease() {
    local lock="$1" tag="$2" hours="$3"
    printf 'tag=%s\nuntil=%s\ntaken=%s\n' "$tag" "$(( $(date +%s) + hours * 3600 ))" "$(date '+%Y-%m-%d %H:%M:%S')" >"$lock/lease"
}

# take_slot <tag> <hours>: prints the slot taken
take_slot() {
    local tag="$1" hours="$2" slot lock stale seenEnd
    mkdir -p "$slotDir" || fail "can't make $slotDir"
    for ((slot = 1; slot <= maxSlots; slot++)); do
        lock="$slotDir/omp-$slot"
        if mkdir "$lock" 2>/dev/null; then write_lease "$lock" "$tag" "$hours"; echo "$slot"; return 0; fi
        lease_ended "$lock" || continue
        # an ended lease is moved aside (a rename: one take wins), then checked again: a take that renewed it between
        # the check and the move gets it back
        seenEnd="$(lease_value "$lock" until)"
        stale="$lock.ended.$$"
        mv "$lock" "$stale" 2>/dev/null || continue
        if [[ "$(lease_value "$stale" until)" != "$seenEnd" ]]; then mv "$stale" "$lock" 2>/dev/null; continue; fi
        rm -rf "$stale"
        if mkdir "$lock" 2>/dev/null; then write_lease "$lock" "$tag" "$hours"; echo "$slot"; return 0; fi
    done
    return 1
}

common_dir() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null | tr '[:upper:]' '[:lower:]'; }

# install_packages <tree>: prints what was done
install_packages() {
    local tree="$1" output
    if [[ -f "$tree/package.json" && -f "$tree/package-lock.json" ]]; then
        output="$(cd "$tree" && npm ci --ignore-scripts --no-audit --no-fund 2>&1)" || fail "npm ci failed in $tree: $(tail -n 5 <<<"$output" | tr '\n' ' ')"
        echo "installed"
        return
    fi
    mkdir -p "$tree/node_modules" || fail "can't make $tree/node_modules"
    if [[ -f "$tree/package.json" ]]; then echo "no package-lock.json"; else echo "no package.json"; fi
}

# prepare_tree <tree> <commit>: prints install_packages' answer
prepare_tree() {
    local tree="$1" commit="$2"
    if [[ -e "$tree/.git" ]]; then
        [[ "$(common_dir "$tree")" == "$(common_dir "$mainRepo")" ]] || fail "$tree is a worktree of another repository"
        git -C "$tree" checkout --quiet --force --detach "$commit" || fail "can't check out $commit in $tree"
        # everything the last review left goes, git-ignored files too: its review files, scratch, build and packages
        # (git removes a junction without following it)
        git -C "$tree" clean -ffdxq || fail "can't clean $tree (is a program still using it?)"
    elif [[ -e "$tree" ]]; then
        fail "$tree is there but isn't a worktree: move it away"
    else
        # --force: git still lists the tree when .run/ was deleted by hand
        git -C "$mainRepo" worktree add --quiet --force --detach "$tree" "$commit" >/dev/null || fail "can't add the worktree $tree"
    fi
    install_packages "$tree"
}

action="${1:-}"
case "$action" in
    take)
        commit="${2:-}" tag="${3:-}" hours="${4:-4}"
        [[ -n "$commit" && -n "$tag" && "$hours" =~ ^[0-9]+$ ]] || usage
        commitSha="$(git rev-parse --verify --quiet "$commit^{commit}")" || fail "no commit '$commit' here (fetch it first)"
        slot="$(take_slot "$tag" "$hours")" || fail "all $maxSlots slots are taken ($slotDir)"
        tree="$treeRoot/omp-$slot"
        if ! packages="$(prepare_tree "$tree" "$commitSha")"; then
            rm -rf "$slotDir/omp-$slot"
            exit 1
        fi
        echo "slot=$slot"
        echo "tree=$(cygpath -w "$tree")"
        echo "packages=$packages"
        ;;
    release)
        slot="${2:-}" tag="${3:-}"
        [[ "$slot" =~ ^[1-9]$ ]] || usage
        lock="$slotDir/omp-$slot"
        [[ -d "$lock" ]] || { echo "released (it was free)"; exit 0; }
        if [[ -n "$tag" && "$(lease_value "$lock" tag)" != "$tag" ]]; then echo "kept: omp-$slot is $(lease_value "$lock" tag)'s now"; exit 0; fi
        rm -rf "$lock" && echo "released"
        ;;
    list)
        for lock in "$slotDir"/omp-[1-9]; do
            [[ -d "$lock" ]] || continue
            state="taken"
            lease_ended "$lock" && state="ended"
            echo "$(basename "$lock") $state tag=$(lease_value "$lock" tag) until=$(date -d "@$(lease_value "$lock" until)" '+%Y-%m-%d %H:%M' 2>/dev/null)"
        done
        ;;
    *) usage ;;
esac
