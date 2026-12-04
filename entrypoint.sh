#!/bin/sh
# Start als root alleen om de datamap klaar te zetten, daarna als PUID:PGID verder (standaard 1000:1000).
# Zo werkt een bind mount als /mnt/internemedia/filament-wiel:/data ook als Docker die map als root aanmaakt.
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR/photos" 2>/dev/null || true
  # Alleen aanpassen wat niet al van de juiste eigenaar is (snel bij veel foto's).
  if [ -n "$(find "$DATA_DIR" \( ! -user "$PUID" -o ! -group "$PGID" \) -print -quit)" ]; then
    chown -R "$PUID:$PGID" "$DATA_DIR" 2>/dev/null \
      || echo "WAARSCHUWING: kon de eigenaar van $DATA_DIR niet op $PUID:$PGID zetten (bv. NTFS/exFAT/NFS)." >&2
  fi
  if ! setpriv --reuid="$PUID" --regid="$PGID" --clear-groups test -w "$DATA_DIR" ; then
    echo "FOUT: $DATA_DIR is niet schrijfbaar voor gebruiker $PUID:$PGID." >&2
    echo "Los op met: sudo chown -R $PUID:$PGID <map op de host>, of zet PUID/PGID op de eigenaar van die map." >&2
    exit 1
  fi
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi

exec "$@"
