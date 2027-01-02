# プロジェクト改善計画 (pseudo-audio-signal)

本ドキュメントは、プロジェクト全体（Web アプリ・DSP 設計・WAV 生成・PWA・テスト・スクリプト・CI）に対するレビュー結果をもとに、残存バグ・アーキテクチャ改善案・無線機測定器としての UX 強化項目を整理したものです。

---

## 1. 残存バグ・不整合修正と依存関係の軽量化（最優先）

低コストかつ効果の高い修正・整理項目。

- [x] **起動エラーの UI 通知 (`script.js`)**
  - `toggleStartStop()` が `async` な `this.start()` を `catch` せずに呼んでいるため、非 HTTPS 環境（`audioWorklet` 未対応）やデバイス初期化失敗時に UI 上に何も表示されず `UnhandledPromiseRejection` になる問題を修正する
  - 例外を捕捉し、画面上の警告バナーに原因を表示する
- [x] **Vue 3 の本番ビルド化・外部通信ゼロ化 (`index.html` / `sw.js` / `vendor/`)**
  - 本番ビルド `vue.esm-browser.prod.js`（3.5.17）を `vendor/` にローカル同梱し、Google Fonts もシステムフォント + `font-variant-numeric: tabular-nums` へ置換
  - 外部 CDN / フォント依存を完全に削除し、`sw.js` を同一オリジン資産のみに簡素化
- [x] **ノイズ系クリッピング目安の見直しと事前警告 (`index.html` / `script.js`)**
  - ガウス雑音は 48 kHz で 0.3 秒に 1 回 $4\sigma$（+12 dB）、60 秒で $5.45\sigma$（+14.7 dB）に達するため、安全目安を `-12 dB` 超から **`-15 dB` 以下**（60 秒基準）へ改定する
  - `+10 dB` オフセット込みの実効ゲインに対する事前ヘッドルーム警告を追加する
- [x] **`sineCustom` 周波数上限のナイキスト連動 (`script.js` / `wav-generator.js`)**
  - 周波数クランプ上限を `20000 Hz` 固定から `Math.min(20000, sampleRate / 2)` に変更し、`sampleRate < 40000`（例: 32 kHz）環境でのエイリアシング（折り返し）を防止する
- [x] **実効ゲイン表示の整合 (`index.html` / `script.js`)**
  - `+10 dB` オフセット ON 時や範囲外入力時にも、`gainValueRate` ではなく実際に適用される `effectiveGainRate`（実効 dB / 倍率）を UI 上に明示表示し、入力値・読み上げ値との食い違いを解消する
- [x] **不要リソース参照・フォント指定の整理 (`index.html`)**
  - 存在しない `/favicon.ico` へのリンク（毎回 404）を削除する
  - Google Fonts URL に含まれていない `'Roboto Mono'` の指定を整理する
- [x] **`analyser.smoothingTimeConstant` の明示設定 (`script.js`)**
  - Welch 平均導入時に `smoothingTimeConstant = 0` を明示設定済み（ブラウザ既定値への暗黙依存なし）
- [x] **CI 検証と旧スクリプトの整合 (`.github/workflows/ci.yml` / `scripts/`)**
  - `coeffs.json` と二重実装の `scripts/generate_coeffs.py` をリポジトリから削除し、`.gitignore` へ追加
  - `scripts/generate_coeffs.js --stdout` → `scripts/verify_coeffs.py --test --input -` のパイプ連携に変更（`verify_coeffs.py` / `calculate_power_error.py` も `coeffs.json` 不在時に自動で JS 生成を実行）
  - 旧設計式（`np.concatenate` + DC 正規化 `fir / np.sum(fir)`）のままの `scripts/fir_optimization_analysis.py` はアーカイブ扱いと明記し、`coeffs.json` 不在時フォールバックを追加

---

## 2. DSP・WAV 生成のアーキテクチャ刷新（高インパクト）

数値安定性・演算効率・大容量 WAV 書き出し耐性を根本から改善。

