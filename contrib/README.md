# 上流への貢献

このプロジェクトの調査から出た、他所へ出すもの。

## 投稿済み

**linux-wireless — brcmfmac のパッチ — 取り込まれた**

| 日付 (JST) | 出来事 |
|---|---|
| 2026-09-09 15:41 | v1 を送信。SMTP 受理 (250) |
| 2026-09-14 01:55 | v2 を送信 (`wireless-next` 宛て)。中身は `v2-0001-*.patch` |
| — | Arend van Spriel (Broadcom、brcmfmac 担当) が `Acked-by` |
| — | Johannes Berg (wireless の管理者) が取り込み。本人も取り込みの通知らしきメールを見ている |
| 2026-11-03 | 他人のカーネルツリー (`unifreq/linux-6.18.y`) にも入っているのを確認 |
| 2026-12-05 | **mainline (torvalds/linux) に入っているのを確認。** Raspberry Pi のカーネル (`rpi-6.18.y`) にはまだ無い → [rpi-linux/](rpi-linux/) |

```
v1:  Message-ID <20260909064125.67844-1-laurel.medalist12@gmail.com>
     Subject    [PATCH] wifi: brcmfmac: log the firmware status when a connect fails
     lore       https://lore.kernel.org/linux-wireless/20260909064125.67844-1-laurel.medalist12@gmail.com/
v2:  Message-ID <20260913165526.4426-1-laurel.medalist12@gmail.com>
     Subject    [PATCH wireless-next v2] wifi: brcmfmac: log the firmware status when a connect fails
     Link       https://patch.msgid.link/20260913165526.4426-1-laurel.medalist12@gmail.com
To:  linux-wireless@vger.kernel.org
Cc:  Arend van Spriel, brcm80211@lists.linux.dev,
     brcm80211-dev-list.pdl@broadcom.com, linux-kernel@vger.kernel.org
```

取り込まれたコミットは Johannes Berg がコミッタの `42aa76b3fd92`。本文と差分が
v2 と一致する (`bphy_err()`、`brcmf_is_linkdown()` の説明が `@flags`)。

