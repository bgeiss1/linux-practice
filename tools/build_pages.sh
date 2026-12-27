#!/usr/bin/env bash
# Copies the student site into a folder for GitHub Pages. Leaves out the instructor
# dashboard (admin.html, js/admin.js, js/admin-core.js), the local server, the tests,
# the developer docs and the run scripts.
#   bash tools/build_pages.sh _site            (NOINDEX=1 asks search engines not to list it)
set -euo pipefail
out=${1:-_site}
cd "$(dirname "$0")/.."
rm -rf "$out" && mkdir -p "$out"

# the student entry point only, never admin.html
cp index.html "$out/"

# the engine and content the page loads at runtime
cp -R engine scenarios tutorials "$out/"

# styles, without the dashboard's own sheets or the classic theme's notes
mkdir -p "$out/css/classic"
cp css/brand.css css/app.css css/in-fold-lab.css css/theme-cyber.css "$out/css/"
cp css/classic/app.css "$out/css/classic/"

# brand artwork, if present
if [ -d img ]; then cp -R img "$out/"; fi

# every script except the dashboard's
mkdir -p "$out/js"
for f in js/*.js; do
  case "$f" in
    js/admin.js|js/admin-core.js) ;;
    *) cp "$f" "$out/js/" ;;
  esac
done

if [ "${NOINDEX:-}" = 1 ]; then
  perl -pi -e 's#<head>#<head>\n<meta name="robots" content="noindex, nofollow">#' "$out"/*.html
fi
touch "$out/.nojekyll"

# refuse to ship a build that still carries the dashboard
for bad in admin.html js/admin.js js/admin-core.js css/admin.css css/classic/admin.css; do
  if [ -e "$out/$bad" ]; then echo "build_pages: $bad leaked into $out" >&2; exit 1; fi
done
# and refuse one that is missing something the page needs
for need in index.html js/app.js js/host.js engine/shell.js scenarios/tracks.json css/brand.css css/app.css css/in-fold-lab.css; do
  if [ ! -e "$out/$need" ]; then echo "build_pages: $need missing from $out" >&2; exit 1; fi
done

echo "built $out: $(find "$out" -type f | wc -l | tr -d ' ') files, $(du -sh "$out" | cut -f1)"
