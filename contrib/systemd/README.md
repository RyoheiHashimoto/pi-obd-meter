# systemd — 閉じられずに残った journal が、新しいものから消される（未送付）

`docs/boot-resilience.md` の「改名の名前は改名したときの時計で決まる」を
上流に出すもの。まず issue で、直し方の方向に賛成をもらってから PR にする。

> **大事: systemd は issue を自分で書くことを求めている。**
> `docs/CONTRIBUTING.md` の AI の決まり（2026-12-06 に main で確認）:
> "Write issues, review comments, and posts to the systemd-devel mailing list
> yourself." "Do not let an AI agent open pull requests or post for you."
> AI に書かせた文を見直さずに出すと、**1 回目は警告、2 回目は出入り禁止。**
> 見出しや箇条書きだらけの「AI っぽい文」も避けるよう書いてある。
>
> だから下の英文は**貼り付ける本文ではなく、材料。** 事実（コード・再現・
> 実機の数字）だけ拾って、自分の言葉で短く書く。簡単な英語で十分。

## 確かめたこと (2026-12-05)

**ソース（systemd main、2026-12-05 に raw で取得。同日 `b1bc1f3`（263~rc2）の
clone でも `journal-vacuum.c` は一字一句同じ、`journal_file_dispose()` の名前の
付け方も同じ）:**

- `journal_file_dispose()`（`src/libsystemd/sd-journal/journal-file.c`）は、
  中身を見ずに `system@<now(CLOCK_REALTIME)>-<乱数>.journal~` へ改名する。
  関数の冒頭のコメントにも「中身は見ない」とある
- `journal_directory_vacuum()`（`journal-vacuum.c`）は、`.journal~` の
  名前から時刻だけを取り、`have_seqnum = false` にする。並べ替えの
  `vacuum_info_compare()` は、seqnum が無いと名前の時刻で比べる。小さい方から消す
- `patch_realtime()` は ctime / atime / mtime / 作成時刻で**古い方へしか**
  動かさない（コメント: "let's see if the file might actually be older than
  the file name suggested"）。名前が古すぎる場合は直らない。ctime は改名で
  付くので、同じずれた時計の値になる
- 正常に閉じたファイル（`journal_file_archive()`）は、ヘッダの seqnum_id・
  `head_entry_seqnum`・`head_entry_realtime` で名前が付く。こちらは同じ
  seqnum_id どうしなら seqnum で並ぶ

**再現:** `repro-vacuum-order.sh`。systemd 255（Ubuntu 24.04）で、
`--vacuum-files=2` でも `--vacuum-time=30d` でも、中身がいちばん新しい
ファイルが最初に消えた。root も時計の変更も要らない（改名後の名前を
`journal_file_dispose()` と同じ形で手で付けている）。

**スクリプト自体の確かめ:** boot3 も正しい時計で名前を付けた対照では、
`--vacuum-files=2` がいちばん古い boot1 を消し、`--vacuum-time=30d` は何も
消さず、終了コード 0 になる。バグのある書き方のときだけ 1 になる。

**最新版ではまだ走らせていない。** main から `journalctl` をビルドして
走らせようとしたが、クラウドのセッションの権限の確認で止められたので
やめた。コードが同じことまでは確かめてある。

**既存の issue:** 同じものは見つからなかった。2026-12-06 に issue と PR を
8 通りの言葉で探した（`journal_file_dispose`・`patch_realtime` は 0 件、
`vacuum journal~` など）。いちばん近いのは #662（RTC の無い Raspberry Pi で、
起動どうしの**表示の並び**が狂う。closed、2023-03）で、時計が原因という根は
同じだが、改名や削除の話ではない。issue では「関連」として #662 を挙げる。
ほかに #28250（monotonic が戻ってローテートする、closed）。

## 出す前に

1. **最新版で再現する。** テンプレートに「上流の最新 2 メジャー版以外は報告
   しないこと」とある（2026-12-05 の placeholder は `261.x`）。ここには 255 しか
   無かった。Mac の Docker で:

   ```bash
   docker run --rm -v "$PWD/contrib/systemd:/w:ro" fedora:rawhide \
     bash -c 'dnf -y -q install systemd systemd-journal-remote >/dev/null && bash /w/repro-vacuum-order.sh'
   ```

   `journalctl --version` の行と出力を、そのまま issue に貼る

