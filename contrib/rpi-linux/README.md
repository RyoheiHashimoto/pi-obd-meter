# raspberrypi/linux — brcmfmac のバックポート（未送付）

mainline に入ったパッチ（`42aa76b3fd92`）を、Raspberry Pi のカーネル
`rpi-6.18.y` に入れてもらう PR。#38 で困っているのは Pi のユーザーなので、
ここに入ってはじめて届く。

## 確かめたこと (2026-12-05)

| 項目 | 結果 |
|---|---|
| mainline | `42aa76b3fd92` が torvalds/linux にある。コミッタ Johannes Berg、`Acked-by` Arend van Spriel。**v7.4-rc1 から入っている**（v7.3 には無い。2026-12-11 に git.kernel.org のタグで確認） |
| `rpi-6.18.y` | 入っていない（2026-12-11 の先頭 `7e257d16d` でも無い）。今も Raspberry Pi の既定の枝 |
| `rpi-7.4.y` | もう入っている（mainline から来た）。だから PR の宛先は `rpi-6.18.y` だけ |
| 当たるか | 下の「出す前に」1 のコマンドそのままで `git am` が通る。75 行ずれるだけ |
| 前後の文脈 | 関数の引数 `e`、`ifp->drvr`、`bphy_err()` の定義（`debug.h`）が mainline と同じ |
| ビルド | **通った（2026-12-11 に `7e257d16d` の上でやり直し、同じ結果）。** `bcm2711_defconfig`、`ARCH=arm64`、`W=1`（`-Wextra` が効いていることを `.cmd` で確認）、GCC 13.3 のクロス。`cfg80211.o` と brcmfmac の全オブジェクトで警告 0。パッチ無しでも警告 0 なので、増えた警告は無い。`.o` に `connect failed: event %u status %u reason %u` が入っていることも確認。**モジュールのリンク（`.ko`）まではしていない** |
| checkpatch | PR で自動で走るのと同じ設定（`.github/workflows/ci_checkpatch.conf`）で **0 errors, 0 warnings** |
| 実機 | **まだ**。下の「出す前に」2 |

## Raspberry Pi の人が、今ちょうどこの辺りを直している (2026-12-11)

PR #7843（Phil Elwell、2026-12-08〜09）。中身は 4 本で、どれも接続の失敗まわり:

- `wifi: brcmfmac: report the requested BSSID when a connect attempt fails`
  （Gordon Hollingworth、12-04）。失敗を、試していた AP ではなく前の AP の
  BSSID で報告していたのを直す。本文の例が `status_code=16`
- `wifi: brcmfmac: wait for the link down event when disconnecting`
- `DEBUG: ... log connection attempts and their outcome` と
  `DEBUG: ... log join progress, roam and auth events`。**"Not for release"
  の一時的なログ**で、接続の失敗の理由を見分けるためのもの

このバックポートは、同じ「失敗したときにファームウェアが何と言ったか」を、
上流に入った正式な 1 行として出す。#7843 の上にもそのまま当たる
（cherry-pick で確認）。PR の説明で #7843 に触れると、なぜ今これを出すのかが
伝わる。#7843 は git の `refs/pull/7843/head` から読んだ。PR のページ
（説明・どの issue のためか）はクラウドから開けず、見ていない。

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
残る。PR の説明は下の「材料」から自分の言葉で書く。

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

1. **ビルドを確かめる。** — 2026-12-05 にクラウドで済み、2026-12-11 に最新の `rpi-6.18.y` でやり直した（上の表）。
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

3. **出す（2026-12-11 の段取り）。** コミットはクラウドで作ってある
   （`7e257d16d` の上、作者は本人、コミッタ欄は Claude）。
   1. 本人が GitHub で raspberrypi/linux を fork する（スマホでもできる。
      既定の枝 `rpi-6.18.y` だけ写す設定のままでよい）
   2. Claude がその fork に枝 `brcmfmac-connect-status` を push する
   3. 本人が GitHub で PR を開き（宛先 `rpi-6.18.y`）、説明を自分の言葉で書く

## PR の説明の材料（英文の事実。そのまま貼らない）

本人と Claude の取り決め（PR の説明は本人が自分の言葉で書く）に合わせて、
文章ではなく事実だけを並べる。Title はコミットの件名なので、そのまま使ってよい:

```
wifi: brcmfmac: log the firmware status when a connect fails
```

書く材料:

- what: backport of mainline 42aa76b3fd92 (in v7.4-rc1; rpi-7.4.y already has it).
  Applies cleanly to rpi-6.18.y, 75-line offset, no changes
