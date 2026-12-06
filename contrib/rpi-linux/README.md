# raspberrypi/linux — brcmfmac のバックポート（未送付）

mainline に入ったパッチ（`42aa76b3fd92`）を、Raspberry Pi のカーネル
`rpi-6.18.y` に入れてもらう PR。#38 で困っているのは Pi のユーザーなので、
ここに入ってはじめて届く。

## 確かめたこと (2026-12-05)

| 項目 | 結果 |
|---|---|
| mainline | `42aa76b3fd92` が torvalds/linux にある。コミッタ Johannes Berg、`Acked-by` Arend van Spriel。**どの rc から入ったかは未確認** |
| `rpi-6.18.y` | 入っていない（先頭 `c9052a63b`、2026-12-03 の `cfg80211.c` にこの行が無い） |
| 当たるか | 下の「出す前に」1 のコマンドそのままで `git am` が通る。75 行ずれるだけ |
| 前後の文脈 | 関数の引数 `e`、`ifp->drvr`、`bphy_err()` の定義（`debug.h`）が mainline と同じ |
| ビルド | **通った。** `bcm2711_defconfig`、`ARCH=arm64`、`W=1`（`-Wextra` が効いていることを `.cmd` で確認）、GCC 13.3 のクロス。`cfg80211.o` と brcmfmac の全オブジェクトで警告 0。パッチ無しでも警告 0 なので、増えた警告は無い。`.o` に `connect failed: event %u status %u reason %u` が入っていることも確認。**モジュールのリンク（`.ko`）まではしていない** |
| checkpatch | PR で自動で走るのと同じ設定（`.github/workflows/ci_checkpatch.conf`）で **0 errors, 0 warnings** |
| 実機 | **まだ**。下の「出す前に」2 |

## Raspberry Pi のカーネルの受け入れ方（2026-12-06、`rpi-6.18.y` の直近 2,567 コミットで調べた）

- **外の人の変更も入っている。** 2026-09 以降も、個人の gmail のアドレスの人の
  オーバーレイやドライバの変更を Phil Elwell が取り込んでいる。マージコミット
  は無く、PR は rebase して載せる流儀
- **上流のコミットを持ち込むときの書き方:** Raspberry Pi の人（Phil Elwell、
  popcornmix）の持ち込みは、上流の作者・件名・本文をそのまま残し、最後の
  trailer の直後に `(cherry picked from commit <sha>)` を 1 行足している。
  件名に `BACKPORT` などは付けない。下の手順はこれに合わせてある
- PR を出すと checkpatch が自動で走る（"Advisory" なので参考扱い）

## AI を使ったことについて

カーネルの `Documentation/process/generated-content.rst`（mainline）は、
道具に書かせた部分を**隠さず書く**ことを求めている。取り込まれた上流の
コミットには `Assisted-by:` の行が既に入っていて、バックポートでもそのまま
残る。PR の本文は下の英文を下書きとして、自分の言葉で直してから出す。

`rpi-6.18.y` の brcmfmac は今 Phil Elwell (pelwell) が盛んに直している
（作者日付で 2026-11-13〜11-23 に 8 本。外部 SAE 認証、SAE の RSNXE、
HT/VHT 能力など）。

## Pi のカーネルではログが間引かれない

`bcm2711_defconfig` は `CONFIG_BRCMDBG=y`。`bphy_err()` は

```c
if (IS_ENABLED(CONFIG_BRCMDBG) ||
    IS_ENABLED(CONFIG_BRCM_TRACING) ||
    net_ratelimit())
```

なので、**Pi では `net_ratelimit()` を通らず、失敗 1 回につき必ず 1 行出る。**
上流のコミットメッセージの「間引かれるので溢れない」は配布カーネル
（`CONFIG_BRCMDBG` なし）の話で、Pi には当てはまらない。PR の本文でこれを
先に書いておく。量は wpa_supplicant の再試行の間隔（約 7 秒、さらに自前で間を
空ける）で決まり、これまでで最悪の起動（2026-11-18）でも 48 回 = 48 行。

