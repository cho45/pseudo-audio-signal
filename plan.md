# プロジェクト改善計画 (pseudo-audio-signal)

本ドキュメントは、Webアプリ・DSP設計・Pythonスクリプト・テスト・ドキュメント全体に対するレビュー結果と、3段階の改善ロードマップをまとめたものです。

## 現状の強み

- **高精度なフィルタ設計**: ITU-T G.227 の伝達関数を 4次双一次IIR + 97タップFIR補正で近似し、50Hz–10kHz で RMSE 0.002 dB を達成
- **厳密な RMS 正規化**: Parseval の定理に基づくエネルギー正規化係数を `coeffs.json` に統合
- **実機運用ドキュメント**: `MEASUREMENT_GUIDE.md` に DAC 選定・校正手順・トラブルシューティングを整備
- **自動検証 CI**: Python 係数検証テストと Playwright E2E テストが GitHub Actions に統合済み

---

## フェーズ 1: バグ修正・測定の信頼性確保・アクセシビリティ改善

実際の無線機測定器として安全かつ信頼性高く動作させるための最優先修正。

### 対象項目チェックリスト

- [x] **停止中に設定変更すると勝手に音が出るバグの修正**: `applySetting()` が `isStarted` を確認するようガードし、Stop 中にゲイン/波形/オフセットを変更しても出力が再開されないようにする
- [x] **起動・停止のレースコンディション解消**: `coeffsPromise` を `mounted()` で同期代入し、`ensureAudioInitialized()` で初期化 Promise を排他制御。初期化中に停止された場合の割込みチェックを追加
- [x] **停止時のリソース解放**: `stop()` で 5ms フェードアウト後に `audioContext.suspend()` を呼び出し、`requestAnimationFrame` ループも停止して不要な CPU 消費を排除
- [x] **クリックノイズ防止**: `setTargetAtTime`（時定数 5ms）を使い、Start/Stop・ゲイン・波形・オフセット・周波数切替時のポップノイズを防止
- [x] **RMS / Peak 計測の正確化**:
  - `Math.max(...data)` をループによる絶対ピーク `max(|x|)` に変更（負側ピークの検出とスタックオーバーフロー回避）
  - 移動平均を「RMS の算術平均」から「二乗平均（パワー）の算術平均 → 平方根」へ修正し、イェンセンの不等式によるバイアスを解消
  - 固定 120 フレームではなく時間ベース（2秒間）のウィンドウへ変更し、高リフレッシュレート画面に対応
  - 設定変更時・再開時に計測履歴とピークホールドをリセット
- [x] **クリッピング検出と UI 警告**: `|x| >= 1.0`（0 dBFS 超過）をリアルタイム検出（2秒ラッチ）して警告バナーを表示。Gain 説明文を「0dB = RMS 1.0 基準」かつ波形ごとのクリッピング目安を含む正確な表現へ更新
- [x] **サンプルレート不一致の警告表示**: 実行環境の `sampleRate` と適用した `coeffs.json` のサンプルレートが異なる場合（例: 96kHz/192kHz 環境で 48kHz 係数が選択された場合）に警告バナーを表示（※動的生成による根治はフェーズ 2）
- [x] **スペクトラム計測バグ修正**:
  - `peakHoldData` のバッファ長を `data.length` (8192) から `frequencyBinCount` (4096) に修正（時間領域データの混入を解消）
  - DC ビン `i = 0`（`Math.log(0) = -Infinity`）をスキップし、`i = 1` から描画
  - グリッド描画の `ctx.beginPath()` 漏れとコメント誤記（`// -70` → `// -100`）を修正
- [x] **アクセシビリティ・HTML/CSS 修正**:
  - 60fps 更新で読み上げキューが詰まる `#measurement-status` の `aria-live="polite"` 要素を削除
  - `<meta name="viewport">` から `maximum-scale=1.0, user-scalable=no` を削除（WCAG 2.1 AA 対応）
  - `<html lang="ja">` を追加
  - `@media (max-width: 700px)` のデッド CSS `#canvas` を `.canvas` に修正
  - Google Fonts のプロトコル相対 URL を `https://` に変更し、未使用の `Material+Icons` を削除。非推奨の `<link rev="made">` を削除
  - ラジオボタン・チェックボックスにフォーカスが残っていても数字/矢印ショートカットが効くように `handleKeyDown` を改善（`Space` はボタン/入力系ではネイティブ動作を優先）
  - `ArrowUp` / `ArrowDown` の浮動小数点誤差を回避し、`gainValue` / `customFreq` に `v-model.number` を適用