- why on Pi: RPi-Distro/firmware-nonfree#38. Users see
  `CTRL-EVENT-ASSOC-REJECT bssid=00:00:00:00:00:00 status_code=16`.
  brcmfmac reports every failed connect as WLAN_STATUS_AUTH_TIMEOUT (16),
  whatever the firmware said. With the patch, the firmware's event, status and
  reason are logged on each failure, without a debug mask
- related: #7843 (Phil Elwell, connect-failure work, incl. Gordon
  Hollingworth's "report the requested BSSID when a connect attempt fails" and
  temporary "bssid-dbg" logging). This patch is the same kind of information,
  but already upstream. It also applies on top of #7843
- log volume: bcm2711_defconfig has CONFIG_BRCMDBG=y, so bphy_err() skips
  net_ratelimit(): one line per failed attempt. Attempts are paced by
  wpa_supplicant (about 7 s apart). Worst boot seen: 48 failures in 11 minutes
- testing (only what was done): build-tested on rpi-6.18.y 7e257d16d,
  bcm2711_defconfig, ARCH=arm64, W=1, GCC 13.3, no new warnings; checkpatch
  with the repo's ci_checkpatch.conf clean. **Not run on hardware.**
- AI: the upstream commit already carries `Assisted-by:`

実機で試したら（上の 2）、testing に
`connect failed: event 0 status 1 reason 0` のような実際の行を足す。

## 車の Pi で試す（引き継ぎ、2026-12-11）

クラウドの会話からは車の Pi に届かないので、Mac mini（か Air）の上で動く会話で
やる。そこには、ここまでの会話の中身は伝わっていない。このファイルが引き継ぎ。

**目的:** この PR の変更（`connect failed: event %u status %u reason %u`）が、
実機で本当に出るのを見る。見えた実際の行を、本人が PR と
RPi-Distro/firmware-nonfree#38 にコメントする（文は本人が書く）。

**守ること**

- 停車中だけ。メーター（CAN、`mcp251x`）と `/boot/firmware` には触らない
- 始める前に `findmnt -no FSTYPE /` が `overlay` であることを確かめる。違ったら
  中止（変更が SD に残ってしまう）。`overlayroot-chroot` は使わない
- 差し替えるのは brcmfmac のモジュールだけ。置くのは tmpfs の上層（再起動で
  消える）。戻らなくなったら、エンジンを切ってかけ直せば元に戻る
- brcmfmac を外すと Wi-Fi が切れ、Tailscale 経由の SSH も切れる。差し替え →
  失敗を起こす → ログを取る → 元のモジュールに戻す、を 1 本のスクリプトにして
  `systemd-run` で走らせ、結果は `/data`（SSD）に書く
- モジュールは動いているカーネルに完全に合わせる（`uname -r`・vermagic・
  `Module.symvers`）。合わなければ `insmod` が断るだけで害は無い。2026-09 時点の
  カーネルは 6.18.39（`docs/upstream-report-status16.md`）。今の版は Pi で見る
- 失敗の起こし方の例: 存在しない BSSID への接続。#7843 の 1 本目の本文が
  `iw dev wlan0 connect -w <ssid> <freq> <bssid>` で確かめている。wlan0 は
  wpa_supplicant（か NetworkManager）が握っているので、そこはその場で調べる
- 期待する行: `connect failed: event 0 status <n> reason <n>`（`dmesg`）

## PR を開くところ（2026-12-11 のクラウドの会話）

- 枝 `brcmfmac-connect-status`（`18d062053`）は本人の fork
  RyoheiHashimoto/linux に push 済み。宛先は raspberrypi/linux `rpi-6.18.y`
- 本人が PR の画面まで進んだが、まだ出していない（2026-12-11 23:10 に
  `refs/pull/*/head` で確認。この commit を持つ PR は無い）
- **本人が決めた（2026-12-11）: 車の Pi で試してから出す。** 試したら、下の説明の
  最後の段落（"I haven't run it on hardware yet …"）を、実際に出た行を入れて
  書き直す。文は本人が決める
- 説明は本人が日本語で書いた 3 点を英訳したもの。本人が言い回しを直すよう
  求めたので、Claude が整えた。Title はコミットの件名

```
This is a backport of mainline commit 42aa76b3fd92 to rpi-6.18.y. It is already in rpi-7.4.y via v7.4-rc1.

When a connect fails, it logs the firmware's own event, status and reason, instead of only the fixed status_code=16 that users in RPi-Distro/firmware-nonfree#38 keep seeing. It may also help with the connect-failure investigation in #7843.

Pi kernels set CONFIG_BRCMDBG=y, which bypasses the rate limit in bphy_err(), so this prints one line per failed attempt (roughly every 7 seconds while wpa_supplicant retries).

It applies cleanly and builds without new warnings (bcm2711_defconfig, arm64, W=1). I haven't run it on hardware yet, but I'm happy to test it on a Pi 4 if that would help.
```

