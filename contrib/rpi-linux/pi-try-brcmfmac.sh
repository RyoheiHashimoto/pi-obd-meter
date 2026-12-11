#!/bin/sh
# 車の Pi で 1 回だけ流す。必ず停車中に。SSH が切れても止まらないよう systemd-run で:
#
#   sudo systemd-run --unit=brcmfmac-try --collect \
#       /bin/sh /data/brcmfmac-test/pi-try-brcmfmac.sh /data/brcmfmac-test/brcmfmac.ko
#
# Wi-Fi が 1〜2 分切れる（Tailscale の SSH も切れる）。3 分ほど待ってから繋ぎ直し、
# /data/brcmfmac-test/<時刻>/RESULT.txt と run.log を見る。
#
# やること: 元の brcmfmac を外す → 渡された brcmfmac.ko を insmod → 存在しない BSSID に
# 接続させて失敗させる → dmesg を残す → 必ず元の brcmfmac に戻す（trap）。
# ディスクに書くのは /data/brcmfmac-test の下だけ。/lib/modules にも /boot にも、
# CAN（mcp251x）にも触らない。差し替えは RAM の上だけなので、戻らなかったときは
# エンジンを切ってかけ直せば元に戻る。
set -u

KO=${1:?使い方: pi-try-brcmfmac.sh <brcmfmac.ko>}
OUT=/data/brcmfmac-test/$(date +%Y%m%d-%H%M%S)
FAKE_BSSID=02:00:00:00:00:01 # ローカル管理アドレス。実在しない
mkdir -p "$OUT"
exec >"$OUT/run.log" 2>&1
log() { echo "$(date +%T) $*"; }

# --- 前提。外れたら何も変えずに終わる ---
[ "$(id -u)" = 0 ] || { log "root で動かすこと。中止"; exit 1; }
[ "$(findmnt -no FSTYPE /)" = overlay ] || { log "/ が overlay ではない。中止"; exit 1; }
speed=$(curl -s --max-time 3 http://localhost:9090/api/realtime |
	sed -n 's/.*"speed_kmh":\([0-9.]*\).*/\1/p')
[ "$speed" = 0 ] || { log "速度が 0 ではない（'$speed'）。停車中だけ。中止"; exit 1; }
want=$(modinfo -F vermagic brcmfmac)
got=$(modinfo -F vermagic "$KO")
[ "$want" = "$got" ] || { log "vermagic が違う（試す方: $got / 動いている方: $want）。中止"; exit 1; }
modinfo brcmfmac >"$OUT/modinfo-stock.txt"
modinfo "$KO" >"$OUT/modinfo-test.txt"
lsmod >"$OUT/lsmod-before.txt"
iw dev wlan0 link >"$OUT/link-before.txt" 2>&1
dmesg >"$OUT/dmesg-before.txt"

SSID=$(sed -n 's/^[[:space:]]*SSID: //p' "$OUT/link-before.txt")
FREQ=$(sed -n 's/^[[:space:]]*freq: \([0-9]*\).*/\1/p' "$OUT/link-before.txt")
[ -n "$SSID" ] || SSID=brcmfmac-test
[ -n "$FREQ" ] || FREQ=2412
NM=0
systemctl -q is-active NetworkManager && NM=1

VENDORS="brcmfmac_wcc brcmfmac_cyw brcmfmac_bca"

restore() {
	log "元に戻す"
	for m in $VENDORS; do rmmod "$m" 2>/dev/null; done
	rmmod brcmfmac 2>/dev/null
	modprobe brcmfmac
	sleep 30
	log "戻した後の srcversion: $(cat /sys/module/brcmfmac/srcversion 2>/dev/null)" \
		"（元: $(modinfo -F srcversion brcmfmac)）"
	iw dev wlan0 link >"$OUT/link-after.txt" 2>&1
	dmesg >"$OUT/dmesg-after.txt"
	log "おわり"
}
trap restore EXIT
trap 'exit 1' INT TERM HUP

# --- 差し替え ---
log "差し替える"
for m in $VENDORS; do rmmod "$m" 2>/dev/null; done
rmmod brcmfmac || { log "元の brcmfmac を外せない"; exit 1; }
insmod "$KO" || { log "insmod が断った"; exit 1; }
log "入れた。srcversion: $(cat /sys/module/brcmfmac/srcversion)"

i=0
while [ ! -e /sys/class/net/wlan0 ] && [ $i -lt 30 ]; do
	sleep 1
	i=$((i + 1))
done
[ -e /sys/class/net/wlan0 ] || { log "wlan0 が出てこない"; exit 1; }
sleep 3

# --- 失敗を 1 回起こす ---
[ $NM = 1 ] && nmcli device set wlan0 managed no
ip link set wlan0 up
iw dev wlan0 disconnect 2>/dev/null
sleep 2
log "存在しない BSSID に接続させる: freq $FREQ bssid $FAKE_BSSID"
iw dev wlan0 connect "$SSID" "$FREQ" "$FAKE_BSSID"
sleep 20
iw dev wlan0 disconnect 2>/dev/null
[ $NM = 1 ] && nmcli device set wlan0 managed yes

dmesg >"$OUT/dmesg-test.txt"
if grep 'connect failed: event' "$OUT/dmesg-test.txt" >"$OUT/RESULT.txt"; then
	log "出た: $(head -1 "$OUT/RESULT.txt")"
else
	echo "出なかった" >"$OUT/RESULT.txt"
	log "出なかった"
fi
