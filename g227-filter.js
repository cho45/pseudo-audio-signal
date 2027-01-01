export const SPECTRUM_F_MIN = 20;
export const SPECTRUM_F_MAX = 20000;
export const G227_FIR_LENGTH = 97;
export const G227_KAISER_BETA = 8.0;

/**
 * Evaluate ITU-T G.227 analog filter gain magnitude |H(p)| = 1 / |loss(p)|.
 * p = j * f / 1000
 */
export function evalG227Gain(freqHz) {
	const x = freqHz / 1000;
	const x2 = x * x;
	const x3 = x2 * x;
	const x4 = x2 * x2;
	const lr = 18400 - 91238 * x2 + 11638 * x4;
	const li = 67280 * x - 54050 * x3;
	const gr = 400 - 4001 * x2 + x4;
	const gi = 36040 * x - 130 * x3;
	return Math.hypot(gr, gi) / Math.hypot(lr, li);
}

/**
 * Evaluate ITU-T G.227 relative attenuation (dB) normalized around 600 Hz.
 */
export function evalG227RelativeLossDb(freqHz) {
	const gain = evalG227Gain(freqHz);
	if (gain <= 0) return Infinity;
	return 20 * Math.log10(evalG227Gain(600) / gain);
}

/**
 * Evaluate polynomial magnitude |sum_{k=0}^{N-1} coeffs[k] * exp(-j*k*omega)|.
 */
export function evalPolyMag(coeffs, omega) {
	let re = 0;
	let im = 0;
	for (let k = 0; k < coeffs.length; k++) {
		re += coeffs[k] * Math.cos(-k * omega);
		im += coeffs[k] * Math.sin(-k * omega);
	}
	return Math.hypot(re, im);
}

/**
 * Modified Bessel function of the first kind, order 0 (for Kaiser window).
 */
export function besselI0(x) {
	let sum = 1;
	let term = 1;
	for (let k = 1; k < 25; k++) {
		term *= (x / (2 * k)) ** 2;
		sum += term;
		if (term < 1e-15 * sum) break;
	}
	return sum;
}

/**
 * Dynamically design an ITU-T G.227 digital filter for any sample rate:
 * 4th-order bilinear-transformed IIR + Type-I symmetric FIR correction
 * + Parseval energy-matched RMS normalization factor.
 */