- 「happy to test」は約束になる。車の Pi で試せたら、その行を本人が
  コメントで足す（文は本人）
- **本人の信用に関わるやり取り。** GitHub への書き込み（PR・コメント・push の
  やり直し）は、本人が言わない限りしない。事実と違うことを書かない

## 車の Pi で試す段取り（2026-12-11 に用意）

- 車の Pi のカーネルは 6.18.39（apt の `6.18.39-1+rpt1`、`docs/upstream-report-status16.md`）。
  raspberrypi/linux のタグ `stable_20260724` が SUBLEVEL=39。パッチはそこへ
  98 行ずれで当たる（`git apply --check` 済み）
- **作る（Mac mini、Pi 不要）:** `build-brcmfmac-ko.sh`。colima の Docker で arm64
  Debian を立て、RPi の apt から同じ版のヘッダを取ってきて、外から brcmfmac だけ
  作る。手を加えていない `stock` と、パッチを当てた `patched` の 2 つ
- **確かめる（Pi が起きたら、読むだけ）:** Pi の `modinfo -F srcversion brcmfmac` と
  `out/stock` の srcversion が同じなら、タグのソースは Pi のものと同じ。vermagic も
  同じであること
- **試す（停車中）:** `out/patched/brcmfmac.ko` と `pi-try-brcmfmac.sh` を Pi の
  `/data/brcmfmac-test/` に置き、`systemd-run` で流す（使い方はスクリプトの頭）。
  速度が 0 でなければ、root が overlay でなければ、vermagic が違えば、何もせず終わる。
  最後は必ず元の brcmfmac に戻す
- 外から作ったモジュールを入れると、カーネルに taint の印（O）が付く。次の起動で消える
- **作った（2026-12-11、Mac mini）:** vermagic はどちらも
  `6.18.39+rpt-rpi-v8 SMP preempt mod_unload modversions aarch64`。srcversion は
  stock `C9F2A3C4F054D42A17A892E`、patched `30517FAD713DC57508B8622`。新しい行の
  文字列は patched にだけある。ヘッダの .config は `CONFIG_MODULE_SIG` 無し（署名で
  断られない）、`CONFIG_BRCMDBG=y`。スクリプトは Mac mini で直した 3 点
  （patch のパス、deb の名前、`-DDEBUG`）を取り込んである

## 車の Pi で試した結果（2026-12-11 23:31）

- Pi 4（BCM4345/6、firmware 7.45.265 CY）、カーネル 6.18.39+rpt-rpi-v8。同じ変更を
  そのカーネル用のモジュールとして入れた。`/data/brcmfmac-test/20261211-233130`
- 存在しない BSSID に 1 回接続させたら、1 行だけ出た:
  `ieee80211 phy1: brcmf_bss_connect_done: connect failed: event 5 status 0 reason 7`
  - event 5 = `BRCMF_E_DEAUTH`（fweh.h）。接続中に link down を受けたので
    `brcmf_is_linkdown()` から `brcmf_bss_connect_done(…, false)` に入った
  - reason 7 = `WLAN_REASON_CLASS3_FRAME_FROM_NONASSOC_STA`（ieee80211.h）
  - README で予想した `event 0 status 1` とは違った。どう DEAUTH に至ったかは確かめていない
- 23:32:30 に元の brcmfmac（srcversion `95CB8CC4046A395BB989059`）に戻り、Wi-Fi も
  つながった。外から作ったモジュールの taint（O）は次の起動で消える
- 作ったモジュールの srcversion が Pi の元のものと違ったのは、外から（`M=`）作ったため。
  元のパッケージと同じ commit（`60ea684a8`）から作り、.text・.rodata・.data は
  1 バイトも違わないことを Mac mini で確かめてある

## PR を出した（2026-12-11 23:39）

- **raspberrypi/linux#7854**（`refs/pull/7854/head` = `18d062053`）。宛先 `rpi-6.18.y`、
  "Allow edits by maintainers" 有り
- 説明は上の合意文。最後の段落だけ、車の Pi で試した結果に差し替えた
- 次: 返事を待つ。返事が来たら本人が自分の言葉で答える（Claude は読むのを手伝う）。
  RPi-Distro/firmware-nonfree#38 への報告の下書きは `contrib/README.md`
  （例の行を実際に出た行に直し、PR 番号を入れた）。出すかどうかは本人が決める
