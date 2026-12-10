#!/usr/bin/env bash
set -euo pipefail

# Without <tag> the repository is only mirrored and forked, with no
# fluffy/<tag> branch: for a submodule's repository, whose commits the
# package's own gitlinks pin.
if [[ $# -lt 1 || $# -gt 2 || -z "$1" || ( $# -eq 2 && -z "$2" ) ]]; then
    echo "Usage: $0 <origin-repo-url> [<tag>]" >&2
    exit 1
fi

ORIGIN_URL="$1"
TAG="${2:-}"

# Derive repository name (e.g., https://github.com/gavinhoward/bc.git -> bc),
# unless REPO=<name> names it (https://github.com/gost-engine/engine is
# REPO=gost-engine, since "engine" alone says nothing).
REPO="${REPO:-$(basename "${ORIGIN_URL%/}" .git)}"
if [[ -z "$REPO" || "$REPO" == "." || "$REPO" == "/" ]]; then
    echo "Error: Could not derive repository name from URL: $ORIGIN_URL" >&2
    exit 1
fi

BASE_DIR="$HOME/Source/github.com/fluffy-linux"
MIRROR_DIR="$BASE_DIR/${REPO}.git"
WORK_DIR="$BASE_DIR/${REPO}"
FLUFFY_REPO="fluffy-linux/${REPO}"
FLUFFY_URL="https://github.com/${FLUFFY_REPO}.git"
FLUFFY_BRANCH="fluffy/${TAG}"

mkdir -p "$BASE_DIR"

# 1. Clone or update the bare mirror repo (fetching only heads and tags, skipping refs/pull/*)
if [[ -d "$MIRROR_DIR" ]]; then
    echo "==> Updating existing mirror repo at $MIRROR_DIR..."
    git -C "$MIRROR_DIR" remote set-url origin "$ORIGIN_URL"
    existing_refspecs="$(git -C "$MIRROR_DIR" config --get-all remote.origin.fetch || true)"
    if ! grep -qxF "^refs/pull/*" <<< "$existing_refspecs"; then
        git -C "$MIRROR_DIR" config --add remote.origin.fetch "^refs/pull/*"
    fi
    git -C "$MIRROR_DIR" remote update origin --prune
else
    echo "==> Cloning mirror repo from $ORIGIN_URL to $MIRROR_DIR..."
    git init --bare "$MIRROR_DIR"
    git -C "$MIRROR_DIR" remote add --mirror=fetch origin "$ORIGIN_URL"
    git -C "$MIRROR_DIR" config --add remote.origin.fetch "^refs/pull/*"
    git -C "$MIRROR_DIR" remote update origin --prune
fi

# 2. Verify the specified tag exists in the mirror repo
if [[ -n "$TAG" ]] && ! git -C "$MIRROR_DIR" show-ref --tags --verify --quiet "refs/tags/$TAG"; then
    echo "Error: Tag '$TAG' does not exist in $ORIGIN_URL" >&2
    exit 1
fi
[[ -z "$TAG" ]] || echo "==> Verified tag '$TAG' exists."

# 3. Check tag objects in refs/tags/* via git fsck / git mktag, recreate any malformed
#    tag objects, and add negative fetch refspecs so origin never overwrites them again.
echo "==> Checking tag objects in $MIRROR_DIR for malformed headers..."
FIXED_COUNT=0
while read -r sha ref; do
    [[ -z "$sha" || -z "$ref" ]] && continue
    obj_type="$(git -C "$MIRROR_DIR" cat-file -t "$sha" 2>/dev/null || true)"
    [[ "$obj_type" == "tag" ]] || continue

    if ! git -C "$MIRROR_DIR" cat-file tag "$sha" | git -C "$MIRROR_DIR" mktag >/dev/null 2>&1; then
        tag_name="${ref#refs/tags/}"

        msg="$(git -C "$MIRROR_DIR" cat-file -p "$sha" 2>/dev/null | sed '1,/^$/d' || true)"
        if [[ -z "${msg// /}" ]]; then
            msg="Recreated malformed tag ${tag_name}"
        fi

        echo "==> Recreating malformed tag '$tag_name' (was $sha)..."
        git -C "$MIRROR_DIR" tag "$tag_name" "${tag_name}^{}" -f -m "$msg"

        neg_refspec="^refs/tags/${tag_name}"
        existing_refspecs="$(git -C "$MIRROR_DIR" config --get-all remote.origin.fetch || true)"
        if ! grep -qxF "$neg_refspec" <<< "$existing_refspecs"; then
            echo "==> Adding negative refspec '$neg_refspec' to remote.origin.fetch..."
            git -C "$MIRROR_DIR" config --add remote.origin.fetch "$neg_refspec"
        fi

        FIXED_COUNT=$((FIXED_COUNT + 1))
    fi
done < <(git -C "$MIRROR_DIR" show-ref --tags || true)

if [[ "$FIXED_COUNT" -gt 0 ]]; then
    echo "==> Recreated $FIXED_COUNT malformed tag(s)."
else
    echo "==> No malformed tag objects found."
fi

# 4. The GitHub repository, its settings and its upstream property are
#    Terraform's (infra/terraform/github.tf, from repos.auto.tfvars.json,
#    as the fluffy-infra App, which may set the property; a user's token
#    can't), and pull requests are off by infra/scripts/no-pull-requests.
#    So the repository must exist before anything is pushed to it.
if ! gh repo view "$FLUFFY_REPO" >/dev/null 2>&1; then
    echo "Error: $FLUFFY_REPO doesn't exist: add $REPO to infra/terraform/repos.auto.tfvars.json" >&2
    echo "       (its upstream: $ORIGIN_URL), run infra/scripts/tf apply and" >&2
    echo "       infra/scripts/no-pull-requests, then run this again." >&2
    exit 1
fi

# 5. Add or update remote "fluffy" in the mirror repo
if git -C "$MIRROR_DIR" remote get-url fluffy >/dev/null 2>&1; then
    git -C "$MIRROR_DIR" remote set-url fluffy "$FLUFFY_URL"
else
    git -C "$MIRROR_DIR" remote add fluffy "$FLUFFY_URL"
fi

# 6. Push all branches and tags to "fluffy" remote
# Using explicit heads and tags refspecs avoids GitHub rejecting hidden refs (refs/pull/*)
# and prevents deleting existing fluffy/* branches on subsequent runs.
echo "==> Pushing mirror refs (heads and tags) to $FLUFFY_URL..."
git -C "$MIRROR_DIR" push fluffy "+refs/heads/*:refs/heads/*" "+refs/tags/*:refs/tags/*"

# 7. Clone or update the second non-bare repo referencing the on-disk mirror
if [[ -d "$WORK_DIR/.git" ]]; then
    echo "==> Working repository $WORK_DIR already exists; updating..."
    git -C "$WORK_DIR" remote set-url origin "$FLUFFY_URL"
    ALTERNATES_FILE="$WORK_DIR/.git/objects/info/alternates"
    mkdir -p "$(dirname "$ALTERNATES_FILE")"
    if ! grep -qxF "$MIRROR_DIR/objects" "$ALTERNATES_FILE" 2>/dev/null; then
        echo "$MIRROR_DIR/objects" >> "$ALTERNATES_FILE"
    fi
    git -C "$WORK_DIR" fetch origin --tags
else
    echo "==> Cloning working repository to $WORK_DIR (referencing $MIRROR_DIR)..."
    git clone --reference "$MIRROR_DIR" "$FLUFFY_URL" "$WORK_DIR"
fi

if [[ -z "$TAG" ]]; then
    echo "==> Done! $FLUFFY_REPO mirrors $ORIGIN_URL (no tag: no fluffy branch) at $WORK_DIR."
    exit 0
fi

# 8. Create/checkout branch fluffy/<tag> from tag and push with upstream tracking
if git -C "$WORK_DIR" show-ref --verify --quiet "refs/heads/$FLUFFY_BRANCH"; then
    echo "==> Branch '$FLUFFY_BRANCH' already exists locally; checking it out..."
    git -C "$WORK_DIR" checkout "$FLUFFY_BRANCH"
elif git -C "$WORK_DIR" show-ref --verify --quiet "refs/remotes/origin/$FLUFFY_BRANCH"; then
    echo "==> Branch '$FLUFFY_BRANCH' already exists on origin; checking it out..."
    git -C "$WORK_DIR" checkout -b "$FLUFFY_BRANCH" "refs/remotes/origin/$FLUFFY_BRANCH"
else
    echo "==> Creating branch '$FLUFFY_BRANCH' from tag '$TAG'..."
    git -C "$WORK_DIR" checkout -b "$FLUFFY_BRANCH" "refs/tags/$TAG"
fi

echo "==> Pushing '$FLUFFY_BRANCH' to origin..."
git -C "$WORK_DIR" push -u origin "$FLUFFY_BRANCH"

# 9. Set the default branch on GitHub to fluffy/<tag>
echo "==> Setting default branch of $FLUFFY_REPO to '$FLUFFY_BRANCH'..."
gh repo edit "$FLUFFY_REPO" --default-branch "$FLUFFY_BRANCH"

echo "==> Done! $FLUFFY_REPO is ready on branch '$FLUFFY_BRANCH' at $WORK_DIR."
