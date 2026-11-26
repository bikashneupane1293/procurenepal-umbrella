#!/bin/bash
# Task 18 check — tender documents (R2) + e-GP import. Uses the in-memory test DB only, never the live one.
set -e
cd "$(dirname "$0")"
echo "== API: type check"; (cd api && npx tsc --noEmit -p tsconfig.json)
echo "== API: unit tests"; (cd api && npm test 2>&1 | grep -E "^Tests:|^Test Suites:")
echo "== API: e2e (in-memory DB)"; (cd api && npm run test:e2e -- pricing access tenants erp projects bank bids qualification verification staff tender-requirements fuel today documents-egp 2>&1 | grep -E "^Tests:|^Test Suites:|FAIL")
echo "== Web: template check"; (cd web && npx ngc -p tsconfig.app.json --noEmit)
echo "== Web: unit tests"; (cd web && npx ng test --watch=false 2>&1 | grep -E "Test Files|Tests ")
echo "✅ Task 18 checks finished"
