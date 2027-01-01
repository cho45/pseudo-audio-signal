#!/usr/bin/env python3
"""
フィルタ係数の検証スクリプト
生成されたフィルタ係数が ITU-T G.227 理論特性に対してどの程度の誤差があるかを評価

使用方法:
  通常モード（グラフ出力）:
    python verify_coeffs.py
  テストモード（CI用、パイプ）:
    node scripts/generate_coeffs.js --stdout | python verify_coeffs.py --test --input -
  ファイル指定:
    python verify_coeffs.py --test --input path/to/coeffs.json

--input を省略した場合は ../coeffs.json が存在すればそれを読み込み、
無ければ `node scripts/generate_coeffs.js --stdout` を実行して取得する。
"""

import argparse
import json
import os
import subprocess
import sys

import numpy as np
from scipy import signal

# スクリプトのディレクトリを基準にパスを解決
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_COEFFS_PATH = os.path.join(SCRIPT_DIR, '..', 'coeffs.json')
GENERATE_COEFFS_SCRIPT = os.path.join(SCRIPT_DIR, 'generate_coeffs.js')
OUTPUT_PATH = os.path.join(SCRIPT_DIR, 'verification_result.png')


def load_coeffs(input_path=None):
    if input_path == '-':
        return json.load(sys.stdin)
    if input_path is not None:
        with open(input_path, 'r') as f:
            return json.load(f)
    if os.path.exists(DEFAULT_COEFFS_PATH):
        with open(DEFAULT_COEFFS_PATH, 'r') as f:
            return json.load(f)
    proc = subprocess.run(
        ['node', GENERATE_COEFFS_SCRIPT, '--stdout'],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)

# RMSE 基準値 (dB) - README記載値にマージンを加えた値
THRESHOLDS = {
    'full_band': 0.030,   # README: 0.024 dB
    'g227_fig2': 0.010,   # README: 0.003 dB
    'telephone': 0.010,   # README: 0.002 dB
}


def evaluate_performance(sr, sos, fir_coeffs):
    # ITU-T G.227 Theory
    f_m = np.linspace(10, sr/2, 2**15)
    p = 1j * f_m / 1000
    numerator = 18400 + 91238*p**2 + 11638*p**4 + p*(67280 + 54050*p**2)
    denominator = 400 + 4001*p**2 + p**4 + p*(36040 + 130*p**2)
    h_theory = np.abs(denominator / numerator)  # G.227 loss inverse

    # Actual Filter Response (SOS cascade * FIR)
    h_iir = np.ones_like(f_m, dtype=np.complex128)
    for sec in sos:
        _, h_sec = signal.freqz(sec['num'], sec['den'], worN=f_m, fs=sr)
        h_iir *= h_sec
    _, h_fir = signal.freqz(fir_coeffs, [1], worN=f_m, fs=sr)
    h_actual = np.abs(h_iir * h_fir)

    # Error calculation
    error_db = 20 * np.log10(h_actual / h_theory)

    def calc_stats(mask):
        err = error_db[mask]
        return {'max_error': np.max(np.abs(err)), 'rmse': np.sqrt(np.mean(err**2))}

    # Band definitions
    bands = {
        'full_band': (f_m >= 10),                        # 全帯域
        'g227_fig2': (f_m >= 50) & (f_m <= 10000),       # G.227 Figure 2 範囲
        'telephone': (f_m >= 300) & (f_m <= 3400),       # 電話音声帯域 (ITU-T G.711)
    }

    result = {'freq': f_m, 'error_db': error_db}
    for name, mask in bands.items():
        result[name] = calc_stats(mask)

    return result


def calculate_normalization_factor(sos, fir_coeffs):
    """周波数応答から正規化係数を計算（台形則による Parseval 積分）"""
    h_iir = np.ones(32769, dtype=np.complex128)
    for sec in sos:
        _, h_sec = signal.freqz(sec['num'], sec['den'], worN=32769, include_nyquist=True)
        h_iir *= h_sec
    _, h_fir = signal.freqz(fir_coeffs, [1], worN=32769, include_nyquist=True)
    h_combined = h_iir * h_fir
    weights = np.ones(len(h_combined))
    weights[0] = 0.5
    weights[-1] = 0.5
    mean_power = np.sum(weights * np.abs(h_combined)**2) / (len(h_combined) - 1)
    rms_output = np.sqrt(mean_power)
    return 1.0 / rms_output


