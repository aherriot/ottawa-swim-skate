#!/bin/bash
# One command to refresh everything; safe to run from cron.
#   pull (ottrec dataset; downloads only if it changed) -> parse -> apply City notices -> parse -> verify -> web page -> commit + push.
# Publishes nothing unless verify passes.
# --scrape reads the City's own pages instead, if ottrec stops working (opens Chrome).
# Usage: scripts/update.sh [--scrape] [--no-fetch] [--no-push] [--days 35]
# Exit codes: 0 ok, 3 couldn't get the data (ottrec unusable, or with --scrape a page didn't load), anything else = failed check.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"   # cron has a bare PATH
FETCH=1; SCRAPE=0; PUSH=1; DAYS=35
while [ $# -gt 0 ]; do case "$1" in
  --scrape) SCRAPE=1;; --no-fetch) FETCH=0;; --no-push) PUSH=0;; --days) DAYS="$2"; shift;; *) echo "unknown option $1"; exit 2;; esac; shift; done
FROM=$(node -e 'console.log(new Date().toLocaleDateString("en-CA",{timeZone:"America/Toronto"}))')
TO=$(node -e "const d=new Date('$FROM T12:00:00Z'.replace(' ',''));d.setUTCDate(d.getUTCDate()+$DAYS-1);console.log(d.toISOString().slice(0,10))")
echo "== update $FROM to $TO ($(date))"

if [ $FETCH = 1 ]; then
  if [ $SCRAPE = 1 ]; then node scripts/fetch.mjs --unattended --force; else node scripts/pull.mjs; fi
fi
[ $FETCH = 0 ] || node scripts/booking.mjs      # what the City's booking pages offer; keeps the last list if one can't be read
node scripts/parse.mjs || true                 # first pass only collects notices
node scripts/accept.mjs                        # apply every suggested override, drop ones whose notice is gone (each still quote-checked by parse)
node scripts/parse.mjs                         # must be clean
node scripts/verify.mjs --from "$FROM" --to "$TO"
node scripts/web.mjs --from "$FROM"

git add -A
if git diff --cached --quiet; then echo "nothing changed"; exit 0; fi
git commit -q -m "Update $FROM: snapshot $(node -p 'require("./data/sessions.json").snapshot')"
if [ $PUSH = 1 ]; then git pull -q --rebase && git push -q; fi   # the daily GitHub job and your machine both push
echo "== done"