2. **Pi の実物のヘッダを見る。** 直し方を決めるのに要る。Pi で:

   ```bash
   for f in $(ls -t /var/log/journal/*/system@*.journal~ | head -5); do
     echo "== $f"; journalctl --header --file "$f" | grep -E 'Sequential number ID|Head sequential|Head realtime|Tail realtime'
   done
   ```

   - 起動の最初に書いた記録も古い時計で書かれているので、**`Head realtime` も
     9/6 になっているかもしれない。** そうならヘッダの head を使う直し方では
     直らず、tail か seqnum が要る
   - `Sequential number ID` がファイルどうしで同じなら、seqnum で並べられる

3. 既存の issue をもう一度探す（`journal~`、`dispose`、`vacuum` `RTC`）

4. `systemd --version`、`uname -r` を Pi で取って下の欄を埋める

## issue に書く材料（英文。そのまま貼らない）

テンプレートは bug report のフォーム。欄ごとに、下の事実を拾って自分で書く。
再現スクリプトとその出力は、そのまま貼ってよい（コードと実行結果なので）。

**Title**

```
journald: disposed journal files are vacuumed by the clock at rename time, so the newest boot can be deleted first
```

**systemd version the issue has been seen with**

```
<latest from step 1>; also 255.4 (Ubuntu 24.04) and <Pi: systemd --version>
```

**Used distribution** — `<Pi: /etc/os-release の PRETTY_NAME>; repro also on Ubuntu 24.04`
（firmware のパッケージ名が `~bpo13` なので Debian 13 系のはずだが、推測なので
実物を見て書く）

**Linux kernel version used** — `<Pi: uname -r>`

**CPU architectures issue was seen on** — `aarch64` (and `x86_64` for the repro)

**Component** — `systemd-journald`, `journalctl`

**Expected behaviour you didn't see**

```markdown
Vacuuming (SystemMaxUse=, MaxRetentionSec=, journalctl --vacuum-*) removes the
oldest journal data first. A disposed file (`*.journal~`) holding the most
recent boot is kept while files with older entries still exist.
```

**Unexpected behaviour you saw**

```markdown
The disposed file holding the most recent boot is deleted first.

`journal_file_dispose()` names the file after `now(CLOCK_REALTIME)` at the
moment of the rename, without looking at its contents. On a device without an
RTC, that rename happens early in the next boot, before the clock is set, so
the name can be far older than the entries inside.

`journal_directory_vacuum()` then orders `*.journal~` files by that name alone
(`have_seqnum = false`). `patch_realtime()` can only move the key *earlier*
(ctime/atime/mtime/crtime), so a name that is too old is never corrected;
ctime is set by the rename itself and carries the same wrong clock.

Archived files are handled differently: `journal_file_archive()` names them
from the header (`seqnum_id`, `head_entry_seqnum`, `head_entry_realtime`), and
vacuum orders files that share a `seqnum_id` by seqnum.
```

**Steps to reproduce the problem**

````markdown
The script below builds three single-boot journal files (3, 2 and 1 days old)
with systemd-journal-remote and gives them the names `journal_file_dispose()`
would have given them: the two older ones renamed with a correct clock, the
newest one renamed while the clock was 90 days behind. No root and no clock
changes are needed.

<paste repro-vacuum-order.sh>

Output with <version>:

<paste output>
````

**Additional program output to the terminal or log subsystem illustrating the issue**

```markdown
Where this was found: a Raspberry Pi 4 in a car, without an RTC. Power is cut
at every engine stop, so every boot's system journal is disposed at the start
of the next boot. The root filesystem is read-only (overlay), so
/var/lib/systemd/timesync/clock stays at the same date and the clock starts
there on every boot; journald flushes to /var/log/journal ~9 s into boot,
before the time is corrected. With SystemMaxUse=512M reached (507M used),
9 of the last 12 boots had no system entries left at all, while journal files
from weeks earlier were still on disk.

We have only seen this with our read-only root, which makes the stale clock
extreme. We would expect the same on other RTC-less devices that lose power
before the clock is saved, but we have not tested that.

A possible fix: in journal_directory_vacuum(), read the header of a
`*.journal~` file (journal_file_empty() already reads `n_entries` from it) and, when it looks
valid, order by its `tail_entry_realtime`, or by seqnum when the `seqnum_id`
matches other files, falling back to the name otherwise. The head of a boot
can carry the stale clock too, so `head_entry_realtime` alone would not be
enough. Would a PR along these lines be welcome, and which key would you
prefer?
```

### 本文を書くときに守ること

- 自分の構成（overlayfs で clock ファイルが更新されない）が症状を極端にして
  いることは、隠さず書いてある。「誰にでも起きる」とは書かない
- 2 の結果で Pi の `Head realtime` が正しかったら、最後の段落の「head では
  足りない」は消す。**見たものだけ書く**
- 修正案は質問の形にしてある。メンテナが別の直し方を好むことは普通にある
