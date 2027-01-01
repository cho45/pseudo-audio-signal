import { freqToX, SPECTRUM_F_MIN, SPECTRUM_F_MAX } from './g227-filter.js';

export const SPECTRUM_AGGREGATION_MODES = ['oct24', 'oct12', 'pixel', 'raw'];

/**
 * Convert dB magnitude (20*log10(|X|)) to linear power (|X|^2 = 10^(dB/10)).
 * Returns 0 for non-finite values or values <= -300 dB.
 */
export function dbToLinearPower(db) {
	if (!Number.isFinite(db) || db <= -300) return 0;
	return Math.pow(10, db / 10);
}

/**
 * Convert linear power (|X|^2) to dB (10*log10(power)).
 * Returns -Infinity for non-finite or non-positive values.
 */
export function linearPowerToDb(power) {
	if (!Number.isFinite(power) || power <= 0) return -Infinity;
	return 10 * Math.log10(power);
}

/**
 * Group FFT bins within [fMin, fMax] into display buckets according to mode.
 * Returns typed arrays for GC-free per-frame rendering:
 * { count, startBins, endBins, xs, freqs }
 */
export function buildSpectrumBuckets(
	binFreqs,
	width,
	fMin = SPECTRUM_F_MIN,
	fMax = SPECTRUM_F_MAX,
	mode = 'oct24'
) {
	const effectiveMode = SPECTRUM_AGGREGATION_MODES.includes(mode) ? mode : 'oct24';
	const startList = [];
	const endList = [];
	const xList = [];
	const freqList = [];

	let hasCurrent = false;
	let curKey = 0;
	let curStart = 0;
	let curEnd = 0;

	const flush = () => {
		if (!hasCurrent) return;
		const freq = curStart === curEnd
			? binFreqs[curStart]
			: Math.sqrt(binFreqs[curStart] * binFreqs[curEnd]);
		startList.push(curStart);
		endList.push(curEnd);
		freqList.push(freq);
		xList.push(freqToX(freq, width, fMin, fMax));
		hasCurrent = false;
	};

	for (let k = 1; k < binFreqs.length; k++) {
		const f = binFreqs[k];
		if (!Number.isFinite(f) || f < fMin || f > fMax) continue;

		let key;
		if (effectiveMode === 'raw') {
			key = k;
		} else if (effectiveMode === 'pixel') {
			key = Math.floor(freqToX(f, width, fMin, fMax));
		} else if (effectiveMode === 'oct12') {
			key = Math.floor(Math.log2(f / fMin) * 12);
		} else {
			key = Math.floor(Math.log2(f / fMin) * 24);
		}

		if (!hasCurrent) {
			hasCurrent = true;
			curKey = key;
			curStart = k;
			curEnd = k;
		} else if (key === curKey) {
			curEnd = k;
		} else {
			flush();
			hasCurrent = true;
			curKey = key;
			curStart = k;
			curEnd = k;
		}
	}
	flush();

	return {
		count: startList.length,
		startBins: Int32Array.from(startList),
		endBins: Int32Array.from(endList),
		xs: Float32Array.from(xList),
		freqs: Float32Array.from(freqList),
	};
}

/**
 * Aggregate per-bin linear power into per-bucket dB values.
 * - method === 'mean': arithmetic mean of linear power (preserves broadband PSD scale)
 * - method === 'max': maximum linear power in bucket (preserves narrowband peak height)
 */
export function aggregateBucketPower(powerArray, buckets, outDb, method = 'mean') {
	const { count, startBins, endBins } = buckets;
	const isMax = method === 'max';
	for (let b = 0; b < count; b++) {
		const s = startBins[b];
		const e = endBins[b];
		if (isMax) {
			let maxP = 0;
			for (let k = s; k <= e; k++) {
				const p = powerArray[k];
				if (p > maxP) maxP = p;
			}
			outDb[b] = linearPowerToDb(maxP);
		} else {
			let sum = 0;
			for (let k = s; k <= e; k++) {
				sum += powerArray[k];
			}
			outDb[b] = linearPowerToDb(sum / (e - s + 1));
		}
	}
	return outDb;
}

/**
 * Cumulative linear-power mean (Welch-style periodogram averaging).
 */
export class WelchPowerAverager {
	constructor(binCount) {
		this.binCount = binCount;
		this.sumPower = new Float64Array(binCount);
		this.meanPower = new Float64Array(binCount);
		this.frameCount = 0;
	}

	reset() {
		this.sumPower.fill(0);
		this.meanPower.fill(0);
		this.frameCount = 0;
	}

	addPowerFrame(powerFrame) {
		const n = this.binCount;
		const sum = this.sumPower;
		const mean = this.meanPower;
		this.frameCount += 1;
		const invCount = 1 / this.frameCount;
		for (let i = 0; i < n; i++) {
			const s = sum[i] + powerFrame[i];
			sum[i] = s;
			mean[i] = s * invCount;
		}
	}
}
