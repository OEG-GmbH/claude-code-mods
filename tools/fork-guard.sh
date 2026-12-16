#!/bin/sh
# Checks that the fork patch of transcript-redactor survives every upstream merge:
# glab calls and curl bodies publish too, so their placeholders stay placeholders.
# Run from anywhere: sh tools/fork-guard.sh
set -eu

cd "$(dirname "$0")/.."

PLUGIN=plugins/transcript-redactor
HOOK=$PLUGIN/hooks/redact.ts
TESTS=$PLUGIN/tests/redact.test.ts

fail() {
  echo "fork-guard: $1" >&2
  exit 1
}

[ -f "$HOOK" ] || fail "$HOOK fehlt"
[ -f "$TESTS" ] || fail "$TESTS fehlt"

grep -q 'fork-patch' "$HOOK" ||
  fail "Marker fork-patch fehlt in redact.ts"
grep -qF '\bglab[ \t]+[a-z]' "$HOOK" ||
  fail "glab fehlt in PUBLISHES (redact.ts)"
grep -q '^const CURL_BODY = ' "$HOOK" ||
  fail "CURL_BODY fehlt in redact.ts"
grep -q 'publishesCommand(' "$HOOK" ||
  fail "publishesCommand( fehlt in redact.ts"
grep -q 'PUB1' "$TESTS" ||
  fail "Test PUB1 fehlt in redact.test.ts"
grep -q 'PUB2' "$TESTS" ||
  fail "Test PUB2 fehlt in redact.test.ts"

# the definition and a call: the patch is wired in, not only declared
grep -q '^const publishesCommand = ' "$HOOK" ||
  fail "Definition von publishesCommand fehlt in redact.ts"

# hardening-1: the four fixes (withhold an incompletely scanned result, judge a structured value by its field name,
# never report a call that ran as refused, scan floor) and the tests that pin them. Each marker is in the code
# and in the tests; a sync that merges them away fails here instead of passing quietly.
DETECT=$PLUGIN/hooks/detect.ts
grep -qF 'fork-patch(hardening-1, findings 1 and 3)' "$HOOK" ||
  fail "Marker fork-patch(hardening-1, findings 1 and 3) fehlt in redact.ts"
grep -qF 'fork-patch(hardening-1, finding 1)' "$HOOK" ||
  fail "Marker fork-patch(hardening-1, finding 1) fehlt in redact.ts"
grep -qF 'fork-patch(hardening-1, finding 2)' "$DETECT" ||
  fail "Marker fork-patch(hardening-1, finding 2) fehlt in detect.ts"
grep -qF 'fork-patch(hardening-1, finding 4)' "$DETECT" ||
  fail "Marker fork-patch(hardening-1, finding 4) fehlt in detect.ts"
grep -q '^const ranWithheld = ' "$HOOK" ||
  fail "ranWithheld fehlt in redact.ts"
grep -q 'ranWithheld(r, ' "$HOOK" ||
  fail "ranWithheld wird in redact.ts nicht aufgerufen"
# the walk hands the field name on, and the incomplete check comes before the "nothing hidden" return
grep -qF 'fn(value, field)' "$DETECT" ||
  fail "walk reicht den Feldnamen nicht an fn (detect.ts)"
awk '/if \(st\.incomplete\) return ranWithheld/ { a = NR } /if \(tags\.size === 0\) return r$/ { b = NR } END { exit !(a && b && a < b) }' "$HOOK" ||
  fail "st.incomplete wird in redact.ts nicht vor dem Treffer-Test geprueft"
grep -q '^export function scrubField(' "$DETECT" ||
  fail "scrubField fehlt in detect.ts"
grep -q 'scrubField(field, out, use)' "$HOOK" ||
  fail "scrubField ist in redact.ts nicht eingehaengt"
grep -q '^const MIN_SCANNABLE = 6$' "$DETECT" ||
  fail "MIN_SCANNABLE = 6 fehlt in detect.ts"
grep -q 'text.length < MIN_SCANNABLE' "$DETECT" ||
  fail "MIN_SCANNABLE wird in scrubSecrets nicht benutzt (detect.ts)"
for t in HARD1-F1 HARD1-F2 HARD1-F3 HARD1-F4 HARD1-G; do
  grep -q "$t" "$TESTS" ||
    fail "Test $t fehlt in redact.test.ts"
done

# figma-keys: the library keys of a Figma search answer stay readable, and nothing wider than that. The rule
# (tool, paths, format) is one file that only this fork has, so it is pinned as a whole: after a reviewed
# change, set the hash to the output of `git hash-object --no-filters <file>`. The rest is the wiring.
FIGMA=$PLUGIN/hooks/figma-keys.ts
[ -f "$FIGMA" ] || fail "$FIGMA fehlt"
[ "$(git hash-object --no-filters "$FIGMA")" = 0d730b2962367bc7b894366e9cd81bbcb325b355 ] ||
  fail "figma-keys.ts ist nicht der gepruefte Stand"
grep -qxF "import { figmaLibraryKeys } from './figma-keys.ts'" "$HOOK" ||
  fail "figmaLibraryKeys kommt in redact.ts nicht aus figma-keys.ts"
grep -qxF "    const keys = cfg.secrets && !r.isError ? figmaLibraryKeys(e.tool, r.result, (s) => guard(s, next)).filter((k) => !isHidden(k)) : []" "$HOOK" ||
  fail "figmaLibraryKeys ist in redact.ts nicht wie geprueft eingehaengt"
grep -qxF '    const use = keys.length === 0 ? cfg : { ...cfg, allow: new Set([...cfg.allow, ...keys]) }' "$HOOK" ||
  fail "die Ausnahme gilt in redact.ts nicht nur fuer ein Ergebnis"
[ "$(grep -cE 'cfg\.allow([^A-Za-z]|$)' "$HOOK")" = 1 ] ||
  fail "cfg.allow wird in redact.ts an einer weiteren Stelle benutzt"
grep -qF 's, name, use))' "$HOOK" ||
  fail "die Ausnahme erreicht den Scan in redact.ts nicht"
grep -qxF 'export const isHidden = (value: string): boolean => byValue.has(value)' "$DETECT" ||
  fail "isHidden in detect.ts ist geaendert"
[ "$(grep -cE "^ *test\(['\`]FIGMA-KEYS " "$TESTS")" -ge 12 ] ||
  fail "Tests FIGMA-KEYS fehlen in redact.test.ts"

# secret-box ships the same hook files: the patch must be in both copies, not only in the one checked above
for f in hooks/redact.ts hooks/detect.ts hooks/figma-keys.ts; do
  cmp -s "$PLUGIN/$f" "plugins/secret-box/$f" ||
    fail "plugins/secret-box/$f weicht von $PLUGIN/$f ab"
done

echo "fork-guard: Fork-Patch vorhanden"
