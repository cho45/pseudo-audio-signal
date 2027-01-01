# プロジェクト改善計画 (pseudo-audio-signal)

本ドキュメントは、プロジェクト全体（Web アプリ・DSP 設計・WAV 生成・PWA・テスト・スクリプト・CI）に対するレビュー結果をもとに、残存バグ・アーキテクチャ改善案・無線機測定器としての UX 強化項目を整理したものです。

---

## 1. 残存バグ・不整合修正と依存関係の軽量化（最優先）

低コストかつ効果の高い修正・整理項目。

- [ ] **起動エラーの UI 通知 (`script.js`)**
  - `toggleStartStop()` が `async` な `this.start()` を `catch` せずに呼んでいるため、非 HTTPS 環境（`audioWorklet` 未対応）やデバイス初期化失敗時に UI 上に何も表示されず `UnhandledPromiseRejection` になる問題を修正する
  - 例外を捕捉し、画面上の警告バナーに原因を表示する
- [ ] **Vue 3 の本番ビルド化・外部通信ゼロ化 (`index.html` / `sw.js`)**
  - 開発ビルド `vue.esm-browser.js`（未圧縮・約 520 KB）から本番ビルド `vue.esm-browser.prod.js`（約 130 KB）へ切り替える
  - もしくは `vendor/` にローカル同梱し、Google Fonts もシステムフォント + `font-variant-numeric: tabular-nums` に置き換えることで、閉域ラボ環境でも初回から完全オフライン動作させ、`sw.js` での外部 CDN 取得失敗時にローカル資産プリキャッシュまで失敗するリスクと SRI ハッシュの二重管理を解消する
- [ ] **ノイズ系クリッピング目安の見直しと事前警告 (`index.html` / `script.js`)**
  - ガウス雑音は 48 kHz で 0.3 秒に 1 回 $4\sigma$（+12 dB）、60 秒で $5.45\sigma$（+14.7 dB）に達するため、安全目安を `-12 dB` 超から **`-15 dB` 以下**（60 秒基準）へ改定する
  - `+10 dB` オフセット込みの実効ゲインに対する事前ヘッドルーム警告を追加する
- [ ] **`sineCustom` 周波数上限のナイキスト連動 (`script.js` / `wav-generator.js`)**
  - 周波数クランプ上限を `20000 Hz` 固定から `Math.min(20000, sampleRate / 2)` に変更し、`sampleRate < 40000`（例: 32 kHz）環境でのエイリアシング（折り返し）を防止する
- [ ] **実効ゲイン表示の整合 (`index.html` / `script.js`)**
  - `+10 dB` オフセット ON 時や範囲外入力時にも、`gainValueRate` ではなく実際に適用される `effectiveGainRate`（実効 dB / 倍率）を UI 上に明示表示し、入力値・読み上げ値との食い違いを解消する
- [ ] **不要リソース参照・フォント指定の整理 (`index.html`)**
  - 存在しない `/favicon.ico` へのリンク（毎回 404）を削除する
  - Google Fonts URL に含まれていない `'Roboto Mono'` の指定を整理する
- [ ] **`analyser.smoothingTimeConstant` の明示設定 (`script.js`)**
  - `calcAnalyserG227ExpectedDb()` の前提である `smoothingTimeConstant = 0.8` を明示設定し、ブラウザ既定値への暗黙依存を排除する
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

- [ ] **メータ専用 `AudioWorklet` の導入**
  - `requestAnimationFrame` 依存の読み取り（フォアグラウンドでの約 10 回重複カウント、バックグラウンドタブ・スリープ時の 1 fps 以下スロットリングによる 80% 超のクリッピング見逃し）を解消する
  - DSP 本体は触らず出力段に分岐接続し、サンプル単位の True RMS / True Peak / 累積クリップサンプル数を常時監視する
- [ ] **出力 DAC のアプリ内直接選択 (`AudioContext.setSinkId()`)**
  - 対応ブラウザで USB DAC を明示選択できるようにし、PC 内蔵スピーカーからの大音量ノイズ誤爆を防止する
  - デバイス変更時のサンプルレート変化にも追従する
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

1. **項目 1（最優先・低コスト・高効果）**: 起動エラー UI 通知、Vue 本番ビルド化／ローカル同梱、`customFreq` ナイキスト制限、クリッピング目安 `-15 dB` 改定、`effectiveGainRate` 表示、`/favicon.ico` 削除、`smoothingTimeConstant` 明示、CI の `git diff` 検証
2. **項目 2（高インパクト）**: G.227 フィルタの SOS 2段化、WAV 生成のチャンク処理＋Web Worker 化
3. **項目 3（測定器としての完成度向上）**: メータ専用 `AudioWorklet`、スペクトラム対数ビンパワー平均表示、`setSinkId()` 出力先選択、チャンネルモード切替、リファレンス記憶
