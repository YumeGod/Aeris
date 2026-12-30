#!/usr/bin/env bash
# The tag job receives only the tested artifacts. No npm scripts run with the write token.
set -euo pipefail
fail() { echo "$*" >&2; exit 1; }
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == "refs/tags/v$VERSION" ]] || fail 'Expected a version tag push.'
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || fail 'Invalid version.'
tag="v$VERSION"
registry="ghcr.io/$(echo "$GITHUB_REPOSITORY" | tr '[:upper:]' '[:lower:]')"
image="$registry:$VERSION"
candidate="aeris-candidate:$GITHUB_SHA"
archive="aeris-$VERSION.tar.gz"

check_tag() {
  local current
  # Resolve the full ref, including annotated tags, to its commit rather than the tag object.
  current=$(gh api "repos/$GITHUB_REPOSITORY/commits/$GITHUB_REF" --jq '.sha')
  [[ $current == "$GITHUB_SHA" ]] || fail 'The remote tag no longer points to the tested commit.'
}
check_tag
# Include drafts so a failed attachment upload never replaces an existing release.
tags=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq '.[].tag_name')
if grep -Fxq "$tag" <<< "$tags"; then fail "Release or draft already exists for $tag."; fi

cd release
[[ -s $archive && -s SHA256SUMS && -s image.tar ]] || fail 'Incomplete release artifacts.'
checksum=$(sha256sum "$archive")
[[ $checksum == "$(cat SHA256SUMS)" ]] || fail 'Package checksum mismatch.'
docker load --input image.tar
revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$candidate")
[[ $revision == "$GITHUB_SHA" ]] || fail 'Image revision mismatch.'
image_version=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$candidate")
[[ $image_version == "$VERSION" ]] || fail 'Image version mismatch.'
printf '%s\n' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
trap 'docker logout ghcr.io >/dev/null' EXIT

# A retry after a failed Release may reuse the exact image, never overwrite another build.
if ! result=$(docker pull "$image" 2>&1); then
  case "$result" in
    *"manifest unknown"*|*"name unknown"*|*"$image: not found"*|*"$image not found"*) ;;
    *) fail "$result" ;;
  esac
  docker tag "$candidate" "$image"
  docker push "$image"
  docker pull "$image"
fi
tested=$(docker image inspect --format '{{.Id}}' "$candidate")
published=$(docker image inspect --format '{{.Id}}' "$image")
[[ $tested == "$published" ]] || fail "Different image already present for $tag."
ref=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
  grep -F "$registry@sha256:")
[[ $ref == "$registry@"* && ${ref#*@} =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Cannot identify the published digest.'

check_tag
flags=(--verify-tag --generate-notes)
if [[ $VERSION == *-* ]]; then flags+=(--prerelease --latest=false); fi
notes=$(cat <<EOF
**Docker · Linux x86-64**

~~~sh
docker pull $image
~~~

固定镜像版本可在站点环境文件中填写 \`AERIS_IMAGE=$ref\`。

**Node.js 24**　下载 \`$archive\` 和 \`SHA256SUMS\`，校验后解压。

[安装与校验]($GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/$tag/docs/release.md) · [升级与回滚]($GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/$tag/docs/deployment.md#升级与回滚)
EOF
)
gh release create "$tag" --repo "$GITHUB_REPOSITORY" --title "Aeris $tag" \
  "${flags[@]}" --notes "$notes" "$archive" SHA256SUMS
