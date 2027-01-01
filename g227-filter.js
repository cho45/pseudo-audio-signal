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
 * Evaluate cascaded Second-Order Sections (SOS) magnitude response at omega (rad/sample).
 */
export function evalSosMag(sos, omega) {
	let mag = 1;
	for (let s = 0; s < sos.length; s++) {
		mag *= evalPolyMag(sos[s].num, omega) / evalPolyMag(sos[s].den, omega);
	}
	return mag;
}

/**
 * 2次セクションのアナログ伝達関数 (p = s / (2π * 1000)) を双一次変換する。
 * numP = [b2, b1, b0], denP = [a2, a1, a0]（p の降べき順）
 * c = 2 * fs / (2π * 1000) = fs / (π * 1000) として
 * p = c * (1 - z^-1) / (1 + z^-1) を代入し、分母先頭係数 a0 = 1 に正規化する。
 */
function bilinearTransform2ndOrder(numP, denP, sampleRate) {
	const c = sampleRate / (Math.PI * 1000);
	const c2 = c * c;
	const numD = [
		numP[0] * c2 + numP[1] * c + numP[2],
		2 * (numP[2] - numP[0] * c2),
		numP[0] * c2 - numP[1] * c + numP[2],
	];
	const denD = [
		denP[0] * c2 + denP[1] * c + denP[2],
		2 * (denP[2] - denP[0] * c2),
		denP[0] * c2 - denP[1] * c + denP[2],
	];
	const a0 = denD[0];
	return {
		num: numD.map((v) => v / a0),
		den: denD.map((v) => v / a0),
	};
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
 * 任意のサンプルレート向けに ITU-T G.227 デジタルフィルタを動的設計する。
 * 構成: 双一次変換による 2次セクション(SOS)×2段 IIR + Type-I 対称 FIR 補正
 *       + Parseval エネルギー一致に基づく RMS 正規化係数。
 *
 * 【なぜ 4次直接形 IIR ではなく 2次セクション(SOS)×2段にするのか】
 * - G.227 の 4つの極はすべて 870 Hz〜1818 Hz 付近に集中している。
 *   4次直接形では高サンプルレート（例: 192 kHz）で極が z = 1 付近に密集し、
 *   分母多項式が [1, -3.851, 5.561, -3.569, 0.859] のように悪条件化して
 *   係数感度が極端に悪化する（float32 量子化誤差が 192 kHz で約 0.80 dB 発生）。
 * - 2次セクション(SOS)×2段に分割することで、同じ双一次変換 + 97タップ対称 FIR の
 *   閉形式精度（50 Hz〜10 kHz で RMSE 約 0.002 dB）と全サンプルレートでの絶対安定性を
 *   一切損なわずに、192 kHz 時の float32 量子化誤差を約 0.00036 dB（約 2,200 倍改善）
 *   まで抑え込める。
 * - なお、純 IIR 化（97タップ FIR / ConvolverNode の撤去）は精度低下や高サンプルレートでの
 *   最小二乗フィットの悪条件化（負パワー発生など）のリスクがあるため採用しない。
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

	// 1. G.227 アナログ伝達関数の厳密因数分解と 2次セクション(SOS)×2段への双一次変換
	//
	//   H(p) = (p^4 + 130p^3 + 4001p^2 + 36040p + 400)
	//          / (11638p^4 + 54050p^3 + 91238p^2 + 67280p + 18400)
	//        = (p + 20)^2 (p^2 + 90p + 1)
	//          / [ 2(11p + 20)(23p + 20)(23p^2 + 45p + 23) ]
	//        = H1(p) * H2(p)
	//
	// 【極・零点ペアリングの方針】
	// 2段に分ける組み合わせは 2 通りあるが、段間レベルの偏りを避けるため以下を採用する:
	//   H1(p) = (p^2 + 90p + 1) / (23p^2 + 45p + 23)         (最大ゲイン ≈ 2.0)
	//     → 複素共役極と低域(-11.1 Hz)・超高域(-90 kHz)の実零点をペアリング
	//   H2(p) = (p^2 + 40p + 400) / (506p^2 + 1360p + 800)   (最大ゲイン ≈ 0.5)
	//     → 2つの実極と -20 kHz の重零点をペアリング
	//
	// もう一方の組み合わせ（分子・分母を入れ替えた場合）では、1段目が最大 0.066 倍・
	// 2段目が最大 17.4 倍となり段間で約 260 倍（約 48 dB）ものレベル変動が生じる。
	// 本ペアリングでは両段とも最大ゲインが 1 付近（2.0 と 0.5）に収まり、
	// 中間信号のオーバーフロー／アンダーフローや丸め誤差の増大を防げる。
	// また H1・H2 ともに p の最高次係数比が一定で、2次双一次変換だけで閉形式に求まる。
	const sos = [
		bilinearTransform2ndOrder([1, 90, 1], [23, 45, 23], sampleRate),
		bilinearTransform2ndOrder([1, 40, 400], [506, 1360, 800], sampleRate),
	];

	// 2. Evaluate target G.227 and SOS IIR magnitude on [0, Nyquist] inclusive
	const M = gridSize;
	const target = new Float64Array(M + 1);
	const iirMag = new Float64Array(M + 1);
	const diff = new Float64Array(M + 1);
	for (let m = 0; m <= M; m++) {
		const f = (sampleRate / 2) * (m / M);
		const w = Math.PI * (m / M);
		target[m] = evalG227Gain(f);
		iirMag[m] = evalSosMag(sos, w);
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
		sos,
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
