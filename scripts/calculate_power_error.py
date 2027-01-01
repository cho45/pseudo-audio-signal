#!/usr/bin/env python3
"""
帯域別総パワー誤差の計算

G.227理論特性と実装（IIR+FIR）の帯域別総パワーを比較し、
測定器スペックとして重要なパワー誤差を定量評価する。
"""

import argparse
import json
import os
import subprocess
import sys
import numpy as np
from scipy import signal, integrate

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
COEFFS_PATH = os.path.join(SCRIPT_DIR, '..', 'coeffs.json')
GENERATE_COEFFS_SCRIPT = os.path.join(SCRIPT_DIR, 'generate_coeffs.js')


def load_all_coeffs(input_path=None):
    """係数 JSON を読み込む（'-' は stdin、省略時は coeffs.json が無ければ JS 生成を実行）"""
    if input_path == '-':
        return json.load(sys.stdin)
    if input_path is not None:
        with open(input_path, 'r') as f:
            return json.load(f)
    if os.path.exists(COEFFS_PATH):
        with open(COEFFS_PATH, 'r') as f:
            return json.load(f)
    proc = subprocess.run(
        ['node', GENERATE_COEFFS_SCRIPT, '--stdout'],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)


def calc_g227_response(f):
    """G.227理論特性を計算（ゲイン = loss の逆数）"""
    p = 1j * f / 1000
    numerator = 18400 + 91238*p**2 + 11638*p**4 + p*(67280 + 54050*p**2)
    denominator = 400 + 4001*p**2 + p**4 + p*(36040 + 130*p**2)
    loss = numerator / denominator
    H_theory = 1 / loss  # ゲイン = loss の逆数
    return H_theory


def calc_actual_response(coeffs, sr, f, include_fir=True):
    """実装の周波数応答を計算"""
    # SOS IIRの周波数応答
    w = 2 * np.pi * f / sr
    h_iir = np.ones_like(w, dtype=np.complex128)
    for sec in coeffs['sos']:
        _, h_sec = signal.freqz(sec['num'], sec['den'], worN=w)
        h_iir *= h_sec

    if include_fir:
        # FIRの周波数応答
        _, h_fir = signal.freqz(coeffs['fir'], [1.0], worN=w)
        # 合成
        H_actual = h_iir * h_fir
    else:
        H_actual = h_iir

    return H_actual


def calc_band_power(H, f, f_start, f_end):
    """指定帯域の総パワーを計算（数値積分）"""
    # 帯域内の周波数点を抽出
    mask = (f >= f_start) & (f <= f_end)
    f_band = f[mask]
    H_band = H[mask]

    # パワースペクトル密度 |H(f)|^2
    P_band = np.abs(H_band)**2

    # 台形則で数値積分
    power = integrate.trapezoid(P_band, f_band)

    return power


def main():
    parser = argparse.ArgumentParser(description='Evaluate band-limited total power error for ITU-T G.227 filter')
    parser.add_argument('--input', default=None,
                        help='Input JSON path ("-" for stdin; omit to use coeffs.json or run generate_coeffs.js --stdout)')
    args = parser.parse_args()

    all_coeffs = load_all_coeffs(args.input)

    # 評価するサンプルレート
    sample_rates = [44100, 48000]

    # 評価帯域の定義
    bands = [
        ('電話音声帯域', 300, 3400),
        ('G.227 Figure 2範囲', 50, 10000),
        ('全帯域', 10, None),  # None = Nyquist周波数
    ]

    print("="*80)
    print("帯域別総パワー誤差の評価")
    print("="*80)
    print()

    for sr in sample_rates:
        print(f"サンプルレート: {sr} Hz")
        print("-"*80)

        # 係数取得
        coeffs = all_coeffs[str(sr)]

        # 十分細かい周波数点を生成（Nyquist周波数まで）
        N_points = 2**16  # 65536点
        f = np.linspace(0, sr/2, N_points)

        # 理論特性を計算
        H_theory = calc_g227_response(f)

        # IIR単体とIIR+FIRの両方を評価
        for filter_name, include_fir in [("IIRのみ", False), ("IIR+FIR", True)]:
            H_actual = calc_actual_response(coeffs, sr, f, include_fir=include_fir)

            print(f"\n【{filter_name}】")

            # 各帯域でパワー誤差を計算
            for band_name, f_start, f_end in bands:
                if f_end is None:
                    f_end = sr / 2

                # 帯域別総パワー
                P_theory = calc_band_power(H_theory, f, f_start, f_end)
                P_actual = calc_band_power(H_actual, f, f_start, f_end)

                # 誤差計算
                error_percent = (P_actual - P_theory) / P_theory * 100
                error_db = 10 * np.log10(P_actual / P_theory)

                print(f"\n{band_name} ({f_start}Hz - {f_end:.0f}Hz):")
                print(f"  理論値パワー: {P_theory:.6e}")
                print(f"  実装値パワー: {P_actual:.6e}")
                print(f"  誤差: {error_percent:+.4f}% ({error_db:+.4f} dB)")

        print()
        print("="*80)
        print()


if __name__ == '__main__':
    main()
