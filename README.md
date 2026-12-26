# KurokoRec（クロコレック）

ブラウザだけで画面を録画し、編集して、アップロード上限に収まるGIFや動画に書き出すWebアプリです。録画に映り込んだこのアプリ自身は、自動でカットします。名前は、舞台の上にいても「見えない」約束の黒子（くろこ）から取りました。

**開く: https://github30.github.io/opus56-stg/**（日本語・English・简体中文・한국어・Tiếng Việt）

*Screen recorder, editor and GIF/video exporter that runs entirely in the browser, cuts itself out of the footage and lands just under the upload limit you pick. The site is available in five languages; this document is in Japanese.*

![編集画面](public/screens/desktop.png)

## できること

- **録画**: 画面、ウィンドウ、タブ、カメラ、ホワイトボード。システム音声とマイクも録れます。手元の動画、GIF、連番画像も開けます。
- **編集**: カット、トリミング、クロップ、回転、速度変更、モザイク・ぼかし・塗りつぶし、文字・矢印・枠・スポットライト。隠したものがスクロールで動けば、カバーも追いかけます。すべて元に戻せます。
- **書き出し**: GIF、MP4、WebM、アニメーションWebP、APNG。GitHub（有料プランの動画は100 MB）、Qiita、Zenn、X、Discord、Notionの上限か、好きなMB数を選ぶと、収まる範囲でいちばんきれいな設定を探します。
- **保存**: ファイルやフォルダーを選んで直接保存（File System Access API）。使えないブラウザーではダウンロードになります。
- **続きから**: 最近の5件の作業はブラウザーに残り、オフラインでも使えます。録画は1秒ごとにディスクへ書き込むので、途中でタブが落ちたりディスクがいっぱいになったりしても、そこまでの分が残ります。PWAとしてインストールすると全画面で開きます。
- **AI（任意）**: 個人情報を探して隠す、手順の字幕を付ける、タイトルと代替テキストを書く、言葉で編集を頼む。

## しくみ

### 自分を映さない

録画中、このアプリの画面は全面が歌舞伎の幕と同じ三色の縞になります。録画エンジンはこの縞を目印に、映っている時間を見つけて切り落とします（`src/recorder/curtain.ts`、`autocut.ts`）。

- 倍率が変わっても、ほかのウィンドウに一部が隠れていても見つけます。
- ほとんどの時間に映っていて、切ると何も残らないときは、縞の部分だけを塗りつぶします。
- 別のタブやウィンドウだけを録ったときは、停止ボタンを押しに戻る間の時間を切ります。
- 自動カットも普通の編集なので、元に戻せます。

### 上限ぎりぎりに収める

実際にファイルを作って重さを量りながら、解像度・フレームレート・画質の組み合わせを絞り込みます（`src/export/search.ts`）。予測には、それまでの結果から学ぶガウス過程を使います。上限を超えたものは渡しません。各サービスの上限と出典は `src/export/limits.ts` にあります（2026年12月26日に確認）。

- **WebM**: ビットレートではなく、量子化の粗さをコマごとに直接指定します。画面録画は止まっている部分が多いので、同じ容量でも文字がずっとはっきり残ります。指定を無視するブラウザー（Firefox）は、小さな絵で試して見分け、ビットレートに切り替えます。
- **縮小**: 2倍か4倍の大きさで描いてから、半分ずつ平均します。ブラウザーに一度で縮小させると画素が間引かれ、細い線が消えたり文字の太さが揃わなかったりするためです。

### 速さ

- **Rust → WebAssembly SIMD**: 差分の検出、減色、LZW圧縮、PNGフィルター、動きの追跡（`kernel/`）。同じ結果を1バイト単位で返すTypeScript版が `src/engine/reference/` にあり、テストで見比べます。WebAssemblyが使えないときは、このTypeScript版で動きます。
- **Web Worker**: 描画と圧縮を複数のコアに分けます。
- **AudioWorklet**: 録音は専用のスレッドで受け取ります。ページの処理が立て込んでいても、音は途切れません。
- **WebGPU**: フレームの差分検出に使います。使うのは、最初の数コマで実際に試して速かったときだけです。

4コアの仮想マシン（GPUなし）で測ると、1280×800の画面録画14秒をGIFにする時間は7.5秒から2.4〜2.9秒に、全面が動き続ける6秒の映像では31秒から6.4〜7.9秒になりました。比較の相手は、Rust化する前の自分自身です。実物のGPUでの速さは、まだ測れていません。

描画の方法は、開発者ツールで固定できます。

```js
localStorage.setItem('kr.drawing', 'cpu') // または 'gpu'。removeItem で自動に戻る
```

## AI機能とプライバシー

録画、編集、書き出しはすべて端末の中で行います。外に出るのは、AI機能を使ったときに、送る前に画面で確認した静止画だけです。