- [x] **G.227 フィルタの厳密因数分解と 2次セクション（SOS）×2段化 (`g227-filter.js` / `script.js`)**
  - G.227 アナログ伝達関数を厳密に因数分解し、4次直接形 IIR を 2次セクション（SOS）×2段へ分割する：
    $$H(p) = \frac{(p + 20)^2 (p^2 + 90p + 1)}{2(11p + 20)(23p + 20)(23p^2 + 45p + 23)}$$
  - 現行の「双一次変換 + 97タップ対称 FIR」の閉形式精度（0.002 dB）と全サンプルレートでの絶対安定性を維持したまま、4つの極が 870 Hz–1818 Hz に集中することに起因する高サンプルレート時の係数感度悪化だけを解消する（検証値: 192 kHz での float32 量子化誤差 **0.80 dB → 0.00033 dB**、約 2,400 倍改善）
- [x] **WAV 生成のチャンク処理・ストリーミング化 (`wav-generator.js` / `scripts/generate_wav.js`)**
  - 現状は UI 上限の 192 kHz / 300 秒（5,760 万サンプル）で `samples`・`raw`・`yIir` の `Float64Array` 3本（各約 460 MB）＋ 24-bit WAV バッファ（173 MB）＝ **合計約 1.55 GB** を同時確保するため、OOM クラッシュや長時間フリーズのリスクがある
  - 4096 サンプル単位のブロック処理（`Noise → SOS IIR → 対称 FIR → PCM 書き込み`）へ変更し、CLI はファイルへ逐次ストリーム書き出し化する（さらなる高速化が必要な場合はオーバーラップ・アド FFT 畳み込みを検討）
- [x] **ブラウザ WAV 書き出しの Web Worker 化 (`script.js`)**
  - 生成処理を Web Worker へ逃がし、進捗表示とキャンセルに対応してメインスレッドのフリーズ・再生中の音声途切れを防止する
- [x] **WAV 出力品質の強化 (`wav-generator.js`)**
  - 16-bit PCM 出力時の **TPDF ディザ**（小信号正弦波の量子化スプリアス低減）に対応する
  - **32-bit IEEE Float WAV**（`audioFormat = 3`）出力オプションを追加する

---

## 3. 測定器としての信頼性・UX 強化

実際の無線機試験（総務省 別表第三十五 等）の運用精度と作業効率を向上。

- [x] **メータ専用 `AudioWorklet` の導入**
  - `requestAnimationFrame` 依存の読み取り（フォアグラウンドでの約 10 回重複カウント、バックグラウンドタブ・スリープ時の 1 fps 以下スロットリングによる 80% 超のクリッピング見逃し）を解消
  - `meter-core.js` / `meter-processor.js` / `meter-node.js` の 3 層に分離し、単体テスト（`tests/meter-core.test.mjs`）と `sw.js`（`g227-signal-v3`）への追加まで完了
- [x] **メータ `AudioWorklet` のレビュー指摘対応（リアルタイム安全性・バグ修正・UI活用）**
  - **停止時のレースコンディション修正 (`script.js`)**: `meterNode.onmeter` に `if (!this.isStarted) return;` ガードを追加（`stop()` 後の 40 ms フェードアウト中や遅延配送メッセージで停止時の `0` 表示が非ゼロ値へ上書きされる問題を解消）
  - **オーディオレンダリングスレッドのリアルタイム安全性・性能改善 (`meter-core.js` / `meter-processor.js`)**:
    - `windowRing` の毎クォンタム `push({...})` / `shift()`（O(N) 配列シフト＋GC 誘発）および 2 重の全走査を、固定長 TypedArray リングバッファ（ゼロ GC・O(1) 更新）へ置換
    - `push()` 末尾での不要な `this.snapshot()` 呼び出しを削除
    - 送信時の 1 パス走査で `windowSumSq` を算出する方式に変更し、加減算ドリフトによる `Math.sqrt` の `NaN` リスクを完全に排除。`while` 終了条件も `ringCount > 1` に統一
    - 未使用フィールド／引数（`publishIntervalSeconds`, `cumulativeSumSq`, `cumulativeAbsSum`）、毎サンプルの不要な `Number()` 変換、および JSDoc の `true-peak` 表記（サンプルピークへ訂正）を整理
  - **累積クリップ数の UI 活用と残存整理 (`script.js` / `index.html`)**:
    - 累積クリップサンプル数（`clippedCount`）を `clips:` 行として UI 表示（クリップ発生時は赤太字で強調）
    - 残存デッドコード `this._msHistory` を削除し、`unmounted()` で `meterNode.onmeter` / `onmeterreset` を解放
  - **将来の出力チャンネル構成選択との整合 (`script.js`)**: `meterNode` を本線から並列分岐（無音 `GainNode(0)` 経由で `destination` 終端）する構成に変更済み
