#!/bin/bash
# Reproduce: journald vacuum deletes the newest disposed journal file first
# when that file was renamed (*.journal~) while the clock was behind.
#
# journal_file_dispose() names the file after now(CLOCK_REALTIME) at rename
# time, and journal_directory_vacuum() orders *.journal~ files by that name
# alone (patch_realtime() can only move the key earlier, never later).
#
# Needs: journalctl, systemd-journal-remote. No root, no clock changes:
# the disposed names are written by hand, exactly as journal_file_dispose()
# would have written them.
#
# Exit status: 1 if the newest boot is deleted first (bug present), 0 if not.
set -euo pipefail

JOURNAL_REMOTE=${JOURNAL_REMOTE:-/usr/lib/systemd/systemd-journal-remote}
command -v journalctl >/dev/null || { echo "journalctl not found" >&2; exit 2; }
[ -x "$JOURNAL_REMOTE" ] || { echo "systemd-journal-remote not found at $JOURNAL_REMOTE" >&2; exit 2; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src"

now_us=$(( $(date +%s) * 1000000 ))
day_us=$(( 86400 * 1000000 ))
hex() { printf '%016x' "$1"; }
rand() { od -An -N8 -tx1 /dev/urandom | tr -d ' \n'; }

# Three boots, 3, 2 and 1 days ago. Each one ended in a power cut, so each
# file is disposed at the start of the next boot.
for i in 1 2 3; do
	t0=$(( now_us - (4 - i) * day_us ))
	boot=$(rand)$(rand)
	for n in $(seq 0 199); do
		printf '__REALTIME_TIMESTAMP=%d\n__MONOTONIC_TIMESTAMP=%d\n_BOOT_ID=%s\nMESSAGE=boot%d entry %d\nSYSLOG_IDENTIFIER=repro\n\n' \
			$(( t0 + n * 1000000 )) $(( (n + 5) * 1000000 )) "$boot" "$i" "$n"
	done > "$work/src/boot$i.export"
	"$JOURNAL_REMOTE" -o "$work/src/boot$i.journal" "$work/src/boot$i.export" >/dev/null 2>&1
done

setup() {
	rm -rf "$work/j" && mkdir "$work/j"
	# boot1, boot2: disposed while the clock was right (start of the next boot).
	cp "$work/src/boot1.journal" "$work/j/system@$(hex $(( now_us - 2 * day_us )))-$(rand).journal~"
	cp "$work/src/boot2.journal" "$work/j/system@$(hex $(( now_us - 1 * day_us )))-$(rand).journal~"
	# boot3: disposed while the clock was 90 days behind (no RTC, stale
	# /var/lib/systemd/timesync/clock, network not up yet).
	cp "$work/src/boot3.journal" "$work/j/system@$(hex $(( now_us - 90 * day_us )))-$(rand).journal~"
}

show() {
	for f in "$work"/j/*; do
		printf '  %-58s last entry: %s\n' "$(basename "$f")" \
			"$(journalctl --file "$f" -n1 -o short-iso -q | sed -E 's/ ([^ ]+ )?repro: / /')"
	done
}

echo "journalctl: $(journalctl --version | head -1)"
setup
echo "Before (each file holds one boot):"
show

status=0
for opt in --vacuum-files=2 --vacuum-time=30d; do
	setup
	echo
	echo "journalctl -D <dir> $opt"
	journalctl -D "$work/j" "$opt" 2>&1 | sed 's/^/  /'
	echo "Left:"
	show
	# grep -c reads all input: grep -q could exit early, and with pipefail
	# a SIGPIPE in journalctl would then read as "boot3 is gone".
	left=$(journalctl -D "$work/j" -q -o cat | grep -c '^boot3 ' || true)
	if [ "$left" -eq 0 ]; then
		echo "=> the newest boot (boot3) was deleted first"
		status=1
	else
		echo "=> the newest boot (boot3) was kept"
	fi
done
exit $status
