ITU-T G.227 疑似音声信号発生器
==============================

無線機の特性試験の試験方法に登場する「疑似音声信号発生器」を WebAudio で実現します。

「擬似音声発生器は、白色雑音をＩＴＵ－Ｔ勧告Ｇ．227の特性を有するフィルタによって帯域制限したものとする。」

## 仕組みや利用技術

WebAudio で音声を生成しています。白色雑音を生成するために <a href="https://caniuse.com/mdn-api_audioworkletnode">AudioWorkletNode</a> を使用しています（主要ブラウザで広くサポート）。

**注意**: AudioWorklet は HTTPS 環境または localhost でのみ動作します。

### 主な機能

- **サンプルレート非依存の動的フィルタ設計**: ブラウザ上で実行環境のサンプルレート（44.1k / 48k / 88.2k / 96k / 192kHz 等）に合わせて G.227 フィルタ係数を動的生成
- **スペクトラム表示**: 20Hz〜20kHz 対数スケール、DPR 対応、対数ビンパワー集約（`1/24 oct` / `1/12 oct` / ピクセル幅 / 生 FFT）、線形パワー時間平均（Welch 的平均）トレース、電話音声帯域の網掛け、ITU-T G.227 理論曲線と ±2dB 許容帯のオーバーレイ、ピークホールド・時間平均リセット（`R` キー対応）
- **測定器向け表示・保護**: RMS / Peak の dBFS 表示、クレストファクタ（dB）表示、クリッピング警告（ピーク ≥ 1.0 / 0 dBFS 超過）
- **基準電圧校正（任意）**: 基準ゲインと実測電圧（mVrms）を入力すると推定出力電圧を併記（`localStorage` に保存）
- **WAVファイル書き出し**: ブラウザ UI（Web Worker による非同期生成・進捗／キャンセル対応）または CLI（`npm run generate:wav`）からチャンク／ストリーム処理で 16/24-bit モノラル PCM（16-bit は TPDF ディザ付き）および 32-bit IEEE float WAV を生成
- **PWA オフライン対応**: Service Worker + Web App Manifest に加え、Vue 3 本番ビルドを `vendor/` にローカル同梱し外部 CDN 依存ゼロで動作

## 測定器としての使用方法

実際の無線機測定に使用する場合は、以下のガイドを参照してください：

- **[測定器としての使用ガイド](./MEASUREMENT_GUIDE.md)** - DAC選定、校正方法、セットアップ手順

## ITU-T G.227 のフィルタ設計

<img src="./docs/G.227-curve.png">

ITU-T G.227 記載のアナログフィルタを厳密に因数分解し、双一次変換による2次セクション（SOS）×2段のデジタルIIRフィルタと97タップの対称FIRフィルタで補正しています。設計手法の検証は Jupyter Notebook で行い、同じアルゴリズムを [g227-filter.js](./g227-filter.js) に実装してブラウザ実行時に `AudioContext.sampleRate` に応じて係数を動的生成しています。

理論特性に対する誤差（RMSE）:

| 帯域 | 44100Hz | 48000Hz | 96000Hz |
|------|---------|---------|---------|
| 10Hz〜ナイキスト | 0.024 dB (0.27%) | 0.021 dB (0.24%) | 0.012 dB (0.13%) |
| G.227 Figure 2 範囲 (50Hz-10kHz) | 0.003 dB (0.03%) | 0.002 dB (0.03%) | 0.001 dB (0.01%) |
| 電話音声帯域 (300Hz-3.4kHz) | 0.002 dB (0.02%) | 0.002 dB (0.02%) | 0.001 dB (0.02%) |

帯域別総パワー誤差（理論値とのエネルギー比）:

| 帯域 | 44100Hz | 48000Hz | 96000Hz |
|------|---------|---------|---------|
| 10Hz〜ナイキスト | +0.0000 dB (+0.000%) | +0.0000 dB (+0.000%) | +0.0000 dB (+0.000%) |
| G.227 Figure 2 範囲 (50Hz-10kHz) | +0.0000 dB (+0.000%) | +0.0000 dB (+0.000%) | +0.0000 dB (+0.000%) |
| 電話音声帯域 (300Hz-3.4kHz) | +0.0003 dB (+0.008%) | +0.0003 dB (+0.007%) | +0.0002 dB (+0.004%) |