- [x] **`noise-node.js` の改善**:
  - Box-Muller 変換で `Math.sqrt(-2 * Math.log(a))` と `2 * Math.PI * b` の重複計算を 1 回に削減
  - 変数名 `variance` → `stdDev`、`average` → `mean` に修正し、奇数長バッファへの境界ガードを追加
  - `context.audioWorklet.addModule(url)` 後に `URL.revokeObjectURL(url)` を `try ... finally` で呼び出してリークを解消
- [x] **リグレッションテスト追加 (`tests/app.spec.ts`)**: `pageerror` チェック、停止中設定変更、素早い Start/Stop 連打、クリッピング警告表示/消去、ラジオボタン選択後のキーボードショートカット動作を検証

---

## フェーズ 2: DSP のサンプルレート非依存化とスペクトラム表示刷新

事前計算済み `coeffs.json` への依存とサンプルレート不一致問題を根本解消し、測定器としての視認性を高める。

- [ ] **G.227 フィルタ係数のブラウザ側 JS 動的生成**:
  - 4次アナログ伝達関数の双一次変換（固定基底多項式）を純粋 JS で実装
  - 補正 FIR（97タップ Type-I 実偶対称）を余弦和 + 修正ベッセル関数 $I_0$（Kaiser 窓 $\beta = 8.0$）で直接計算
  - Parseval に基づく RMS 正規化係数を算出
  - 32k / 44.1k / 48k / 88.2k / 96k / 192kHz 等、任意の DAC サンプルレートで自動・高精度（約 10ms・50Hz–10kHz RMSE 0.001–0.003 dB）に対応
- [ ] **スペクトラム表示の改善**:
  - X 軸の表示範囲を 20Hz–20kHz の対数スケールへ改善（1–50Hz に横幅の約 40% が消費される問題を解消）
  - ITU-T G.227 理論曲線（および許容範囲目安）をグリッド層にオーバーレイ描画
  - ピークホールドのリセットボタン追加
- [ ] **測定器表示の強化**:
  - 実サンプルレート・適用フィルタ情報の常時表示
  - Peak の dBFS 表示とクレストファクタ（dB）の追加
  - 任意の基準電圧校正機能（例: `-20 dBFS = 100 mVrms` を入力すると推定出力電圧 `mVrms` を併記）

---

## フェーズ 3: 脱 CDN・オフライン完結・Worklet 統合・テストとスクリプト整理

保守性・オフライン運用性・自動検証の決定論性を引き上げる。

- [ ] **外部 CDN 依存の廃止**:
  - Vue 3 (`cdn.jsdelivr.net`) と Google Fonts 依存を排除し、依存ゼロの Vanilla JS + システムフォント構成へ移行
  - 60fps 描画ループからのリアクティブ差分コストを排除（数値テキスト更新を 10Hz 程度に間引き）
  - Service Worker / Web App Manifest を追加して PWA としてオフラインインストール可能にする
- [ ] **`AudioWorkletProcessor` の独立モジュール化と計測統合**:
  - `Function.toString()` + `Blob URL` をやめ、厳格な CSP にも対応した独立 ES モジュール化（Marsaglia polar 法による Box-Muller 高速化も検討）
  - サンプル単位の厳密な True RMS / True Peak / クリッピングサンプル数カウントを Worklet 側で計算
  - 必要に応じて 2段 Biquad (SOS, Float64) + 97タップ対称 FIR の畳み込みを Worklet に統合し、高サンプルレートでの数値安定性確保と `ConvolverNode` の実装差異排除を図る
- [ ] **テスト強化と WAV 書き出し**:
  - `OfflineAudioContext` にインパルスを入力し、FFT でブラウザ実装の G.227 周波数特性を数ミリ秒で決定論的に検証する E2E テストを追加
  - `waitForTimeout(3000/5000)` を `expect.poll()` に置換してテストを高速・安定化
  - `OfflineAudioContext` を使った G.227 疑似音声 WAV ファイル書き出し機能の追加
- [ ] **Python スクリプトとドキュメントの整理**:
  - 4 スクリプトに重複している G.227 伝達関数の定義を共通モジュールへ集約
  - `scripts/generate_coeffs.py` の周波数グリッド不整合を解消（`worN=2**15 + 1, include_nyquist=True` + `np.fft.irfft`）
  - `scripts/fir_optimization_analysis.py` の古い DC ゲイン正規化を最新方式に更新
  - `scripts/calculate_power_error.py` の `coeffs.json` 相対パス読み込みを `SCRIPT_DIR` 基準に修正
  - `scripts/verify_coeffs.py` の閾値コメント、`scripts/verification_result.png`、`docs/README.md`（削除済み `calculate_rms_normalization.py` への言及）、`scripts/README.md`（`normalization_factor` 未記載）を最新状態に同期
