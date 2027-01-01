import { designG227Filter } from './g227-filter.js';

const VALID_WAVE_TYPES = new Set([
	'pseudoAudio',
	'whitenoise',
	'sine1000Hz',
	'sine1500Hz',
	'sineCustom',
]);
const VALID_BIT_DEPTHS = new Set([16, 24, 32]);
const DEFAULT_CHUNK_SIZE = 4096;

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
 * Box-Muller standard normal generator (mean=0, stdDev=1) with spare sample.
 */
function createGaussianRng(rng = Math.random) {
	let spare = null;
	return () => {
		if (spare !== null) {
			const v = spare;
			spare = null;
			return v;
		}
		const r = Math.sqrt(-2 * Math.log(1.0 - rng()));
		const theta = 2 * Math.PI * rng();
		spare = r * Math.cos(theta);
		return r * Math.sin(theta);
	};
}

/**
 * Generate standard normal white noise (mean=0, stdDev=1) using Box-Muller transform.
 */
export function generateWhiteNoise(length, rng = Math.random) {
	const gauss = createGaussianRng(rng);
	const out = new Float64Array(length);
	for (let i = 0; i < length; i++) {
		out[i] = gauss();
	}
	return out;
}

/**
 * Create a 44-byte RIFF/WAVE header for mono 16/24-bit PCM or 32-bit IEEE Float.
 */
export function createWavHeader(numSamples, sampleRate, { bitDepth = 24 } = {}) {
	if (!VALID_BIT_DEPTHS.has(bitDepth)) {
		throw new RangeError(`Unsupported bitDepth: ${bitDepth} (must be 16, 24, or 32)`);
	}
	if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
		throw new RangeError(`Unsupported sampleRate: ${sampleRate}`);
	}
	const bytesPerSample = bitDepth / 8;
	const dataSize = numSamples * bytesPerSample;
	if (!Number.isSafeInteger(dataSize) || dataSize < 0 || 36 + dataSize > 0xffffffff) {
		throw new RangeError(`WAV data size exceeds RIFF 32-bit limit: ${dataSize} bytes`);
	}

	const srInt = Math.round(sampleRate);
	const bytes = new Uint8Array(44);
	const view = new DataView(bytes.buffer);
	const writeAscii = (offset, str) => {
		for (let i = 0; i < str.length; i++) bytes[offset + i] = str.charCodeAt(i);
	};

	writeAscii(0, 'RIFF');
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, 'WAVE');
	writeAscii(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 1 = PCM, 3 = IEEE Float
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, srInt, true);
	view.setUint32(28, srInt * bytesPerSample, true);
	view.setUint16(32, bytesPerSample, true);
	view.setUint16(34, bitDepth, true);
	writeAscii(36, 'data');
	view.setUint32(40, dataSize, true);
	return bytes;
}

/**
 * Encode a chunk of floating-point samples into destBytes starting at byteOffset.
 * For 16-bit PCM, passing ditherRng applies ±1 LSB TPDF dither.
 */
export function encodePcmChunk(samples, destBytes, byteOffset, bitDepth, ditherRng = null) {
	const view = new DataView(destBytes.buffer, destBytes.byteOffset, destBytes.byteLength);
	let offset = byteOffset;
	if (bitDepth === 16) {
		for (let i = 0; i < samples.length; i++) {
			const clamped = Math.max(-1, Math.min(1, samples[i]));
			const dither = ditherRng ? ditherRng() - ditherRng() : 0;
			const val = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767 + dither)));
			view.setInt16(offset, val, true);
			offset += 2;
		}
	} else if (bitDepth === 24) {
		for (let i = 0; i < samples.length; i++) {
			const clamped = Math.max(-1, Math.min(1, samples[i]));
			const val = Math.max(-8388608, Math.min(8388607, Math.round(clamped * 8388607)));
			destBytes[offset] = val & 0xff;
			destBytes[offset + 1] = (val >> 8) & 0xff;
			destBytes[offset + 2] = (val >> 16) & 0xff;
			offset += 3;
		}
	} else if (bitDepth === 32) {
		for (let i = 0; i < samples.length; i++) {
			view.setFloat32(offset, samples[i], true);
			offset += 4;
		}
	} else {
		throw new RangeError(`Unsupported bitDepth: ${bitDepth} (must be 16, 24, or 32)`);
	}
	return offset;
}

/**
 * Generate floating-point audio samples in fixed-size chunks with minimal memory usage.
 */
