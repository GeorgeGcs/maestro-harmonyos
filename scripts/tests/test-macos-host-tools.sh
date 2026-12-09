#!/usr/bin/env bash
set -euo pipefail

# Pass the original checkout spelling, even when the shell resolved /tmp to /private/tmp.
root="${1:-$PWD}"
cd "$root"
node "$root/scripts/export-run-evidence.mjs" --help | grep -F 'Usage: node scripts/export-run-evidence.mjs'
if node "$root/scripts/export-run-evidence.mjs"; then
  echo 'The exporter accepted missing inputs' >&2
  exit 1
fi

node --test --test-reporter=tap \
  examples/agent-client/test/client.test.mjs \
  examples/agent-client/test/recording-evidence.test.mjs \
  scripts/tests/test-maintenance-tools.mjs scripts/tests/test-windows-boot.mjs \
  scripts/tests/test-validation-preparation.mjs scripts/tests/test-recording-diagnostics.mjs \
  scripts/tests/test-export-run-evidence.mjs scripts/tests/test-ci-completion.mjs \
  scripts/tests/test-ci-collect-artifacts.mjs scripts/tests/test-agent-bundle.mjs
node --test --test-reporter=tap --test-name-pattern='physical path' scripts/tests/test-maintenance-release.mjs

cd "$root/packages/vscode"
npm ci --ignore-scripts --no-fund --no-audit
npm run compile
node --test --test-reporter=tap dist/test/flow-dependencies.test.js dist/test/syntax-location.test.js