**確認の出どころ (2026-11-07):** #38 のスレッドに GitHub が自動で付けた
コミットへのリンクから辿った
([CodeLinaro のミラー](https://github.com/CodeLinaro-mirror/la_kernel_msm-4.19/commit/42aa76b3fd9278a8504dbfaf0a449993104d2a48)、
[unifreq/linux-6.18.y](https://github.com/unifreq/linux-6.18.y/commit/2c3e9842d6fda68180ebe78c0b79d6994620e0b8))。
lore / patchwork / git.kernel.org はクラウド作業環境から開けなかったので、
**どのブランチに入ったか、mainline に入ったかは見ていない。**
`42aa76b3fd92` が kernel.org 側と同じ SHA であることも未確認。

**2026-12-05 追記:** git.kernel.org を通せるようにして確かめた。
`torvalds/linux.git` の `patch/?id=42aa76b3fd92…` がこのコミットを返したので、
**mainline に入っていて、SHA も kernel.org と同じ。** 本文と差分は v2 のとおりで、
`Acked-by` Arend van Spriel・`Signed-off-by` Johannes Berg・`Link:` が付いている。
どの rc から入ったかは、まだ見ていない。

2026-11-08 に、別の人の brcmfmac パッチ (SAE PWE、`cfg80211.c`) の Cc に入った。
このファイルを触った人として拾われたもので、返信は不要。

**このリポジトリの記録は v1 送信で止まっていた。** v2 のファイルは無関係の
コミット (`b269201`、#187) に混ざって入り、送った記録は残っていなかった。


**RPi-Distro/firmware-nonfree#38 — `status_code=16` の正体**
[コメント](https://github.com/RPi-Distro/firmware-nonfree/issues/38#issuecomment-5584166077)（2026-09-08）

3年間・21コメント誰も答えていなかった「status 16 とは何か」に、
ドライバのソースと実機のトレースで回答した。本文は
[../docs/upstream-report-status16.md](../docs/upstream-report-status16.md)。

2026-11-07 時点で、このコメントへの返信は無く、issue は open のまま。
上の brcmfmac パッチのコミットがこのスレッドに自動でリンクされている。
取り込まれたことを一言書けば、同じ症状の人に伝わる (未投稿)。

**追いコメント: 2026-12-11 に投稿済み（issuecomment-7624358736、下の文のとおり。前のコメントの誤り 2 点の訂正を含む）。** バックポートの PR を出してから、
その番号を入れて投稿する。PR を出さないなら最後の段落の前半を消す。
Claude が書いた下書きなので、中身を確かめて自分の言葉に直してから出す。

```markdown
Update: the brcmfmac change linked above is now in mainline (42aa76b3fd92, "wifi: brcmfmac: log the firmware status when a connect fails").

When a connect fails, the driver now also logs the event, status and reason the firmware sent. Userspace still sees status_code=16, but the kernel log shows what actually happened. On my Pi 4 (6.18.39 with the change applied), a connect to a BSSID that doesn't exist gave:

    ieee80211 phy1: brcmf_bss_connect_done: connect failed: event 5 status 0 reason 7

Event 5 is a deauth, and reason 7 is the 802.11 reason code (class 3 frame from a nonassociated STA).

It's in rpi-7.4.y, but not yet in rpi-6.18.y, which current Raspberry Pi OS kernels are built from. I've opened a backport: raspberrypi/linux#7854.

Until that lands, Pi kernels are built with CONFIG_BRCMDBG=y, so you can get the same information now with `options brcmfmac debug=0x8400`, as in my earlier comment.

Two corrections to that comment:
- The `wpa_cli enable_network` + `reassociate` trick doesn't help. When I measured it, wpa_supplicant still retried at its own pace (5.9 to 13.5 s apart), so please ignore that section.
- The all-zero BSSID only means the driver never recorded a BSSID. It doesn't show whether anything was sent over the air, and I didn't capture that, so "no association request goes on air" was more than I could claim.
```

## 種まき中 (2026-12-05〜)

「どこかでコミッターに」の候補を 3 つ、出せる手前まで用意した。
投稿は本人のアカウントで行う。

| 行き先 | 中身 | 次にやること | 置き場所 |
|---|---|---|---|
| raspberrypi/linux | brcmfmac のパッチを `rpi-6.18.y` へバックポート。#38 の人たちに届くのはここ | **2026-12-11 に PR を出した: raspberrypi/linux#7854。** 車の Pi（6.18.39）で新しい行が出るのを確かめてから出した。返事待ち | [rpi-linux/](rpi-linux/) |
| systemd | 閉じられずに残った journal が、改名したときの時計で並び、新しい起動から消される | 最新版で再現 → Pi のヘッダを見る → issue | [systemd/](systemd/) |
| WebKit | メーターで避けている 3 つ (SVG 子要素の CSS filter / SVG text の text-shadow / CSS `d`) のバグの地図と確認ページ | Safari と車の WPE で `svg-compat.html` を撮る | [webkit/](webkit/) |

続けて出す場所としては brcmfmac（Arend van Spriel の Acked-by がある）と
systemd（GitHub の PR で出せる）が筋がいい。WebKit は Committer が正式な
制度（良いパッチ 10〜20 本ほどで推薦）だが、246106 は最初の 1 本には重い。

### コミッターまでの近さ (2026-12-07)

このプロジェクトで使っている小さめの 8 つを調べた。見たのは「外の人が
取り込みの権限をもらったことがあるか」と「今どれだけ動いているか」
（git の履歴と GitHub のページ。権限の一覧そのものは非公開で見ていない）。

| 行き先 | 見込み | 理由 |
|---|---|---|
| **cantools** | **いちばん近い** | 外から来て取り込み役になった人が 7 人（早い人は 2〜3 か月）。主に取り込んでいる Andreas Lauser は 2026 年だけで 99 件取り込んでいて手が足りない。**本人の PR がもう 3 本入っている**（#834・#835・#837、2026-09〜10、DBC の環境変数まわり）。AI の決まりは無い |
| labwc | ありうるが遅い | 2021〜24 年に外の人 5 人が権限をもらった。ただし 2024-08 から増えておらず、今の取り込み役は 1 人。**2026-09-15 から AI が書いたものは一切受け付けない**（issue・PR の説明も。それまでは `Assisted-by:` を付ければ可）。本人の #3719・#3720 は 2026-09-08・09-10 に「LGTM. Thanks.」で取り込み済み（禁止の前。`Assisted-by:` の行は付いていない） |
| can-utils | 薄い | 権限はカーネルの CAN の人たちと Pengutronix の中で回っている |
| cog | 薄い | 権限は Igalia の社員だけ。取り込みは年 7 件ほど。本人の #798 も 2026-09 から返事が無い |
| coder/websocket | 薄い | Coder の社員だけ。元の作者にも権限が無い |
| greetd | 薄い | 7 年間 1 人だけ |
| go.bug.st/serial | 薄い | 12 年間 1 人だけ |
| systemd・WebKit | 遠い | 決まった道はあるが、どちらも人数も本数も要る |

cantools で次に拾えそうなもの: ~~#687・#786・#748~~ は 2026-12-08 に andlaus が
まとめて閉じた（再現できない・回答済み）。2026-12-11 に開いている issue 12 件を
見直した結果、次は **#462**（生成した C の `_encode()` が範囲外の値を黙って
折り返す。juleq が「PR welcome」、やり方も報告者の案で合意済み）。負の値を 0 に
寄せる分だけは #841（2026-10）で入っている。ほかに #203（64 ビットの信号が
double で下の桁を失う。eerimoq が PR なら取り込むと書いている）。
開いている PR（#918・#917・#916・#911・#904・#756）と重ならないか、着手前に見る。

**#462 の試作 (2026-12-11、外には出していない)**: クラウドの clone
（`/home/user/oss/cantools`、ブランチ `c-encode-saturation`、コミット `149fe05`、
土台は master `86d8f9d`）。クラウドの clone は消えるので、同じ中身を
`contrib/cantools/0001-*.patch` に保存した（`git am` で戻せる）。
開いている 6 本の PR はどれも `c_source.py` を触っていない。

- 中身: 整数の信号の `_encode()` を、信号のビット長で決まる範囲に寄せてから整数に
  変換する。符号なしは既存の `cantools_unsigned_from_double()` に上限を足し、
  符号付きは `cantools_signed_from_double()` を新しく足した。DBC の min/max は
  使わない（そこは今までどおり `is_in_phys_range()` で見る）
- 直す前の例: 6 ビットの motohawk AverageRadius に 100.0 を入れると 232 になり、
  pack すると 40、decode すると 4.0（手元で古い生成コードを動かして確認）
- テスト: pytest 666 件、C のテスト 37 件（gcc・clang、gcc は UB と float-cast の
  サニタイザ付きも）すべて通過。ruff・mypy も通過。新しいテストは直す前のコードで
  落ちることを確認した
- 既存のテストを 2 か所変えた: 1 ビットの Enable に 5.0 や 256 まで入れていたので、
  期待値が 1 になる
- 残したもの: NaN は今までどおり未定義のまま。`--use-float` でも補助関数は
  double で受ける
- 生成済みの期待ファイル 40 本が変わる（大半は説明コメント）。PR の説明は本人が書く
- コミットに AI の行は付けない（2026-12-12 に本人が「多数派に合わせよう」と決めた。
  2026-06 以降に取り込まれた 171 本のうち `Co-Authored-By: Claude` 付きは 5 本、
  チャットへのリンク付きは 0 本、残りは何も付けていない）

### ネタ一覧 (2026-12-10)

5 方向（自分のメーターの中・CAN と車・Pi と画面・Go と道具・WebKit）で
探した。リポジトリ・GitHub/GitLab のページ・Bugzilla を読んだ結果。
「推測」と書いたものは確かめていない。git.sr.ht・gitlab.freedesktop.org・
go.dev などはクラウドから開けず、wlroots・grim・hostap・Go 本体の決まりは
見ていない。

**権限を狙う**

| 行き先 | ネタ | 取り込み役・メモ |
|---|---|---|
| cantools | 上の #462（試作済み、未提出）・#203（#687・#786・#748 は 2026-12-08 に閉じられた） | Andreas Lauser、zariiii9003 ほか |
| python-can | #1846（MCP2515 の HAT で `set_filters` の後も古いフレームが来る。2024 から返事なし）、#1881（SocketCAN のハードウェア時刻。PR #1882 が止まっている）、SocketCAN の PR のレビュー（#2073・#2105） | 2023 年から **zariiii9003 が 1 人で**取り込んでいる（cantools でも取り込み役）。外の人 3 人が権限をもらった実績あり（最後は 2019）。AI の決まりなし |
| softprops/action-gh-release | #770（退行）、#767、#766 | このリポジトリのリリースで使っている。Rui Chen がほぼ 1 人で回している（元の持ち主ではない）。PR は自分のテスト用リポジトリでの動作の証拠が要る |
| google/clasp | #1115（`clasp deploy` で Web アプリの公開範囲を指定）、#984 | 取り込みは Google の Steve Bazyl 1 人。Google の CLA が要る |
| Linux カーネル `mcp251x.c` | linux-can に流れる mcp251x のパッチを車の Pi（12MHz）で試して `Tested-by` を返す → 不具合を直す → そのうち MAINTAINERS に `R:` で載せてもらう | このドライバだけの担当がいない（MAINTAINERS は CAN ドライバ全体の Kleine-Budde・Mailhol のみ） |

**実績を残す（大きいところ）**

| 行き先 | ネタ | メモ |
|---|---|---|
| Linux カーネル（IIO） | MPU-6050 の `in_timestamp` が実時間より 1.95% 速い（`scripts/ops/imu-log.py` 冒頭、起動 2 回とも）。ドライバは間隔のずれを ±2% までしか追わない（`inv_mpu_core.c` の `jitter = 20`、推測ではチップが約 104Hz で動いている） | まず報告。ログから 1 秒あたりのサンプル数を数えて裏を取る。似た話が上流で出ていないか lore で探す（クラウドからは開けなかった） |
| Linux カーネル（brcmfmac） | `feature_disable` などが perm 0 で `/sys/module/.../parameters` に出ない（`common.c`）。`roamoff` は 0400 で前例あり | debugfs で見られるので断られるかもしれない。送り先は前回 Acked-by をくれた Arend。`docs/wifi-troubleshooting.md` の「確認できない」も debugfs で確かめられるか見直す |
| Linux カーネル（USB） | ELECOM ESD-EXS (`056e:6a20`) を USB3 に挿すと `HC died`（`docs/boot-resilience.md`）。UAS を外して試したことはない | 机の上で `usb-storage.quirks=056e:6a20:u` を試す。直れば `unusual_uas.h` に数行のパッチ |
| Wireshark | OBD-II の解読で Mode 03/0A（故障コード）が無い、Mode 07 は生のバイトだけ、Mode 02 も無い、PID 0x13・0x1D が TODO（`epan/dissectors/packet-obd-ii.c`） | `dtc.go` と同じ範囲。コア開発者は招待制。外の人の MR は数時間〜数日で取り込まれている |
| WebKit | #312952（`CSSProperties.json` の SVG 2 の古いリンク 25 か所。GoodFirstBug。前の PR #71046 は承認後に作者が fork を消して閉じた）、#258310（`feGaussianBlur` に負の stdDeviation を入れると要素が消える。直す場所はレビュアーが示している） | Mac mini で `build-webkit`。初回は数時間・100GB 超（推測）。GoodFirstBug の一覧: https://bugs.webkit.org/buglist.cgi?keywords=GoodFirstBug&keywords_type=allwords&resolution=--- |
| Raspberry Pi の公式ドキュメント | 読み取り専用（overlay）の説明（`performance.adoc` 82–110 行）に、変更を残す方法・別のデータ用ディスク（`recurse=0`）・時計が起動ごとに戻ることが書かれていない | 社内のリポジトリへ写して取り込む方式で、権限は社員だけ |
| raspi-config | #288・#279（overlay でデータ用ディスクまで読み取り専用になる）に、試して通った設定をコメント | 外からの修正 PR #225 は 2 年止まって閉じられた |
| opendbc | `mazda_rx8.dbc` に 0x201・0x430 がある。DY の DBC と比べて直すか、同じ形で足す（中身が同じかは推測） | 今日 mlouielu が Mazda の DBC の PR を 5 本出している（#4177–4181）。重ならないように |
| SavvyCAN | #1186（DBC エディタが保存で受信ノードを落とす） | 取り込みは Collin Kidder 1 人 |

**自分のメーターの小さな誤り:** `cmd/pi-obd-meter/api.go` のコメント「変わって
いなければ 304 が返る」は誤り。埋め込みのファイルは更新時刻が 0 なので
`Last-Modified` も `ETag` も付かず、毎回全部送っている（Go 側の既知の話:
golang/go#60940・#46935）。

### AI を使うときの決まり（出す前に必ず読む）

ここの下書きは全部 Claude が書いた。どこも AI を使うこと自体は禁じていないが、
**投稿するのは本人で、中身を説明できること**が共通の条件。

| 行き先 | 決まり（確認日・出どころ） | ここでの扱い |
|---|---|---|
| systemd | issue・コメントは**自分で書く**。AI に投稿させない。見直さずに AI の文を出すと 1 回目警告、2 回目出入り禁止（2026-12-06、`docs/CONTRIBUTING.md`） | 英文は材料。自分で短く書き直す |
| Linux カーネル | 道具が書いた部分は隠さず書く。`Signed-off-by` は人だけ（2026-12-06、mainline の `generated-content.rst`・`coding-assistants.rst`） | 上流のコミットに `Assisted-by:` が入っている。バックポートでも残る |
| WebKit | 使ってよいが、全部理解していること、自分でテストすること。不慣れな分野なら AI を使ったと書く（2026-12-05、webkit.org） | 最初の数本は自分で理解できる小さいものから |
| Raspberry Pi のカーネル | 独自の決まりは見当たらない（2026-12-06、リポジトリの `.github` と README） | カーネルの決まりに従う |
| cantools | 文書になった決まりは無い。取り込まれた PR に `Co-Authored-By: Claude` が付いたものもある（2026-12-07、README と履歴）。**ただし本人の #834 で andlaus が「AI が出したコメントは、議論として意味が通るか確かめてから出して。そのまま貼らないで」と書いている**（2026-09-12） | 中身を説明できること、テストが通ること。コメントは本人の言葉で |
| Wireshark | 使ってよいが `Assisted-by: <道具>` で書く。**`Co-Authored-By` とセッションの URL は不可**（2026-12-10、`CONTRIBUTING.md`・`AGENTS.md`、CI が警告する） | 行の形を変える |
| BlueZ | `Assisted-by: AGENT:MODEL` で書く（2026-12-10、`doc/coding-assistants.rst`） | 同上 |
| Raspberry Pi の公式ドキュメント | 使ってよいが、**AI を共同作者として書かない**。書くと消される（2026-12-10、`CONTRIBUTING.md`） | 行を付けない |
| python-can・opendbc・SavvyCAN・clasp | 決まりは見当たらない（2026-12-10） | 中身を説明できること |
| labwc | **AI が書いたものは受け付けない。** コード・issue・PR の説明すべて。調べものに使うのは可（2026-09-15 から、`CONTRIBUTING.md`。破った PR は即日閉じられている） | 出すなら全部自分で書く |

## 未送付

### `mazda_demio_dy.dbc` — opendbc へ

DY デミオ (2002-2007 JDM / Mazda2 DY、ZJ-VE + FN4A-EL) のブロードキャスト CAN 定義。
**[commaai/opendbc](https://github.com/commaai/opendbc) にこの世代のマツダは存在しない**
（最古は `mazda_rx8.dbc`）。ADAS 非対応の車でも受け入れられている前例がある。

収録した 6 メッセージ:

```
0x201 ENGINE        RPM / 車速 / エンジン負荷
0x230 AT_CTRL       ギア / 機械ギア比（8bit ラップの注意つき）
0x231 AT_STATUS     ギア / レンジ / HOLD / TCロックアップ / 変速中
0x420 COOLANT       水温 / 距離パルス
0x430 ELECTRIC      燃料残量 / 未同定B1 / オドメーター
0x4B0 WHEEL_SPEEDS  4輪速
```

**検証済み:**

- `cantools` でパースでき、実機のデコーダ (`internal/can/frame.go`) と数値が一致
- 実車ログの DBC 対象 19,636 フレームをデコードしてエラー 0 件
  (`scripts/ops/verify-dbc.py`)
- 1速の `GEAR_RATIO` が 0.26 になる（8bit ラップ）ことを実ログで再現

**2026-09-09 に DLC の誤りを修正した。** 全メッセージを 8 バイトと宣言していたが、
実フレームは `AT_STATUS` が 4、`COOLANT` と `ELECTRIC` が 7 バイトだった。
`cantools` の `decode_message()` は長さが厳密に一致しないと
`DecodeError: Wrong data size` で落ちるため、19,636 フレーム中 4,884 件が
デコードできない状態だった。信号のビット位置はいずれも収まっていたので、
宣言だけの誤り。

この欠陥は「フレーム数を数えるだけ」では出ず、実ログを1本ずつ
`decode_message()` に通して初めて出た。出す前に検証スクリプトを書くこと。

**未確定な点も正直にコメントへ入れてある:**
`ELECTRIC.UNKNOWN_B1` は未同定（電圧に連動するが電圧ではない。
`B0 + 2*B1 ≒ 418` の拘束がある）、`FUEL_LEVEL` はセンダーが両端でクリップし
非線形であること、`GEAR_RATIO` が滑りを含まない機械比であること。

**受け入れ先の前例は確認済み:** `mazda_rx8.dbc` が存在する一方 RX-8 は
`docs/CARS.md` に載っていない。opendbc は車種ポートを伴わない DBC 単体も
持っている。opendbc の貢献フローは openpilot の car port 向けに書かれているが、
DBC だけの追加に前例がないわけではない。

**走行ログでの検証も完了 (2026-09-09):**

```
raw_20260908_200350   623,404 フレーム  最高 71.8 km/h  エラー0件
raw_20260907_131204   522,709 フレーム  最高 67.2 km/h  エラー0件
                    合計 1,146,113 フレーム
```

**独立実装との突合が取れた (これが本質)。** `SPEED` と4輪速の一致 (58,375点で
中央値 +0.08 km/h) は DBC 内部の整合にすぎず、「DBC を DBC で検証」している
だけだった。別に書かれた Go 実装 (`internal/can`) と突き合わせた:

```
scripts/ops/xcheck-dbc.py
  raw_20260908_200350   1,620,388 点  全一致
  raw_20260907_131204   1,358,655 点  全一致
                  計 2,979,043 点 (差 < 1e-6)  全6メッセージ・全19信号
```

**当初これは 320,823 点・4メッセージだけだった。** 先頭20万フレームで打ち切り、
ログも1本しか使っていなかった。AT_CTRL と AT_STATUS は突き合わせてすらいない
のに「全信号を検証した」と書きかけた。打ち切りを撤廃して2本とも通した。

チェッカの検出力も確認済み。壊すと落ちる:

| 壊し方 | 結果 |
|---|---|
| RPM 係数 0.25→0.26 | 71,077点 不一致 |
| AT_RANGE 幅 4→3 bit | 検出 |
| GEAR_RATIO 係数 0.01→0.02 | 検出 |
| HOLD のビット 15→14 | 3,088点 不一致 |

**HOLD は最初検出できなかった。** 9/8 のログでは HOLD が 88,622 フレーム中
一度も 1 にならず、ビットをずらしても差が出なかった。9/7 のログを足して初めて
検出できた。**「一致した」は、その信号が変化するデータで測ったときだけ意味がある。**

`GEAR_RATIO` が機械比であること（1速で 8bit ラップして 0.26）も分布で確認。
1速 61,479 フレーム中 0.26 が 76.8%、0.24〜0.29 で 85%。観測値の集合だけ見ると
0.00〜2.55 に広がるが、それは変速中の過渡で、定常値は 0.26 に集中する。
**集合ではなく分布を見ること。** 集合だけ見て「機械比という記述は誤り」と
判断しかけた。

`VAL_` に無い生値も見つけたので頻度つきで注記した (`GEAR` の 0x00/0xF1、
`AT_RANGE` の 0)。いずれも 0.1% 未満の過渡で、名前を捏造せず「未同定」と
書いてある。

**残っているのは opendbc への出し方だけ。** ファイル名と配置は
`opendbc/dbc/mazda_demio_dy.dbc` で既存の命名に合う。

**2026-12-05 に opendbc の今の README を見た。** 対象は「Any car with LKAS and
ACC」と書かれ、貢献の流れは car port のチェックリスト前提。最近マージされた
DBC の PR は、すでに対応している車の修正だけで、未対応の車の DBC を単体で
足した最近の例は見つからなかった（`mazda_*` は `mazda_2017`・`mazda_3_2019`・
`mazda_radar`・`mazda_rx8` の 4 つ）。上の「前例がある」は `mazda_rx8.dbc` が
あることだけが根拠なので、**いきなり PR を出さず、Discord の
`#dev-opendbc-cars` で DBC 単体を受けるか先に聞く。**


### `0001-brcmfmac-log-firmware-status-on-failed-connect.patch`

> **送付済み・取り込み済み。** 上の「投稿済み」を見ること。
> ここから下は v1 を送る前の検証と準備の記録として残している。
> `scripts/verify-brcmfmac-patch.sh` は v1 のファイル名を決め打ちしていて、
> 送った v2 はこのスクリプトでは確かめていない。

`brcmf_bss_connect_done()` が、ファームウェアから受け取った失敗理由
(`e->status`) を捨てて `WLAN_STATUS_AUTH_TIMEOUT`(16) 固定で報告している。
**情報は引数で渡ってきているのに使われていない。** 2行足して、失敗時に
ファームの status をログへ出す。

- **動作は変えない。** cfg80211 へ返す status はそのまま
- `brcmf_err()` は `net_ratelimit()` を通るのでログが溢れない
- Linux mainline (2026-09 時点) にクリーンに適用できることを確認済み

#### 検証済み (2026-09-09)

Docker の arm64 コンテナで mainline を引いて確かめた。

| 項目 | 結果 |
|---|---|
| 適用 | Linux **7.3.0-rc2** (`28924df2a`) に `git apply` がクリーンに通る |
| コンパイル | `ARCH=arm64 W=1` で `cfg80211.o` 生成成功、**警告0** |
| checkpatch | `--strict` で **0 errors, 0 warnings**（名前とメールを埋めた場合） |
| 書式指定子 | `event_code` / `status` / `reason` はいずれも `u32` (`fweh.h`) なので `%u` で正しい |

再現手順は `scripts/verify-brcmfmac-patch.sh`。

#### 送る前に残っていること

```
1. <YOUR NAME> <YOUR EMAIL> を2箇所（From: と Signed-off-by:）差し替える
   Signed-off-by は DCO への署名。本名とメールで書く決まりで、
   本人以外が代筆してはいけない
2. 実機で「失敗時に実際にログが出る」ことを確認する
   コンパイルは通ったが、実行時に brcmf_err() が期待どおり出るところは
   まだ見ていない
```

#### 送り先

`MAINTAINERS` の `BROADCOM BRCM80211` エントリから取った。

```
git send-email \
  --to=linux-wireless@vger.kernel.org \
  --cc="Arend van Spriel <arend.vanspriel@broadcom.com>" \
  --cc=brcm80211@lists.linux.dev \
  --cc=brcm80211-dev-list.pdl@broadcom.com \
  --cc=linux-kernel@vger.kernel.org \
  contrib/0001-brcmfmac-log-firmware-status-on-failed-connect.patch
```

**Johannes Berg は入れない。** `NETWORKING DRIVERS (WIRELESS)` エントリは
`X: drivers/net/wireless/broadcom/` でこのパスを除外している。wireless ツリーの
管理者なので linux-wireless で見る。宛先はその時点の `scripts/get_maintainer.pl`
で再確認すること。

#### SMTP の設定状況

資格情報でない項目はこのリポジトリのローカル設定に入れてある
(`git config --local --get-regexp '^sendemail\.'`)。

```
sendemail.smtpserver      smtp.gmail.com
sendemail.smtpserverport  587
sendemail.smtpencryption  tls
sendemail.smtpuser        laurel.medalist12@gmail.com
sendemail.from            Ryohei Hashimoto <laurel.medalist12@gmail.com>
credential.helper         osxkeychain
```

Perl 依存は確認済み (`Net::SMTP` 3.13 / `IO::Socket::SSL` 2.068 /
`Authen::SASL` 2.16)。`Net::SMTP::SSL` は無いが git 2.51 では不要。

`--dry-run` は通っている。From が `Signed-off-by` と一致し、
`Content-Transfer-Encoding: 8bit` でパッチが再エンコードされないことも確認した。

**残っているのはアプリパスワードだけ。** Google アカウントで2段階認証を有効に
してから https://myaccount.google.com/apppasswords で発行する。通常のアカウント
パスワードでは通らない。初回送信時に git が一度だけ聞き、keychain に入る。

**Gmail の Web 画面から送ってはいけない。** 行を折り返して HTML にするので
パッチが壊れる。SMTP 経由なら上記のとおり無改変で通る。

**先に #38 のスレッドに貼って反応を見る手もある。** あそこには同じ症状の人が
複数いるので、実機で試してもらえる可能性がある。カーネルのMLに投げるより
敷居が低い。