def run_test(coeffs):
    """テストモード: 基準値を超えていないか検証"""
    all_passed = True

    for sr_str in ["44100", "48000"]:
        sr = int(sr_str)
        c = coeffs[sr_str]
        result = evaluate_performance(sr, c['sos'], c['fir'])

        print(f"Sampling Rate: {sr} Hz")

        # 正規化係数の検証
        stored_factor = c['normalization_factor']
        calculated_factor = calculate_normalization_factor(
            c['sos'],
            np.array(c['fir'])
        )
        factor_diff = abs(stored_factor - calculated_factor)
        factor_passed = factor_diff < 1e-10
        factor_status = "PASS" if factor_passed else "FAIL"
        print(f"  [{factor_status}] Normalization factor: stored={stored_factor:.6f}, calculated={calculated_factor:.6f}, diff={factor_diff:.2e}")

        if not factor_passed:
            all_passed = False

        for band_name, threshold in THRESHOLDS.items():
            rmse = result[band_name]['rmse']
            passed = rmse <= threshold
            status = "PASS" if passed else "FAIL"
            print(f"  [{status}] {band_name}: RMSE={rmse:.4f} dB (threshold: {threshold:.3f} dB)")

            if not passed:
                all_passed = False

    return 0 if all_passed else 1


def run_report(coeffs):
    """レポートモード: グラフ出力"""
    import matplotlib.pyplot as plt

    plt.figure(figsize=(12, 8))

    for sr_str in ["44100", "48000"]:
        sr = int(sr_str)
        c = coeffs[sr_str]
        result = evaluate_performance(sr, c['sos'], c['fir'])

        full = result['full_band']
        g227 = result['g227_fig2']
        tel = result['telephone']

        print(f"Sampling Rate: {sr} Hz")

        # 正規化係数の検証
        stored_factor = c['normalization_factor']
        calculated_factor = calculate_normalization_factor(
            c['sos'],
            np.array(c['fir'])
        )
        print(f"  Normalization factor: {stored_factor:.6f}")
        print(f"    Calculated: {calculated_factor:.6f}")
        print(f"    Difference: {abs(stored_factor - calculated_factor):.2e}")

        print(f"  Full band (10Hz - {sr//2}Hz):")
        print(f"    Max Error: {full['max_error']:.4f} dB")
        print(f"    RMSE: {full['rmse']:.4f} dB")
        print(f"  G.227 Figure 2 (50Hz - 10kHz):")
        print(f"    Max Error: {g227['max_error']:.4f} dB")
        print(f"    RMSE: {g227['rmse']:.4f} dB")
        print(f"  Telephone band (300Hz - 3.4kHz):")
        print(f"    Max Error: {tel['max_error']:.4f} dB")
        print(f"    RMSE: {tel['rmse']:.4f} dB")

        plt.semilogx(result['freq'], result['error_db'],
                     label=f"{sr}Hz (Max: {full['max_error']:.3f}dB, RMSE: {full['rmse']:.3f}dB)")

    plt.grid(True, which="both", ls="-", alpha=0.5)
    plt.axhline(0.1, color='r', linestyle='--', alpha=0.3)
    plt.axhline(-0.1, color='r', linestyle='--', alpha=0.3)
    plt.axvspan(50, 10000, alpha=0.05, color='blue', label='G.227 Fig.2 (50Hz-10kHz)')
    plt.axvspan(300, 3400, alpha=0.1, color='green', label='Telephone (300Hz-3.4kHz)')
    plt.title("ITU-T G.227 Filter Error (Relative to Theory)")
    plt.xlabel("Frequency (Hz)")
    plt.ylabel("Error (dB)")
    plt.legend()
    plt.savefig(OUTPUT_PATH)
    print(f"Saved {OUTPUT_PATH}")

    return 0


def main():
    parser = argparse.ArgumentParser(description='Verify G.227 filter coefficients against ITU-T G.227')
    parser.add_argument('--test', action='store_true',
                        help='Run in test mode (exit 1 if thresholds exceeded)')
    parser.add_argument('--input', default=None,
                        help='Input JSON path ("-" for stdin; omit to use coeffs.json or run generate_coeffs.js --stdout)')
    args = parser.parse_args()

    coeffs = load_coeffs(args.input)

    if args.test:
        sys.exit(run_test(coeffs))
    else:
        sys.exit(run_report(coeffs))


if __name__ == "__main__":
    main()
