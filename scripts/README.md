# scripts/

フィルタ係数の生成・分析用スクリプト。

## 必要環境

- Node.js 20+（`generate_coeffs.js` 用）
- Python 3.12+
- uv（パッケージ管理）

## スクリプト一覧

| スクリプト | 説明 |
|-----------|------|
| generate_coeffs.js | `g227-filter.js` を使ってフィルタ係数を生成（`--stdout` でパイプ出力、`--output` でファイル出力） |
| generate_wav.js | `wav-generator.js` を使って G.227 疑似音声や正弦波を WAV ファイルに書き出し |
| verify_coeffs.py | 生成された係数の検証（理論特性との誤差評価、`--input -` で stdin 対応） |
| calculate_power_error.py | 帯域別総パワー誤差の計算・評価（`--input -` で stdin 対応） |
| fir_optimization_analysis.py | 【アーカイブ】初期検討時の FIR 係数長さ比較・可視化（旧設計式のまま） |

## 実行方法

### フィルタ係数の生成（Node.js / CI）

```bash
node scripts/generate_coeffs.js
# または
npm run generate:coeffs
```

任意の出力先を指定する場合は `--output <path>`、標準出力に出す場合は `--stdout`（または `--output -`）を渡す。`coeffs.json` はリポジトリ管理外（`.gitignore` 対象）。

### WAV ファイルの生成（Node.js）

```bash
node scripts/generate_wav.js --type pseudoAudio --sr 48000 --duration 60 --gain -20 --bits 24 -o out.wav
# または
npm run generate:wav -- --sr 48000 --duration 10 --gain -20
```

主なオプション: `--type` (`pseudoAudio` / `whitenoise` / `sine1000Hz` / `sine1500Hz` / `sineCustom`)、`--freq`、`--sr`、`--duration`、`--gain`、`--offset-10db`、`--bits` (`16` / `24` / `32`、32 は IEEE float)、`--no-dither`（16-bit 時の TPDF ディザ無効化）、`--seed`、`-o`/`--output`。

### フィルタ係数の検証

```bash
# テストモード（CI用、パイプ渡しで一時ファイル不要）
node scripts/generate_coeffs.js --stdout | uv run --python 3.12 --with numpy --with scipy scripts/verify_coeffs.py --test --input -

# 省略時は coeffs.json が無ければ自動で generate_coeffs.js --stdout を実行
uv run --python 3.12 --with numpy --with scipy scripts/verify_coeffs.py --test

# レポートモード（グラフ出力）
uv run --python 3.12 --with numpy --with scipy --with matplotlib scripts/verify_coeffs.py
```

- レポートモード: ITU-T G.227 理論特性との誤差を評価し、`scripts/verification_result.png` に出力
- テストモード: 基準値を超えた場合 exit code 1 を返す（CI向け）

### 帯域別総パワー誤差の評価

```bash
uv run --python 3.12 --with numpy --with scipy scripts/calculate_power_error.py
```

理論特性と実装フィルタ（SOS IIR+FIR）の帯域別総パワーを比較し、誤差を出力する（`--input -` で stdin からの読み込みにも対応）。

### FIR係数の最適化分析（アーカイブ）

※ 初期検討時のスクリプトで、旧設計式（`np.concatenate` + DC 正規化）のまま残しています。

```bash
uv run --python 3.12 --with numpy --with scipy --with matplotlib scripts/fir_optimization_analysis.py
```

以下の PNG ファイルが `scripts/` に出力される：

- `fir_optimization_analysis_44100.png`
- `fir_optimization_analysis_48000.png`

## 出力形式

`generate_coeffs.js` の出力形式：

```json
{
  "44100": {
    "sos": [
      { "num": [...], "den": [...] },
      { "num": [...], "den": [...] }
    ],
    "fir": [...],
    "normalization_factor": 6.697701437634263
  },
  "48000": {
    "sos": [
      { "num": [...], "den": [...] },
      { "num": [...], "den": [...] }
    ],
    "fir": [...],
    "normalization_factor": 6.987579969828808
  }
}
```
