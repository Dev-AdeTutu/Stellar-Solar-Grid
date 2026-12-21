#!/usr/bin/env bash
# #892: Quarterly DR drill — backup, restore to a scratch dir, verify integrity, time it against RTO.
# #1351: Validate SQLite backup restore produces correct row counts.
set -euo pipefail
START=$(date +%s)
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
DR_TOLERANCE_PCT="${DR_TOLERANCE_PCT:-0}"
DRILL_LOG="$WORK/drill.log"
: > "$DRILL_LOG"

# --- Pre-backup snapshot: record row counts of live SQLite databases ---
SNAPSHOT_FILE="$WORK/pre_backup_counts.txt"
: > "$SNAPSHOT_FILE"
LIVE_DATA_DIR="${DATA_DIR:-$(cd "$(dirname "$0")/.." && pwd)/data}"
if [ -d "$LIVE_DATA_DIR" ]; then
  for db in "$LIVE_DATA_DIR"/*.db "$LIVE_DATA_DIR"/*.sqlite; do
    [ -f "$db" ] || continue
    count="$(sqlite3 "$db" 'SELECT COUNT(*) FROM meters;' 2>/dev/null || echo "")"
    if [ -n "$count" ]; then
      echo "$(basename "$db") $count" >> "$SNAPSHOT_FILE"
      echo "SNAPSHOT: $(basename "$db") meters=$count" >> "$DRILL_LOG"
    fi
  done
fi

# --- #1375: MQTT dead-letter queue snapshot (separate table, not `meters`) ---
DLQ_DB_NAME="mqtt-dlq.sqlite"
DLQ_EXPECTED=""
if [ -f "$LIVE_DATA_DIR/$DLQ_DB_NAME" ]; then
  DLQ_EXPECTED="$(sqlite3 "$LIVE_DATA_DIR/$DLQ_DB_NAME" 'SELECT COUNT(*) FROM mqtt_dlq;' 2>/dev/null || echo "")"
  echo "SNAPSHOT: $DLQ_DB_NAME mqtt_dlq=${DLQ_EXPECTED:-unreadable}" >> "$DRILL_LOG"
fi

# --- Backup ---
BACKUP_DIR="$WORK/backups" "$(dirname "$0")/backup.sh"
ARCHIVE="$(ls -t "$WORK"/backups/*.tar.gz | head -1)"

# --- Restore ---
RESTORE_START=$(date +%s)
DATA_DIR="$WORK/restore" "$(dirname "$0")/restore.sh" "$ARCHIVE"
RESTORE_ELAPSED=$(( $(date +%s) - RESTORE_START ))

# --- Integrity check ---
for db in "$WORK"/restore/*.db "$WORK"/restore/*.sqlite; do
  [ -f "$db" ] || continue
  [ "$(sqlite3 "$db" 'PRAGMA integrity_check;')" = "ok" ] || { echo "FAIL: $db corrupt"; exit 1; }
done

# --- #1351: Restore validation via better-sqlite3 row count comparison ---
RESTORE_VALIDATION_DIR="$WORK/restore_validation"
mkdir -p "$RESTORE_VALIDATION_DIR"
cp -a "$WORK"/restore/*.db "$WORK"/restore/*.sqlite "$RESTORE_VALIDATION_DIR"/ 2>/dev/null || true

RESTORE_VALIDATION_OK=1
for db in "$RESTORE_VALIDATION_DIR"/*.db "$RESTORE_VALIDATION_DIR"/*.sqlite; do
  [ -f "$db" ] || continue
  db_name="$(basename "$db")"
  expected="$(awk -v n="$db_name" '$1 == n { print $2 }' "$SNAPSHOT_FILE" | head -1)"
  if [ -z "$expected" ]; then
    echo "SKIP: no pre-backup snapshot for $db_name" >> "$DRILL_LOG"
    continue
  fi
  restored="$(node -e '
    const Database = require("better-sqlite3");
    const db = new Database(process.argv[1], { readonly: true });
    const row = db.prepare("SELECT COUNT(*) AS c FROM meters").get();
    db.close();
    process.stdout.write(String(row.c));
  ' "$db" 2>/dev/null || echo "")"
  if [ -z "$restored" ]; then
    echo "FAIL: could not read meters count from restored $db_name" >> "$DRILL_LOG"
    RESTORE_VALIDATION_OK=0
    continue
  fi
  echo "RESTORE: $db_name expected=$expected restored=$restored" >> "$DRILL_LOG"
  # Compute divergence percentage; fail if greater than DR_TOLERANCE_PCT
  if ! awk -v e="$expected" -v r="$restored" -v tol="$DR_TOLERANCE_PCT" '
    BEGIN {
      diff = (e > r) ? (e - r) : (r - e);
      pct = (e > 0) ? (diff / e) * 100 : (diff > 0 ? 100 : 0);
      if (pct > tol) { exit 1 }
      exit 0
    }'; then
    echo "FAIL: $db_name row count divergence exceeds DR_TOLERANCE_PCT=${DR_TOLERANCE_PCT}% (expected=$expected restored=$restored)" >> "$DRILL_LOG"
    RESTORE_VALIDATION_OK=0
  fi
done

# --- #1375: validate the MQTT DLQ restored with its rows ---
if [ -n "$DLQ_EXPECTED" ]; then
  DLQ_RESTORED="$(sqlite3 "$WORK/restore/$DLQ_DB_NAME" 'SELECT COUNT(*) FROM mqtt_dlq;' 2>/dev/null || echo "")"
  if [ -z "$DLQ_RESTORED" ]; then
    echo "FAIL: mqtt_dlq table missing from restored $DLQ_DB_NAME" >> "$DRILL_LOG"
    RESTORE_VALIDATION_OK=0
  elif [ "$DLQ_RESTORED" -lt "$DLQ_EXPECTED" ]; then
    echo "FAIL: mqtt_dlq rows lost in restore (expected>=$DLQ_EXPECTED restored=$DLQ_RESTORED)" >> "$DRILL_LOG"
    RESTORE_VALIDATION_OK=0
  else
    echo "RESTORE: $DLQ_DB_NAME mqtt_dlq expected=$DLQ_EXPECTED restored=$DLQ_RESTORED" >> "$DRILL_LOG"
  fi
fi

if [ "$RESTORE_VALIDATION_OK" -ne 1 ]; then
  cat "$DRILL_LOG"
  echo "FAIL: SQLite restore validation failed"
  exit 1
fi

ELAPSED=$(( $(date +%s) - START ))
[ "$ELAPSED" -lt 3600 ] || { echo "FAIL: RTO exceeded (${ELAPSED}s)"; exit 1; }
echo "DR drill PASSED in ${ELAPSED}s (restore time: ${RESTORE_ELAPSED}s) — record result in docs/DISASTER_RECOVERY.md"