| | 自分の `GEMINI_API_KEY` | 無料モード（キーなし） |
| --- | --- | --- |
| 送り先 | Google（ブラウザーから直接） | 中継サーバー（`worker/`）を通してGoogle |
| モデル | 選べる（初期値はGemini 3.5 Flash Lite） | Gemini 3.5 Flash Lite |
| 個人情報を探す機能 | 使える | 使えない |
| 使えない地域 | Googleの提供地域による | 欧州経済領域、スイス、イギリス |
| 回数 | キーの上限まで | 同じ回線から1分に6回、1日に40回まで |

無料モードの制限は、無料枠の[Gemini APIの規約](https://aistudio.google.com/docs/terms)によるものです。無料枠で送った内容はGoogleが製品の改善に使うことがあり、機密情報や個人情報は送れません。AI機能は18歳以上の方が対象です。

キーはタブを閉じると消えます。「記憶する」を選んだときだけブラウザーに残りますが、その場合は同じ `github30.github.io` にあるほかのページからも読めます。

## 動作環境

- **録画**: パソコン版のChrome、Edge、Firefox。Firefoxは162で、録画から書き出しまで確認しました。
- **古いバージョン**: ChromeとEdgeは111以降、Safariは16.4以降が対象です。Chromium 112で、録画（画面は模擬映像）から書き出しまで確認しました。
- **Safari**: 同じエンジンのLinux版（WebKitGTK）では動きましたが、Safariそのものでは未確認です。
- **スマートフォンとタブレット**: 画面の録画はできませんが、ファイルを開いて編集と書き出しができます。

## 開発

Node.js 22.18以上が必要です。Rustは `kernel/` を変えるときだけ使います。

```bash
npm install
npm run dev
```

| コマンド | 内容 |
| --- | --- |
| `npm run build` | 型を検査し、5言語のページを `dist/` に書き出す |
| `npm run preview` | `dist/` をGitHub Pagesと同じ形で配信する（http://localhost:4173/） |
| `npm test` | 単体テスト。書き出したGIFを別の実装で読み直して確かめるため、`ffmpeg` が必要 |
| `npm run e2e` | ブラウザーでのテスト。先に `npm run build` と、初回だけ `npx playwright install chromium` が必要 |
| `npm run lighthouse` | Lighthouseで全言語を測り、100点でない項目があれば失敗する。URLを渡すとそのサイトを測る |
| `npm run build:kernel` | Rustのカーネルを作り直す |
| `npm run assets` | アイコン、OGP画像、スクリーンショットを描き直す |

テストに使う動画は `tests/media/make.mjs` で作っています。

### 公開

`main` に入ると、`.github/workflows/site.yml` がテストをすべて通したうえでGitHub Pagesに公開し、公開されたページをLighthouseで測ります。初回だけ、リポジトリの Settings → Pages → Source を「GitHub Actions」にしてください。

別のアドレスに置くときは、ビルド時に `SITE_ORIGIN` と `BASE_PATH` を指定します。

```bash
SITE_ORIGIN=https://example.com BASE_PATH=/ npm run build
```

### 無料モードの中継サーバー

`worker/` はCloudflare Workersで動きます。キーはWorkerのシークレットにだけ置き、画像は保存も記録もしません。別のアドレスのサイトから使うときは、`worker/index.ts` の `PAGES` にそのアドレスを足し、`VITE_AI_RELAY` に中継サーバーのURLを指定してビルドします。

```bash
npx wrangler secret put GEMINI_API_KEY --config worker/wrangler.jsonc
```

```bash
npm run deploy:worker
```

中継サーバーは、答えを確かめてから決まった形で返します。`worker/` や `shared/` でその形を変えたときは、サイトを公開する直前に中継サーバーを配備してください。版がずれている間は、無料モードのAIが「回答を読み取れませんでした」と表示します。

## 構成

| 場所 | 内容 |
| --- | --- |
| `src/recorder/` | 録画と、自分自身の検出 |
| `src/editor/` | タイムライン、プレビュー、編集操作 |
| `src/export/` | 書き出し、サイズの探索、保存 |
| `src/engine/`、`kernel/` | 計算の中心部（TypeScript版とRust版） |
| `src/ai/`、`shared/`、`worker/` | AI機能と中継サーバー |
| `src/storage/` | 作業の保存 |
| `src/i18n/`、`src/home/`、`scripts/` | 5言語の文章、トップページ、静的ページの生成 |

## 使っているもの

動画の読み書きに [Mediabunny](https://github.com/Vanilagy/mediabunny)（MPL-2.0）、画面に [Preact](https://github.com/preactjs/preact)（MIT）を使っています。ライセンスの全文は、公開したサイトの `licenses.txt` にあります。
