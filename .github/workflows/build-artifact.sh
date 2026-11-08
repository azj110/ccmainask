#!/usr/bin/env bash
# From a commit SHA to a Lambda ZIP with sha256. Linux only. Code only: no patient data,
# no AWS calls, no pushes. It exports the commit with `git archive`, so local edits can't leak in.
#
#   ./build-artifact.sh --sha <40-hex> --repo <git url or path> --out <dir> [--verify] [--expect-sha256 <hex>]
#
#   --verify          build twice from nothing and fail unless both ZIPs are byte-identical
#   --expect-sha256   fail unless the ZIP has this hash (use it to prove a rebuild matches)
#
# Output in --out:
#   aster-rest-uat-<sha7>.zip, .zip.sha256, and build-manifest.json (S3 key, CodeSha256, tool versions)
set -euo pipefail
export LC_ALL=C TZ=UTC
umask 022

NPM_REQUIRED=11.9.0
WORK=/tmp/aster-build # fixed path, so build output can't vary with the directory
SHA="" REPO="" OUT="" VERIFY=0 EXPECT=""

while [ $# -gt 0 ]; do
  case "$1" in
    --sha) SHA="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --expect-sha256) EXPECT="${2:-}"; shift 2 ;;
    --verify) VERIFY=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "FAILED: $*" >&2; exit 1; }
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || fail "--sha must be the full 40-character commit"
[ -n "$REPO" ] || fail "--repo is required"
[ -n "$OUT" ] || fail "--out is required"
[ -z "$EXPECT" ] || [[ "$EXPECT" =~ ^[a-f0-9]{64}$ ]] || fail "--expect-sha256 must be 64 hex characters"
[ "$(uname -s)" = "Linux" ] || fail "must run on Linux"
for tool in git node npm python3 tar sha256sum base64; do
  command -v "$tool" >/dev/null || fail "$tool is not installed"
done
[ "$(npm --version)" = "$NPM_REQUIRED" ] ||
  fail "npm $NPM_REQUIRED required, found $(npm --version). Run: npm install -g npm@$NPM_REQUIRED"

