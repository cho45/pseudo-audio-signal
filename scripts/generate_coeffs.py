import json
import os

import numpy as np
from scipy import signal

def bilinear_2nd_order(num_p, den_p, sr):
    # p = s / (2π * 1000) の2次アナログ伝達関数を双一次変換し、a0 = 1 に正規化する
    w0 = 2 * np.pi * 1000
    num_a = [x * (w0 ** (-(2 - i))) for i, x in enumerate(num_p)]
    den_a = [x * (w0 ** (-(2 - i))) for i, x in enumerate(den_p)]
    num_d, den_d = signal.bilinear(num_a, den_a, sr)
    return {"num": num_d.tolist(), "den": den_d.tolist()}


def design_filters(sr):
    # ITU-T G.227 アナログ伝達関数の厳密因数分解と 2次セクション(SOS)×2段化
    #   H(p) = (p + 20)^2 (p^2 + 90p + 1) / [2(11p + 20)(23p + 20)(23p^2 + 45p + 23)]
    #        = H1(p) * H2(p)
    #
    # 4次直接形では高サンプルレート時に極が z = 1 付近へ密集して係数感度が悪化するため、
    # 2次セクション(SOS)×2段へ分割する（192 kHz での float32 誤差が大幅に改善）。
    # 段間レベルの偏りを避けるため、最大ゲインが 1 付近に揃うペアリングを採用:
    #   H1(p) = (p^2 + 90p + 1) / (23p^2 + 45p + 23)       (最大ゲイン ≈ 2.0)
    #   H2(p) = (p^2 + 40p + 400) / (506p^2 + 1360p + 800) (最大ゲイン ≈ 0.5)
    sos = [
        bilinear_2nd_order([1, 90, 1], [23, 45, 23], sr),
        bilinear_2nd_order([1, 40, 400], [506, 1360, 800], sr),
    ]

    # Design FIR correction filter (matches g227-filter.js: Nyquist-inclusive grid + irfft)
    n_grid = 2**15
    f_m = np.linspace(0, sr/2, n_grid + 1)
    p = 1j * f_m / 1000
    numerator = 18400 + 91238*p**2 + 11638*p**4 + p*(67280 + 54050*p**2)
    denominator = 400 + 4001*p**2 + p**4 + p*(36040 + 130*p**2)
    loss_m = np.abs(numerator / denominator)

    h_iir = np.ones(n_grid + 1, dtype=np.complex128)
    for sec in sos:
        _, h_sec = signal.freqz(sec["num"], sec["den"], worN=n_grid + 1, include_nyquist=True)
        h_iir *= h_sec
    diff = (1/loss_m) / np.abs(h_iir)

    h_temp = np.fft.irfft(diff)
    h_shifted = np.fft.fftshift(h_temp)

    fir_length = 97 # Same as g227-filter.js G227_FIR_LENGTH
    center = len(h_shifted) // 2
    start = center - fir_length // 2
    h_truncated = h_shifted[start:start + fir_length]

    window = np.kaiser(fir_length, 8.0)
    fir = h_truncated * window

    # Normalization: Minimize total energy error across full band (trapezoidal Parseval quadrature)
    _, h_fir_full = signal.freqz(fir, [1], worN=n_grid + 1, include_nyquist=True)
    actual_gain = np.abs(h_iir) * np.abs(h_fir_full)

    # Target energy (inverse of loss)
    target_gain = 1.0 / loss_m
    weights = np.ones(n_grid + 1)
    weights[0] = 0.5
    weights[-1] = 0.5
    energy_theory = np.sum(weights * target_gain**2)
    energy_actual = np.sum(weights * actual_gain**2)

    # Optimal scaling factor k to match energy: E_theory = E_actual * k^2
    k_opt = np.sqrt(energy_theory / energy_actual)
    fir = fir * k_opt

    # Calculate RMS normalization factor (matches verify_coeffs.py and g227-filter.js)
    mean_power = (energy_actual * k_opt**2) / n_grid
    rms_output = np.sqrt(mean_power)
    normalization_factor = 1.0 / rms_output

    return {
        "sos": sos,
        "fir": fir.tolist(),
        "normalization_factor": normalization_factor
    }

coeffs = {
    "44100": design_filters(44100),
    "48000": design_filters(48000)
}

script_dir = os.path.dirname(os.path.abspath(__file__))
output_path = os.path.join(script_dir, '..', 'coeffs.json')

with open(output_path, 'w') as f:
    json.dump(coeffs, f, indent=2)

print(f"Generated {output_path}")