export function designG227Filter(
	sampleRate,
	{ firLength = G227_FIR_LENGTH, gridSize = 2048, kaiserBeta = G227_KAISER_BETA } = {}
) {
	if (!Number.isFinite(sampleRate) || sampleRate < 4000) {
		throw new RangeError(`Unsupported sample rate: ${sampleRate}`);
	}
	if (!Number.isInteger(firLength) || firLength < 3 || firLength % 2 !== 1) {
		throw new RangeError(`FIR length must be an odd integer >= 3, got ${firLength}`);
	}

	// 1. 4th-order bilinear transform of G.227 analog prototype
	const w0 = 2 * Math.PI * 1000;
	const numA = [1, 130, 4001, 36040, 400].map((x, i) => x * Math.pow(w0, -(4 - i)));
	const denA = [11638, 54050, 91238, 67280, 18400].map((x, i) => x * Math.pow(w0, -(4 - i)));

	// Basis polynomials for (1 - z^-1)^m * (1 + z^-1)^(4 - m)
	const basis = [
		[1, 4, 6, 4, 1],
		[1, 2, 0, -2, -1],
		[1, 0, -2, 0, 1],
		[1, -2, 0, 2, -1],
		[1, -4, 6, -4, 1],
	];

	const c = 2 * sampleRate;
	const numD = [0, 0, 0, 0, 0];
	const denD = [0, 0, 0, 0, 0];
	for (let i = 0; i <= 4; i++) {
		const m = 4 - i;
		const cm = Math.pow(c, m);
		for (let k = 0; k <= 4; k++) {
			numD[k] += numA[i] * cm * basis[m][k];
			denD[k] += denA[i] * cm * basis[m][k];
		}
	}
	const a0 = denD[0];
	for (let k = 0; k <= 4; k++) {
		numD[k] /= a0;
		denD[k] /= a0;
	}

	// 2. Evaluate target G.227 and IIR magnitude on [0, Nyquist] inclusive
	const M = gridSize;
	const target = new Float64Array(M + 1);
	const iirMag = new Float64Array(M + 1);
	const diff = new Float64Array(M + 1);
	for (let m = 0; m <= M; m++) {
		const f = (sampleRate / 2) * (m / M);
		const w = Math.PI * (m / M);
		target[m] = evalG227Gain(f);
		iirMag[m] = evalPolyMag(numD, w) / evalPolyMag(denD, w);
		diff[m] = target[m] / iirMag[m];
	}

	// 3. Direct real-even IDFT (Type-I symmetric FIR) with Kaiser window
	const half = (firLength - 1) / 2;
	const i0Beta = besselI0(kaiserBeta);
	const fir = new Float64Array(firLength);
	for (let k = 0; k <= half; k++) {
		let sum = 0.5 * (diff[0] + (k % 2 === 0 ? diff[M] : -diff[M]));
		const step = (Math.PI * k) / M;
		for (let m = 1; m < M; m++) {
			sum += diff[m] * Math.cos(m * step);
		}
		const h = sum / M;
		const r = k / half;
		const win = besselI0(kaiserBeta * Math.sqrt(Math.max(0, 1 - r * r))) / i0Beta;
		fir[half + k] = h * win;
		fir[half - k] = h * win;
	}

	// 4. Energy-matching scale factor & Parseval RMS normalization
	let eTheory = 0;
	let eActual = 0;
	for (let m = 0; m <= M; m++) {
		const w = Math.PI * (m / M);
		const wt = m === 0 || m === M ? 0.5 : 1.0;
		const hFir = evalPolyMag(fir, w);
		eTheory += wt * target[m] ** 2;
		eActual += wt * (iirMag[m] * hFir) ** 2;
	}
	const kOpt = Math.sqrt(eTheory / eActual);
	for (let k = 0; k < firLength; k++) {
		fir[k] *= kOpt;
	}
	const rmsOut = Math.sqrt((eActual * kOpt * kOpt) / M);

	return {
		sampleRate,
		iir: { num: numD, den: denD },
		fir: Array.from(fir),
		firLength,
		normalizationFactor: 1 / rmsOut,
	};
}

/**
 * Map a frequency (Hz) to an X pixel coordinate on a logarithmic scale.
 */
export function freqToX(freqHz, width, fMin = SPECTRUM_F_MIN, fMax = SPECTRUM_F_MAX) {
	return (Math.log(freqHz / fMin) / Math.log(fMax / fMin)) * width;
}

/**
 * Expected WebAudio AnalyserNode.getFloatFrequencyData() level (dB)
 * for ITU-T G.227 pseudo-audio (Gaussian white noise) at freqHz.
 * Uses Blackman window (alpha=0.16) mean-square factor 0.3046 and 1/N DFT scaling.
 * Defaults to unbiased linear-power expectation (linearPower = true, for Welch/power averaging).
 * Pass { linearPower: false } for legacy Rayleigh magnitude expectation (sqrt(pi)/2 factor).
 */
export function calcAnalyserG227ExpectedDb(
	freqHz,
	normalizationFactor,
	effectiveGainRate,
	fftSize,
	{ linearPower = true } = {}
) {
	const rayleighFactor = linearPower ? 1 : Math.sqrt(Math.PI) / 2;
	const factor = rayleighFactor * Math.sqrt(0.3046 / fftSize);
	const amp = evalG227Gain(freqHz) * normalizationFactor * effectiveGainRate * factor;
	return amp > 0 ? 20 * Math.log10(amp) : -Infinity;
}