# The fetch runs from inside the mirror, so a relative repo path or bundle must become absolute.
if [ -e "$REPO" ]; then REPO="$(cd "$(dirname "$REPO")" && pwd)/$(basename "$REPO")"; fi
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
case "$OUT" in "$WORK"|"$WORK"/*) fail "--out must be outside $WORK" ;; esac

build_once() {
  local dest="$1" src="$WORK/src" mirror="$WORK/mirror.git"
  rm -rf "$WORK"
  mkdir -p "$src" "$dest"
  git init --quiet --bare "$mirror"
  git -C "$mirror" fetch --quiet "$REPO" "$SHA" ||
    git -C "$mirror" fetch --quiet "$REPO" '+refs/heads/*:refs/heads/*'
  [ "$(git -C "$mirror" rev-parse --verify "$SHA^{commit}")" = "$SHA" ] ||
    fail "commit $SHA is not available from $REPO"
  git -C "$mirror" archive --format=tar "$SHA" | tar -x -C "$src"

  # The Node version comes from the commit (.nvmrc), the same version CI uses.
  if [ -f "$src/.nvmrc" ] && [ "v$(tr -d ' \r\nv' <"$src/.nvmrc")" != "$(node --version)" ]; then
    fail "Node $(tr -d '\r\n' <"$src/.nvmrc") required by .nvmrc, found $(node --version)"
  fi

  (
    cd "$src"
    npm ci --no-audit --no-fund
    npm run build
    node scripts/deployment/package-rest-url.mjs "$dest"
  )
}

if [ "$VERIFY" = 1 ]; then
  build_once "$WORK-first"
  FIRST="$(sha256sum "$WORK-first/aster-rest-uat.zip" | cut -d' ' -f1)"
  build_once "$WORK-out"
  SECOND="$(sha256sum "$WORK-out/aster-rest-uat.zip" | cut -d' ' -f1)"
  [ "$FIRST" = "$SECOND" ] || fail "not reproducible: $FIRST then $SECOND"
  rm -rf "$WORK-first"
  echo "Reproducible: two clean builds gave $SECOND"
else
  build_once "$WORK-out"
fi

ZIP="$WORK-out/aster-rest-uat.zip"
ZIP_SHA="$(sha256sum "$ZIP" | cut -d' ' -f1)"
[ -z "$EXPECT" ] || [ "$EXPECT" = "$ZIP_SHA" ] || fail "hash $ZIP_SHA, expected $EXPECT"

# The ZIP is built from compiled code and dependencies only. Stop if anything else got in, if a
# required file is missing, or if Lambda would refuse its size. Prints whether it has the warm job.
# With --expect-sha256 the hash already proves what this ZIP is, and an old release lacks the new files.
WARM_HANDLER="$(EXPECT="$EXPECT" python3 - "$ZIP" <<'PY'
import json, os, re, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
infos = z.infolist()
names = {i.filename for i in infos}
bad = [n for n in names
       if re.search(r'(^|/)\.env|\.(csv|xlsx|pem|key)$|probe-out|relay/', n, re.I)
       and 'node_modules/' not in n]
if bad:
    sys.exit('FAILED: unexpected files in ZIP: ' + ', '.join(sorted(bad)[:10]))
need = ['apps/api/dist/nonclinical-rest-entry.js', 'apps/api/dist/octa/platform/scheduled-entry.js',
        'apps/api/dist/octa/data/late.js', 'apps/api/dist/web-assets.json']
missing = [n for n in need if n not in names]
if missing and not os.environ.get('EXPECT'):
    sys.exit('FAILED: missing from ZIP: ' + ', '.join(missing))
# The web files are packed inside web-assets.json, not stored as files.
assets = json.loads(z.read('apps/api/dist/web-assets.json'))
web = ['/assets/v21.html', '/octa/runtime.js', '/octa/octa-app.js', '/octa/octa-rules.js', '/octa/octa.css', '/octa/chart.js']
missing = [n for n in web if n not in assets]
if missing and not os.environ.get('EXPECT'):
    sys.exit('FAILED: missing web files: ' + ', '.join(missing))
unzipped = sum(i.file_size for i in infos)
if unzipped >= 250 * 1024 * 1024:
    sys.exit(f'FAILED: {unzipped} bytes unzipped, Lambda limit is 262144000')
warm = any(n.startswith('apps/api/dist/octa/') and n.endswith('.js')
           and b'octa_warm_finished' in z.read(n) for n in names)
print(f'ZIP check: {len(infos)} files, {unzipped} bytes unzipped, {len(assets)} web files, warm job {warm}', file=sys.stderr)
print('true' if warm else 'false')
PY
)"

SHORT="${SHA:0:7}"
cp "$ZIP" "$OUT/aster-rest-uat-$SHORT.zip"
(cd "$OUT" && sha256sum "aster-rest-uat-$SHORT.zip" >"aster-rest-uat-$SHORT.zip.sha256")
B64="$(python3 -c 'import base64,sys;print(base64.b64encode(bytes.fromhex(sys.argv[1])).decode())' "$ZIP_SHA")"

export SHA ZIP_SHA B64 SHORT WARM_HANDLER
python3 - "$OUT/build-manifest.json" <<'PY'
import json, os, platform, subprocess, sys, zlib
run = lambda *c: subprocess.check_output(c, text=True).strip()
e = os.environ
json.dump({
    "commit": e["SHA"],
    "zip": f"aster-rest-uat-{e['SHORT']}.zip",
    "zipSha256": e["ZIP_SHA"],
    "codeSha256Base64": e["B64"],
    "s3Key": f"first-url/{e['SHA']}/{e['ZIP_SHA']}.zip",
    # make-template turns the warm rule on only when this is true.
    "warmHandler": e["WARM_HANDLER"] == "true",
    "node": run("node", "--version"),
    "npm": run("npm", "--version"),
    "python": platform.python_version(),
    "zlib": zlib.ZLIB_RUNTIME_VERSION,
    "kernel": platform.platform(),
}, open(sys.argv[1], "w"), indent=2)
PY

rm -rf "$WORK" "$WORK-out"
echo "ZIP      $OUT/aster-rest-uat-$SHORT.zip"
echo "SHA256   $ZIP_SHA"
echo "S3 key   first-url/$SHA/$ZIP_SHA.zip"