- https://nbviewer.jupyter.org/github/cho45/pseudo-audio-signal/blob/master/docs/03-iir-fir.ipynb

## 実装アーキテクチャ

### 信号処理フロー

```
White Noise → SOS IIR Filter → FIR Filter → Gain Normalization → Output
Generator     (2nd x 2 stages)   (97 taps)    (RMS = 1.0 ref)
   |                |                |               |
AudioWorklet   filter.sos       filter.fir   filter.normalizationFactor
                      └──── g227-filter.js ────┘
```

### 雑音発生方式

ホワイトノイズ生成には **Box-Muller変換** を使用し、正規分布に従う高品質な雑音を生成しています。

### フィルタ係数

実行時は [g227-filter.js](./g227-filter.js) の `designG227Filter(audioContext.sampleRate)` によって、44.1k / 48k / 88.2k / 96k / 192kHz など任意のサンプルレートに対応する係数をその場で算出します。

`coeffs.json` はリポジトリには含めず、必要に応じて [scripts/generate_coeffs.js](./scripts/generate_coeffs.js) で生成します（`npm run generate:coeffs` または `--stdout`）。CI では以下のようにパイプで直接 `scripts/verify_coeffs.py --test --input -` に渡して理論特性との誤差を検証しています：

```bash
node scripts/generate_coeffs.js --stdout | uv run --python 3.12 --with numpy --with scipy scripts/verify_coeffs.py --test --input -
```

### WebAudio API実装

```javascript
import { designG227Filter } from './g227-filter.js';

const sr = audioContext.sampleRate;
const filter = designG227Filter(sr);

// IIRフィルタ (2次セクション SOS × 2段)
const iirFilter1 = audioContext.createIIRFilter(filter.sos[0].num, filter.sos[0].den);
const iirFilter2 = audioContext.createIIRFilter(filter.sos[1].num, filter.sos[1].den);

// FIRフィルタ (畳み込み)
const firBuffer = audioContext.createBuffer(1, filter.fir.length, sr);
firBuffer.getChannelData(0).set(filter.fir);
const firFilter = audioContext.createConvolver();
firFilter.normalize = false;
firFilter.buffer = firBuffer;
```

この2段階のフィルタリングと Parseval の定理に基づく正規化係数（`filter.normalizationFactor`）により、ITU-T G.227の理論特性を高精度で実現しています。

### メータ AudioWorklet

ライブメータは [`meter-core.js`](./meter-core.js)、[`meter-processor.js`](./meter-processor.js)、[`meter-node.js`](./meter-node.js) に分離しています。メータは G.227、波形生成、WAV、Vue UI などのプロジェクト固有コードに依存せず、任意のAudioContextグラフへパススルーノードとして接続できます。

`meter-core.js` は複数チャンネルのサンプルを集計し、送信間隔ごとの RMS・平均絶対値・ピーク、設定可能なスライディングウィンドウ RMS・ピーク、累積クリップサンプル数を算出します。ブラウザ側のメインスレッドは統計だけを受け取るため、`requestAnimationFrame` の速度やタブの可視性に左右されないサンプルベースの計測を提供します。

## 開発・テスト

```bash
# ローカルサーバ起動
npm run serve

# ユニットテスト (Node.js)
npm run test:unit

# 全テスト (ユニットテスト + Playwright E2E / OfflineAudioContext 検証)
npm test

# coeffs.json のローカル生成（必要な場合のみ / gitignore 対象）
npm run generate:coeffs

# WAV ファイルの生成 (例: 48kHz / 60秒 / -20dB / 24bit)
npm run generate:wav -- --sr 48000 --duration 60 --gain -20 --bits 24 -o g227.wav
```

## 参考資料

 * <a href="https://www.tele.soumu.go.jp/resource/j/equ/tech/betu/35.pdf">別表第三十五 証明規則第２条第１項第12号に掲げる無線設備の試験方法</a> (アマチュア無線機の試験方法)
 * <a href="https://www.itu.int/rec/T-REC-G.227-198811-I/en">ITU-T Recommendation G.227</a>