ついでに分かったこと: `CONFIG_BRCMDBG=y` だから、#38 の調査で
`debug=0x8400` を付けるとデバッグログが取れていた。

## 出す前に

1. **ビルドを確かめる。** — 2026-12-05 にクラウドで済んだ（上の表）。
   PR の直前に `rpi-6.18.y` が進んでいたら、同じ手順でもう一度やる。
   Mac の Docker（arm64）なら下のとおり。x86 の Linux なら
   `gcc-aarch64-linux-gnu` を入れて `CROSS_COMPILE=aarch64-linux-gnu-` を足す。

   パッチは mainline の実物を kernel.org から取る（ここに写しは置かない）。
   `git am` は 75 行のずれをそのまま吸収する。最後の行で、どのコミットから
   持ってきたかを `git cherry-pick -x` と同じ形で書き足す。

   ```bash
   git clone --depth=1 --branch rpi-6.18.y https://github.com/raspberrypi/linux
   cd linux
   curl -sSL 'https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/patch/?id=42aa76b3fd9278a8504dbfaf0a449993104d2a48' | git am
   git commit --amend -m "$(git log -1 --format=%B)
   (cherry picked from commit 42aa76b3fd9278a8504dbfaf0a449993104d2a48)"
   make ARCH=arm64 bcm2711_defconfig
   make ARCH=arm64 W=1 drivers/net/wireless/broadcom/brcm80211/brcmfmac/cfg80211.o
   ```

2. **（できれば）実機で 1 行出るのを見る。** 入れたモジュールで起動し、join に
   失敗したときに `connect failed: event 0 status 1 reason 0` のような行が
   出ることを確かめる。#38 の調査の記録どおりなら `SET_SSID`（イベント番号 0）と
   `status 1`(FAIL) になるはず。手間がかかるので、やらずに出すなら本文で
   「ビルドだけ確かめた」と正直に書く。

3. GitHub で raspberrypi/linux を fork → 1 で作ったコミットを枝に載せて
   fork へ push → `rpi-6.18.y` 宛てに PR。

## PR の本文（英文）

Title:

```
wifi: brcmfmac: log the firmware status when a connect fails
```

Body:

```markdown
Backport of mainline commit 42aa76b3fd92 ("wifi: brcmfmac: log the firmware
status when a connect fails") to rpi-6.18.y. It applies cleanly (a 75-line
offset, no other changes).

**Why it matters on Raspberry Pi.** RPi-Distro/firmware-nonfree#38 collects
Pi users who see

    CTRL-EVENT-ASSOC-REJECT bssid=00:00:00:00:00:00 status_code=16

brcmfmac reports every failed connect to cfg80211 as
WLAN_STATUS_AUTH_TIMEOUT (16), whatever the firmware said, so that line
carries no information about the cause. With this change the firmware's own
event, status and reason are logged on each failure, so people reporting in
#38 can include them without reloading brcmfmac with a debug mask.

**Log volume on Pi kernels.** bcm2711_defconfig sets CONFIG_BRCMDBG=y, and
bphy_err() skips net_ratelimit() when CONFIG_BRCMDBG is enabled. So, unlike
in a distribution kernel, this prints one line for every failed connect
attempt. The attempts are paced by wpa_supplicant (about 7 s apart here, plus
its own back-off): the worst boot I have recorded had 48 failures in
11 minutes, which would be 48 lines.

**Testing.** <ONE OF:>
- Build-tested on rpi-6.18.y (c9052a63b): brcmfmac objects with
  bcm2711_defconfig, ARCH=arm64, W=1, GCC 13.3, no new warnings.
- Run on a Pi 4 (BCM4345/6): a failed join logs
  `connect failed: event 0 status 1 reason 0`.
```

`Testing` は実際にやったものだけ残す。やっていないものは書かない。