- [x] **出力 DAC のアプリ内直接選択 (`AudioContext.setSinkId()`)**
  - 対応ブラウザで USB DAC を明示選択し、PC 内蔵スピーカーからの大音量ノイズ誤爆を防止
  - デバイス切替時は `AudioContext` を再生成して選択 DAC のサンプルレートと G.227 フィルタ係数を追従させ、使用中デバイスの切断時（`devicechange`）は安全停止してシステム既定へ復帰
- [ ] **出力チャンネル構成の選択**
  - `L+R` / `L のみ` / `R のみ` / 擬似バランス（`L=+x, R=-x`）の切替に対応し、試験治具の片チャンネル使用やアンバランス DAC からの +6 dB 擬似バランス出力を支援する
- [x] **スペクトラム表示の対数ビンパワー集約・時間平均トレース**
  - 4096 ビンをそのまま `lineTo` する高域密集表示を改善し、ピクセル幅または 1/12–1/24 オクターブごとのパワー集約描画を追加する
  - 時間方向の線形パワー平均（Welch 的平均）トレースを追加し、G.227 理論曲線との一致度を一目で確認できるようにする
- [ ] **基準レベル記憶（リファレンス相対 dB 操作）**
  - 1000 Hz 正弦波で求めた基準ゲインをワンクリックで記憶し、疑似音声への切替や `+10 dB` 適用を相対 dB（例: `REF +10.0 dB`）で操作できるモードを追加する

---

## 見送り（対象外）

- **純 IIR 化による 97タップ FIR / `ConvolverNode` の撤去**
  - 検証の結果、以下のデメリットが確認されたため、SOS 2段化のみ採用し現行の「双一次変換 IIR + 97タップ対称 FIR」を維持する：
    - **精度低下**: 48 kHz で Fig.2 RMSE が 0.002 dB → 0.017 dB、全帯域 RMSE が 0.021 dB → 0.075 dB（最大 0.43 dB）へ悪化し、現行の CI（`verify_coeffs.py`）およびユニットテスト基準を下回る
    - **動的設計の複雑化・破綻リスク**: 因果フィルタ化にはスペクトル因数分解と非負制約が必要で、単純な最小二乗フィットでは 96 kHz / 192 kHz で悪条件化により $|B(\omega)|^2 < 0$ が発生しやすい
    - **頑健性と既存資産との整合性**: 現行方式の閉形式・全サンプルレートでの絶対安定性、および既存検証資産（`coeffs.json` / `verify_coeffs.py` / Notebook）との整合性を保つ方が堅実（WAV 生成速度はチャンク処理＋対称 FIR / 必要ならオーバーラップ・アド FFT と Web Worker 化で対応）

---

## 推奨着手順

※ 項目 1・項目 2・スペクトラム対数ビンパワー集約/Welch 平均・メータ `AudioWorklet`（レビュー指摘対応まで）・`setSinkId()` 出力先選択は完了済み。残りは測定器 UX の 2 項目のみ。

1. **出力チャンネル構成切替**: `L+R` / `L のみ` / `R のみ` / 擬似バランス（`L=+x, R=-x`）
2. **基準レベル記憶**: リファレンス相対 dB 操作モード
