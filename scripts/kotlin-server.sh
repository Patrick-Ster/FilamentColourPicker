#!/usr/bin/env bash
# Start de Kotlin-testserver (de app-logica uit mobile/shared achter HTTP) op poort ${1:-8099}.
# Vooraf: classpath bouwen met Gradle (:shared:devClasspath), zie mobile/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
CP_FILE=mobile/shared/build/dev-classpath.txt
[ -f "$CP_FILE" ] || { echo "Eerst bouwen: (cd mobile && ./gradlew :shared:devClasspath)" >&2; exit 1; }
exec java -cp "$(cat "$CP_FILE")" nl.filamentwiel.dev.DevServer "${1:-8099}" "$PWD" "${2:-${TMPDIR:-/tmp}/fw-kotlin-data}"
