#!/bin/bash
# One command to refresh everything; safe to run from cron.
#   fetch (unattended: stops if a page doesn't load normally) -> parse -> auto-decide new
#   activity names -> apply City notices -> parse -> verify -> PDF -> web page -> commit + push.
# Publishes nothing unless verify passes.
# Usage: scripts/update.sh [--no-fetch] [--no-push] [--days 35]
# Exit codes: 0 ok, 3 page didn't load (run `npm run fetch` yourself), anything else = failed check.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"   # cron has a bare PATH
FETCH=1; PUSH=1; DAYS=35
while [ $# -gt 0 ]; do case "$1" in
  --no-fetch) FETCH=0;; --no-push) PUSH=0;; --days) DAYS="$2"; shift;; *) echo "unknown option $1"; exit 2;; esac; shift; done
FROM=$(node -e 'console.log(new Date().toLocaleDateString("en-CA",{timeZone:"America/Toronto"}))')
TO=$(node -e "const d=new Date('$FROM T12:00:00Z'.replace(' ',''));d.setUTCDate(d.getUTCDate()+$DAYS-1);console.log(d.toISOString().slice(0,10))")
echo "== update $FROM to $TO ($(date))"

[ $FETCH = 1 ] && node scripts/fetch.mjs --unattended --force
node scripts/parse.mjs || true                 # first pass only collects new names and notices
node scripts/autodecide.mjs
node scripts/accept.mjs                        # apply every suggested override (each still quote-checked by parse)
node scripts/parse.mjs                         # must be clean
node scripts/verify.mjs --from "$FROM" --to "$TO"
node scripts/render.mjs --from "$FROM" --to "$TO" --out schedule && cp out/schedule.pdf site/schedule.pdf
node scripts/web.mjs --from "$FROM"

git add -A
if git diff --cached --quiet; then echo "nothing changed"; exit 0; fi
git commit -q -m "Update $FROM: snapshot $(node -p 'require("./data/sessions.json").snapshot')"
if [ $PUSH = 1 ]; then git pull -q --rebase && git push -q; fi   # the daily GitHub job and your machine both push
echo "== done"
