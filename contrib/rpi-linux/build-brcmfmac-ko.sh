#!/bin/sh
# Mac mini で流す。車の Pi のカーネル（6.18.39+rpt-rpi-v8、RPi の apt パッケージ
# 6.18.39-1+rpt1）用の brcmfmac.ko を、Docker（colima）の arm64 Debian の中で作る。
# Mac には何も入れない。書くのは ~/brcmfmac-test の下だけ。
#
#   out/stock/    手を加えていないもの。srcversion が Pi の brcmfmac と同じなら、
#                 ソースが同じだと分かる（タグと apt パッケージの中身の突き合わせ）
#   out/patched/  バックポート（mainline 42aa76b3fd92）を当てたもの。これを Pi で試す
set -eu

W=${W:-$HOME/brcmfmac-test}
TAG=stable_20260724   # raspberrypi/linux で SUBLEVEL=39 になるタグ
COMMIT=18d0620530444e7669cc2f1c456dbdf52ec7165d   # RyoheiHashimoto/linux brcmfmac-connect-status
POOL=https://archive.raspberrypi.com/debian/pool/main/l/linux
VERRE='6\.18\.39-1\+rpt1'
HDR=/usr/src/linux-headers-6.18.39+rpt-rpi-v8
BRCM=drivers/net/wireless/broadcom/brcm80211

mkdir -p "$W/debs" "$W/out"
cd "$W"

# ソースは brcm80211 の下だけ取る
if [ ! -d src-stock/.git ]; then
	git clone -q --depth 1 --branch "$TAG" --filter=blob:none --sparse \
		https://github.com/raspberrypi/linux src-stock
	git -C src-stock sparse-checkout set "$BRCM"
fi
rm -rf src-patched
cp -R src-stock src-patched
curl -fsSL "https://github.com/RyoheiHashimoto/linux/commit/$COMMIT.patch" -o backport.patch
git -C src-patched apply "$W/backport.patch"

# 動いているカーネルと同じ版のヘッダ（Module.symvers と .config が入っている）
curl -fsSL "$POOL/" -o pool.html
for re in "linux-headers-6\.18\.39\+rpt-common-rpi_${VERRE}_all" \
	"linux-headers-6\.18\.39\+rpt-rpi-v8_${VERRE}_arm64" \
	"linux-base-6\.18\.39\+rpt-rpi-v8_${VERRE}_arm64" \
	"linux-kbuild-6\.18\.39\+rpt_${VERRE}_arm64"; do
	grep -oE "${re}\.deb" pool.html | sort -u | while read -r f; do
		[ -f "debs/$f" ] || curl -fsSL "$POOL/$f" -o "debs/$f"
	done
done
ls debs

# M=brcmfmac で外から作ると、親の brcm80211/Makefile の
# subdir-ccflags-$(CONFIG_BRCMDBG) += -DDEBUG が読まれない。同じものを KCFLAGS で渡す
docker run --rm --platform linux/arm64 -v "$W:/w" debian:trixie sh -euc "
	apt-get update -qq
	DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
		/w/debs/*.deb make gcc libc6-dev kmod >/dev/null
	kc=
	grep -q ^CONFIG_BRCMDBG=y $HDR/.config && kc=-DDEBUG
	for v in stock patched; do
		d=/w/src-\$v/$BRCM/brcmfmac
		make -s -C $HDR M=\$d KCFLAGS=\$kc -j2 modules
		mkdir -p /w/out/\$v
		cp \$d/brcmfmac.ko /w/out/\$v/
		modinfo /w/out/\$v/brcmfmac.ko > /w/out/\$v/modinfo.txt
	done
"

grep -E '^(vermagic|srcversion)' out/stock/modinfo.txt out/patched/modinfo.txt
strings out/patched/brcmfmac.ko | grep -c 'connect failed: event' || {
	echo "patched に新しい行の文字列が無い" >&2
	exit 1
}
