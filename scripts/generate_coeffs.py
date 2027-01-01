import json
import os

import numpy as np
from scipy import signal

def design_filters(sr):
    # ITU-T G.227 Analog Filter Specification
    # Transfer function based on the network described in G.227
    network = [
        [1, 130, 4001, 36040, 400],
        [11638, 54050, 91238, 67280, 18400]
    ]
    
    num_a, den_a = network
    # Scale coefficients for 1000Hz normalization
    num_a = [x * ((2 * np.pi * 1000)**(-(4-i))) for i, x in enumerate(num_a)]
    den_a = [x * ((2 * np.pi * 1000)**(-(4-i))) for i, x in enumerate(den_a)]
    
    # Bilinear transform to digital IIR
    num_d, den_d = signal.bilinear(num_a, den_a, sr)
    
    # Design FIR correction filter (matches g227-filter.js: Nyquist-inclusive grid + irfft)
    n_grid = 2**15
    f_m = np.linspace(0, sr/2, n_grid + 1)
    p = 1j * f_m / 1000
    numerator = 18400 + 91238*p**2 + 11638*p**4 + p*(67280 + 54050*p**2)
    denominator = 400 + 4001*p**2 + p**4 + p*(36040 + 130*p**2)
    loss_m = np.abs(numerator / denominator)
    
    _, h_iir = signal.freqz(num_d, den_d, worN=n_grid + 1, include_nyquist=True)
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
        "iir": {"num": num_d.tolist(), "den": den_d.tolist()},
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
