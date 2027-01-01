import { designG227Filter } from './g227-filter.js';

const VALID_WAVE_TYPES = new Set([
	'pseudoAudio',
	'whitenoise',
	'sine1000Hz',
	'sine1500Hz',
	'sineCustom',
]);

/**
 * Create a deterministic PRNG (mulberry32) if a seed is provided, otherwise Math.random.
 */
export function createRng(seed = null) {
	if (seed === null || seed === undefined) {
		return Math.random;
	}
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Generate standard normal white noise (mean=0, stdDev=1) using Box-Muller transform.
 */
export function generateWhiteNoise(length, rng = Math.random) {
	const out = new Float64Array(length);
	for (let i = 0; i < length; i += 2) {
		const a = 1.0 - rng();
		const b = rng();
		const r = Math.sqrt(-2 * Math.log(a));
		const theta = 2 * Math.PI * b;
		out[i] = r * Math.sin(theta);
		if (i + 1 < length) {
			out[i + 1] = r * Math.cos(theta);
		}
	}
	return out;
}

/**
 * Generate floating-point audio samples for any supported wave type.
 */
export function generateSignalSamples({
	waveType = 'pseudoAudio',
	sampleRate = 48000,
	durationSec = 10,
	gainDb = -20,
	offset10dB = false,
	customFreq = 1000,
	seed = null,
} = {}) {
	if (!VALID_WAVE_TYPES.has(waveType)) {
		throw new RangeError(`Unsupported waveType: ${waveType}`);
	}
	if (!Number.isFinite(sampleRate) || sampleRate < 4000) {
		throw new RangeError(`Unsupported sampleRate: ${sampleRate}`);
	}
	if (!Number.isFinite(durationSec) || durationSec <= 0) {
		throw new RangeError(`durationSec must be > 0, got ${durationSec}`);
	}
	if (!Number.isFinite(gainDb)) {
		throw new RangeError(`gainDb must be finite, got ${gainDb}`);
	}
	if (waveType === 'sineCustom' && (!Number.isFinite(customFreq) || customFreq <= 0)) {
		throw new RangeError(`customFreq must be > 0, got ${customFreq}`);
	}

	const numSamples = Math.round(sampleRate * durationSec);
	const effectiveGainRate = Math.pow(10, gainDb / 20) * (offset10dB ? Math.pow(10, 10 / 20) : 1);
	const samples = new Float64Array(numSamples);

	if (waveType === 'sine1000Hz' || waveType === 'sine1500Hz' || waveType === 'sineCustom') {
		const freq =
			waveType === 'sine1000Hz'
				? 1000
				: waveType === 'sine1500Hz'
					? 1500
					: Math.max(20, Math.min(20000, customFreq));
		const amp = Math.SQRT2 * effectiveGainRate;
		const omega = (2 * Math.PI * freq) / sampleRate;
		for (let n = 0; n < numSamples; n++) {
			samples[n] = amp * Math.sin(omega * n);
		}
	} else if (waveType === 'whitenoise') {
		const rng = createRng(seed);
		const raw = generateWhiteNoise(numSamples, rng);
		for (let n = 0; n < numSamples; n++) {
			samples[n] = raw[n] * effectiveGainRate;
		}
	} else {
		// pseudoAudio: 2次セクション(SOS)×2段 IIR + 97-tap 対称 FIR + Parseval RMS 正規化
		const filter = designG227Filter(sampleRate);
		const warmup = Math.max(4096, Math.round(sampleRate * 0.1));
		const totalLen = warmup + numSamples;
		const rng = createRng(seed);
		const raw = generateWhiteNoise(totalLen, rng);

		// 数値安定性向上のため 4次直接形ではなく 2次IIR×2段のカスケード(SOS)で処理
		// （各段の極・零点ペアリングにより段間ゲインを 1 付近に維持: 最大 2.0 / 0.5）
		const [sec1, sec2] = filter.sos;
		const s1b0 = sec1.num[0], s1b1 = sec1.num[1], s1b2 = sec1.num[2];
		const s1a1 = sec1.den[1], s1a2 = sec1.den[2];
		const s2b0 = sec2.num[0], s2b1 = sec2.num[1], s2b2 = sec2.num[2];
		const s2a1 = sec2.den[1], s2a2 = sec2.den[2];
		const yIir = new Float64Array(totalLen);
		let s1x1 = 0, s1x2 = 0, s1y1 = 0, s1y2 = 0;
		let s2x1 = 0, s2x2 = 0, s2y1 = 0, s2y2 = 0;
		for (let n = 0; n < totalLen; n++) {
			const x0 = raw[n];
			const u0 = s1b0 * x0 + s1b1 * s1x1 + s1b2 * s1x2 - s1a1 * s1y1 - s1a2 * s1y2;
			s1x2 = s1x1; s1x1 = x0;
			s1y2 = s1y1; s1y1 = u0;

			const y0 = s2b0 * u0 + s2b1 * s2x1 + s2b2 * s2x2 - s2a1 * s2y1 - s2a2 * s2y2;
			s2x2 = s2x1; s2x1 = u0;
			s2y2 = s2y1; s2y1 = y0;

			yIir[n] = y0;
		}

		// Type-I symmetric FIR convolution
		const fir = filter.fir;
		const half = (fir.length - 1) / 2;
		const centerTap = fir[half];
		const scale = filter.normalizationFactor * effectiveGainRate;
		for (let i = 0; i < numSamples; i++) {
			const centerIdx = warmup + i - half;
			let acc = centerTap * yIir[centerIdx];
			for (let k = 1; k <= half; k++) {
				acc += fir[half - k] * (yIir[centerIdx - k] + yIir[centerIdx + k]);
			}
			samples[i] = acc * scale;
		}
	}

	let sumSq = 0;
	let peak = 0;
	let clippedSamples = 0;
	for (let i = 0; i < numSamples; i++) {
		const s = samples[i];
		const abs = Math.abs(s);
		sumSq += s * s;
		if (abs > peak) peak = abs;
		if (abs >= 1.0) clippedSamples++;
	}

	return {
		samples,
		sampleRate,
		durationSec: numSamples / sampleRate,
		rms: Math.sqrt(sumSq / numSamples),
		peak,
		clippedSamples,
	};
}

/**
 * Encode mono floating-point samples into a RIFF/WAVE PCM buffer (16-bit or 24-bit).
 */
export function encodeWav(samples, sampleRate, { bitDepth = 24 } = {}) {
	if (bitDepth !== 16 && bitDepth !== 24) {
		throw new RangeError(`Unsupported bitDepth: ${bitDepth} (must be 16 or 24)`);
	}
	if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
		throw new RangeError(`Unsupported sampleRate: ${sampleRate}`);
	}

	const numChannels = 1;
	const bytesPerSample = bitDepth / 8;
	const blockAlign = numChannels * bytesPerSample;
	const srInt = Math.round(sampleRate);
	const byteRate = srInt * blockAlign;
	const dataSize = samples.length * blockAlign;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);
	const bytes = new Uint8Array(buffer);

	const writeAscii = (offset, str) => {
		for (let i = 0; i < str.length; i++) {
			bytes[offset + i] = str.charCodeAt(i);
		}
	};

	writeAscii(0, 'RIFF');
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, 'WAVE');
	writeAscii(12, 'fmt ');
	view.setUint32(16, 16, true); // PCM chunk size
	view.setUint16(20, 1, true); // Audio format = PCM
	view.setUint16(22, numChannels, true);
	view.setUint32(24, srInt, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitDepth, true);
	writeAscii(36, 'data');
	view.setUint32(40, dataSize, true);

	let offset = 44;
	if (bitDepth === 16) {
		for (let i = 0; i < samples.length; i++) {
			const clamped = Math.max(-1, Math.min(1, samples[i]));
			const val = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767)));
			view.setInt16(offset, val, true);
			offset += 2;
		}
	} else {
		for (let i = 0; i < samples.length; i++) {
			const clamped = Math.max(-1, Math.min(1, samples[i]));
			const val = Math.max(-8388608, Math.min(8388607, Math.round(clamped * 8388607)));
			bytes[offset] = val & 0xff;
			bytes[offset + 1] = (val >> 8) & 0xff;
			bytes[offset + 2] = (val >> 16) & 0xff;
			offset += 3;
		}
	}

	return bytes;
}