export function forEachSignalChunk(
	{
		waveType = 'pseudoAudio',
		sampleRate = 48000,
		durationSec = 10,
		gainDb = -20,
		offset10dB = false,
		customFreq = 1000,
		seed = null,
		chunkSize = DEFAULT_CHUNK_SIZE,
	} = {},
	onChunk
) {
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
	const buf = new Float64Array(Math.min(chunkSize, Math.max(1, numSamples)));

	const isSine = waveType === 'sine1000Hz' || waveType === 'sine1500Hz' || waveType === 'sineCustom';
	const freq =
		waveType === 'sine1000Hz'
			? 1000
			: waveType === 'sine1500Hz'
				? 1500
				: Math.max(20, Math.min(20000, sampleRate / 2, customFreq));
	const amp = Math.SQRT2 * effectiveGainRate;
	const omega = (2 * Math.PI * freq) / sampleRate;
	const gauss = isSine ? null : createGaussianRng(createRng(seed));

	// pseudoAudio 用の 2次セクション(SOS)×2段 IIR + 97タップ対称 FIR 状態
	// （段間ゲインはペアリングにより最大 2.0 / 0.5 に抑えられている）
	let fir, half, tailLen, scale, iirBuf;
	let s1b0, s1b1, s1b2, s1a1, s1a2, s2b0, s2b1, s2b2, s2a1, s2a2;
	let s1x1 = 0, s1x2 = 0, s1y1 = 0, s1y2 = 0;
	let s2x1 = 0, s2x2 = 0, s2y1 = 0, s2y2 = 0;
	const stepIir = (x0) => {
		const u0 = s1b0 * x0 + s1b1 * s1x1 + s1b2 * s1x2 - s1a1 * s1y1 - s1a2 * s1y2;
		s1x2 = s1x1; s1x1 = x0; s1y2 = s1y1; s1y1 = u0;
		const y0 = s2b0 * u0 + s2b1 * s2x1 + s2b2 * s2x2 - s2a1 * s2y1 - s2a2 * s2y2;
		s2x2 = s2x1; s2x1 = u0; s2y2 = s2y1; s2y1 = y0;
		return y0;
	};

	if (waveType === 'pseudoAudio') {
		const filter = designG227Filter(sampleRate);
		const [sec1, sec2] = filter.sos;
		[s1b0, s1b1, s1b2] = sec1.num;
		[, s1a1, s1a2] = sec1.den;
		[s2b0, s2b1, s2b2] = sec2.num;
		[, s2a1, s2a2] = sec2.den;
		fir = filter.fir;
		tailLen = fir.length - 1;
		half = tailLen / 2;
		scale = filter.normalizationFactor * effectiveGainRate;
		iirBuf = new Float64Array(tailLen + buf.length);

		const warmup = Math.max(4096, Math.round(sampleRate * 0.1));
		const tailStart = warmup - tailLen;
		for (let n = 0; n < warmup; n++) {
			const y0 = stepIir(gauss());
			if (n >= tailStart) iirBuf[n - tailStart] = y0;
		}
	}

	let sumSq = 0;
	let peak = 0;
	let clippedSamples = 0;
	let written = 0;

	while (written < numSamples) {
		const len = Math.min(buf.length, numSamples - written);
		if (isSine) {
			for (let i = 0; i < len; i++) {
				buf[i] = amp * Math.sin(omega * (written + i));
			}
		} else if (waveType === 'whitenoise') {
			for (let i = 0; i < len; i++) {
				buf[i] = gauss() * effectiveGainRate;
			}
		} else {
			for (let i = 0; i < len; i++) {
				iirBuf[tailLen + i] = stepIir(gauss());
			}
			const centerTap = fir[half];
			for (let i = 0; i < len; i++) {
				const c = half + i;
				let acc = centerTap * iirBuf[c];
				for (let k = 1; k <= half; k++) {
					acc += fir[half - k] * (iirBuf[c - k] + iirBuf[c + k]);
				}
				buf[i] = acc * scale;
			}
			iirBuf.copyWithin(0, len, len + tailLen);
		}

		for (let i = 0; i < len; i++) {
			const s = buf[i];
			const abs = Math.abs(s);
			sumSq += s * s;
			if (abs > peak) peak = abs;
			if (abs >= 1.0) clippedSamples++;
		}

		written += len;
		if (onChunk) onChunk(buf.subarray(0, len), written, numSamples);
	}

	return {
		sampleRate,
		numSamples,
		durationSec: numSamples / sampleRate,
		rms: numSamples > 0 ? Math.sqrt(sumSq / numSamples) : 0,
		peak,
		clippedSamples,
	};
}

/**
 * Generate floating-point audio samples for any supported wave type.
 */
export function generateSignalSamples(options = {}) {
	let samples = null;
	let offset = 0;
	const stats = forEachSignalChunk(options, (chunk, _written, total) => {
		if (!samples) samples = new Float64Array(total);
		samples.set(chunk, offset);
		offset += chunk.length;
	});
	return { samples: samples ?? new Float64Array(0), ...stats };
}

/**
 * Encode mono floating-point samples into a RIFF/WAVE buffer (16/24-bit PCM or 32-bit float).
 */
export function encodeWav(samples, sampleRate, { bitDepth = 24, dither = false, ditherRng = null } = {}) {
	const header = createWavHeader(samples.length, sampleRate, { bitDepth });
	const bytes = new Uint8Array(header.length + samples.length * (bitDepth / 8));
	bytes.set(header, 0);
	const rng = bitDepth === 16 && dither ? (ditherRng ?? Math.random) : null;
	encodePcmChunk(samples, bytes, header.length, bitDepth, rng);
	return bytes;
}

/**
 * Stream generated signal directly into a single WAV Uint8Array without large float intermediates.
 */
export function generateWavBuffer({
	bitDepth = 24,
	dither = bitDepth === 16,
	onProgress = null,
	...signalOpts
} = {}) {
	const sampleRate = signalOpts.sampleRate ?? 48000;
	const durationSec = signalOpts.durationSec ?? 10;
	const numSamples = Math.round(sampleRate * durationSec);
	const header = createWavHeader(numSamples, sampleRate, { bitDepth });
	const bytes = new Uint8Array(header.length + numSamples * (bitDepth / 8));
	bytes.set(header, 0);

	const ditherSeed = signalOpts.seed !== null && signalOpts.seed !== undefined
		? (signalOpts.seed ^ 0x9e3779b9) >>> 0
		: null;
	const ditherRng = bitDepth === 16 && dither ? createRng(ditherSeed) : null;

	let offset = header.length;
	const stats = forEachSignalChunk(signalOpts, (chunk, written, total) => {
		offset = encodePcmChunk(chunk, bytes, offset, bitDepth, ditherRng);
		if (onProgress) onProgress(written / total);
	});
	return { bytes, ...stats };
}
