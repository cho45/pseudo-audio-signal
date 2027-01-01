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

- [x] **G.227 フィルタ係数のブラウザ側 JS 動的生成**:
  - 4次アナログ伝達関数の双一次変換（固定基底多項式）を純粋 JS で実装
  - 補正 FIR（97タップ Type-I 実偶対称）を余弦和 + 修正ベッセル関数 $I_0$（Kaiser 窓 $\beta = 8.0$）で直接計算
  - Parseval に基づく RMS 正規化係数を算出
  - 32k / 44.1k / 48k / 88.2k / 96k / 192kHz 等、任意の DAC サンプルレートで自動・高精度（約 10ms・50Hz–10kHz RMSE 0.001–0.003 dB）に対応
- [x] **スペクトラム表示の改善**:
  - X 軸の表示範囲を 20Hz–20kHz の対数スケールへ改善（1–50Hz に横幅の約 40% が消費される問題を解消）
  - ITU-T G.227 理論曲線（および許容範囲目安）をグリッド層にオーバーレイ描画
  - ピークホールドのリセットボタン追加
- [x] **測定器表示の強化**:
  - 実サンプルレート・適用フィルタ情報の常時表示
  - Peak の dBFS 表示とクレストファクタ（dB）の追加
  - 任意の基準電圧校正機能（例: `-20 dBFS = 100 mVrms` を入力すると推定出力電圧 `mVrms` を併記）
- [x] **検証基盤・スクリプト整合（フェーズ 3 から前倒し完了）**:
  - `OfflineAudioContext` によるブラウザ実フィルタ周波数特性 E2E テスト（44.1k / 48k / 96kHz）
  - `scripts/generate_coeffs.js` の作成と CI 連携、`scripts/generate_coeffs.py` / `scripts/verify_coeffs.py` の `include_nyquist=True`・`irfft`・台形則整合
  - `README.md` / `MEASUREMENT_GUIDE.md` / `scripts/README.md` の最新化

---

## フェーズ 3: 軽整備・オフライン運用・WAV 書き出し

効果 × コスト × リスクで再評価し、3a / 3b / 3c と見送り項目に整理。

### フェーズ 3a: 軽整備・テスト高速化・残存不整合の整理

- [ ] **Playwright テスト高速化**: `waitForTimeout(3000/5000)` を `expect.poll()` に置換して実行時間短縮・フレーク低減
- [ ] **`noise-node.js` の独立モジュール化**: `Function.toString()` + `Blob URL` をやめ、`noise-processor.js` として独立 ES モジュール化（CSP 対応・DevTools デバッグ性向上）
- [ ] **`applySetting()` 内の `console.log` 整理**: ゲイン調整のたびに出力される不要ログを削除または整理
- [ ] **`scripts/calculate_power_error.py` のパス修正**: `coeffs.json` の相対パス読み込みを `SCRIPT_DIR` 基準に修正
- [ ] **`docs/README.md` の更新**: 削除済み `calculate_rms_normalization.py` への言及と旧 RMSE 数値を最新状態に同期
- ※ **維持**: 停止時にスペクトラム canvas の最終フレームが残る挙動は現状のまま維持する

### フェーズ 3b: オフライン運用・PWA（要検討）

Vue 3 は維持する（Vanilla JS 化は見送り）。

- [ ] **方針 A（第1候補）**: PWA（Service Worker + Web App Manifest）でオフラインキャッシュ化。Vue 3 は CDN 経由のまま SW でキャッシュ（CORS / クロスオリジン応答のキャッシュ方針・更新時のキャッシュ無効化・初回オンライン必須や CI の外部依存について要検討）
- [ ] **方針 B（次点）**: Vue 3 のローカル同梱（+ システムフォント化）で初回・CI 含め外部 CDN 非依存化（必要に応じ PWA と併用）

### フェーズ 3c: 機能拡張

- [ ] **G.227 疑似音声 WAV 書き出し機能**:
  - `g227-filter.js` を利用した JS での `.wav` 生成（Node.js CLI スクリプト `scripts/generate_wav.js`、および／またはブラウザ UI からの WAV ダウンロード）
- [ ] （任意）**メータ専用 `AudioWorklet`**: サンプル単位の厳密な True Peak / Clip Count / True RMS 計測（DSP 本体は触らず出力段に計測用ノードを追加）

### 見送り（対象外）

- **Vanilla JS 化**: 保守スタイルの変更が大きく、E2E も安定しているため見送り
- **IIR + FIR の DSP 本体の `AudioWorklet` 移植**: ブラウザネイティブ `IIRFilterNode + ConvolverNode` が 44.1k / 48k / 96kHz すべてで `< 0.05 dB` を達成済みのため見送り
- **Python 4 スクリプトの G.227 式共通モジュール化**: JS (`g227-filter.js` + `scripts/generate_coeffs.js`) が正になったため不要
