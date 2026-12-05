# WebKit — メーターで回避している SVG の挙動（種まき）

メーター（cog = WPE WebKit）で 3 つの書き方を避けている。それぞれに WebKit の
バグがある。まず `svg-compat.html` で **今の WPE と Safari で本当に効かないのか**
を確かめるところから。

## メーターの回避策と WebKit のバグ（2026-12-05 に Bugzilla で確認）

| メーターで避けていること | WebKit のバグ | 状態 |
|---|---|---|
| SVG の子要素に CSS `filter` を付ける（→ SVG の `<filter>` と複製で光らせる） | [246106](https://bugs.webkit.org/show_bug.cgi?id=246106) [Filters] CSS filters are not applied to SVG elements | 2022-10 から NEW、担当なし。Apple 内部にも登録 (InRadar)。テストケースは他の人が添付済み、パッチなし。コメントにある回避策は「SVG の `<filter>` で書く」（メーターと同じ）と「ルートの svg に付ける」 |
| SVG の `text` に `text-shadow`（→ 同じ text を下に敷く） | [139810](https://bugs.webkit.org/show_bug.cgi?id=139810) 複数の影が崩れる、[317830](https://bugs.webkit.org/show_bug.cgi?id=317830) stroke 付きで字に穴が開く (2026-06、WPT の失敗の原因) | **Safari は SVG の text-shadow を描いてはいる**（317830 は「影は出るが stroke の部分に穴が開く」という報告で、Safari の描画が添付されている）。メーターの「WebKit 未対応」は古いか WPE だけの話かもしれない |
| CSS の `d` を transition する | [234227](https://bugs.webkit.org/show_bug.cgi?id=234227) Support CSS d property for SVG | NEW。2025-08 のコメントでは「実装はあるが Speedometer の性能の問題で既定では有効にできない」 |

関係しそうな大元: [90738](https://bugs.webkit.org/show_bug.cgi?id=90738)
Harmonize HTML & SVG rendering（ASSIGNED、SVG の描画を HTML と同じ層の仕組みに
載せ替える長期の作業。「SVG の filter を任意の箱に」が目標に入っている）。
246106 がここで直るのかは**確かめていない。**

## 確かめ方

**Mac の Safari:** `contrib/webkit/svg-compat.html` をそのまま開く。各行の右端が
期待どおりの見た目。左の 2 つが同じに見えれば効いている。先頭に UA が出る。

**車の Pi（停車中に）:** キオスクの上に一時的に別の cog を開いて撮る。

```bash
scp contrib/webkit/svg-compat.html laurel@pi-obd-meter.local:/tmp/
ssh laurel@pi-obd-meter.local
XDG=/run/user/$(id -u); WL=$(basename "$(ls "$XDG"/wayland-* | grep -v '\.lock$' | head -1)")
WAYLAND_DISPLAY=$WL XDG_RUNTIME_DIR=$XDG cog --platform=wl file:///tmp/svg-compat.html &
sleep 8
WAYLAND_DISPLAY=$WL XDG_RUNTIME_DIR=$XDG grim /tmp/svg-compat-wpe.png
kill %1
dpkg -l | grep -iE 'wpe|cog'      # WPE と cog の版
```

撮った画像と版をここに残す。Chromium で描いた見本は 3 行とも右端と同じになる
（2026-12-05、Chromium 158）。

## 結果で次の一手が変わる

- **text-shadow が Pi で効いていた** → メーターの「複製を敷く」回避策を外せる
  かもしれない（メーター側の改善。上流への用事は無い）。穴が開くなら 317830 と
  同じ症状
- **WPE だけ Safari と違う** → WPE 固有の報告になる。Pi 4 + WPE の実機を持って
  いる人は少ないので、これは出す価値がある
- **どちらも効かない** → 既知。「+1」は書かない。新しい情報（WPE の版、ARM、
  描画の経路）があるときだけコメントする

## Committer になる道（公式の決まり、2026-12-05 に webkit.org で確認）

[Commit and Review Policy](https://webkit.org/commit-and-review-policy/):

> Normally a potential Committer would be nominated once they have submitted
> around 10-20 good patches, shown good judgment and understanding of project
> policies, and demonstrated good collaboration skills.

- レビュアーが推薦し、ほかのレビュアー 2 人が賛成して決まる（計 3 人）。
  1 人のレビュアーとだけやり取りしていても推薦されない
- テスト・バグ整理・ドキュメントなどコード以外の大きな貢献でも、本数に
  届かずに推薦されることがある

[AI Tool Use Policy](https://webkit.org/webkit-ai-tool-use-policy/): AI は使って
よい。ただし自分の名前で出すものは全部理解していること、PR は自分でテスト
すること、足した回帰テストが「修正なしで落ち、修正ありで通る」と確かめること。

出し方: Bugzilla でバグを選ぶか立てる → `Tools/Scripts/git-webkit setup` →
GitHub の WebKit/WebKit へ PR（[Contributing Code](https://webkit.org/contributing-code/)）。

**246106 そのものは最初の 1 本には重い**（直す場所が SVG の描画エンジン本体）。
最初の数本は、確かめた結果から出てくる小さなもの（WPE 固有の不具合、テストの
期待値）から。
