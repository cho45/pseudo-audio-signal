import test from 'node:test';
import assert from 'node:assert/strict';
import { freqToX, SPECTRUM_F_MIN, SPECTRUM_F_MAX } from '../g227-filter.js';
import {
	SPECTRUM_AGGREGATION_MODES,
	dbToLinearPower,
	linearPowerToDb,
	buildSpectrumBuckets,
	aggregateBucketPower,
	WelchPowerAverager,
} from '../spectrum-utils.js';

function createSeededRng(seed = 123456789) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

test('dbToLinearPower and linearPowerToDb handle normal and edge-case values', () => {
	assert.equal(dbToLinearPower(-Infinity), 0);
	assert.equal(dbToLinearPower(Infinity), 0);
	assert.equal(dbToLinearPower(NaN), 0);
	assert.equal(dbToLinearPower(-300), 0);
	assert.equal(dbToLinearPower(-400), 0);
	assert.ok(Math.abs(dbToLinearPower(0) - 1) < 1e-12);
	assert.ok(Math.abs(dbToLinearPower(-20) - 0.01) < 1e-12);
	assert.ok(Math.abs(dbToLinearPower(-10) - 0.1) < 1e-12);

	assert.equal(linearPowerToDb(0), -Infinity);
	assert.equal(linearPowerToDb(-1), -Infinity);
	assert.equal(linearPowerToDb(NaN), -Infinity);
	assert.equal(linearPowerToDb(Infinity), -Infinity);
	assert.ok(Math.abs(linearPowerToDb(1) - 0) < 1e-12);
	assert.ok(Math.abs(linearPowerToDb(0.01) - -20) < 1e-12);
	assert.ok(Math.abs(linearPowerToDb(0.5) - (-3.0102999566)) < 1e-6);
});

test('buildSpectrumBuckets covers bins across all modes with monotonic x', () => {
	const sr = 48000;
	const fftSize = 8192;
	const binCount = fftSize / 2;
	const binFreqs = new Float32Array(binCount);
	for (let i = 0; i < binCount; i++) {
		binFreqs[i] = (sr / fftSize) * i;
	}
	const width = 600;
	const results = {};

	let expectedCovered = 0;
	for (let k = 1; k < binCount; k++) {
		if (binFreqs[k] >= SPECTRUM_F_MIN && binFreqs[k] <= SPECTRUM_F_MAX) {
			expectedCovered++;
		}
	}

	for (const mode of SPECTRUM_AGGREGATION_MODES) {
		const buckets = buildSpectrumBuckets(binFreqs, width, SPECTRUM_F_MIN, SPECTRUM_F_MAX, mode);
		results[mode] = buckets;

		assert.ok(buckets.count > 0);
		assert.equal(buckets.startBins.length, buckets.count);
		assert.equal(buckets.endBins.length, buckets.count);
		assert.equal(buckets.xs.length, buckets.count);
		assert.equal(buckets.freqs.length, buckets.count);

		let covered = 0;
		for (let b = 0; b < buckets.count; b++) {
			assert.ok(buckets.startBins[b] <= buckets.endBins[b]);
			covered += buckets.endBins[b] - buckets.startBins[b] + 1;
			if (b > 0) {
				assert.equal(buckets.startBins[b], buckets.endBins[b - 1] + 1);
				assert.ok(buckets.xs[b] > buckets.xs[b - 1], `xs not strictly monotonic for ${mode} at ${b}`);
			}
		}
		assert.equal(covered, expectedCovered, `bucket coverage mismatch for ${mode}`);

		// Low-frequency bin should stay a 1-bin bucket positioned exactly at freqToX(f)
		assert.equal(buckets.startBins[0], buckets.endBins[0]);
		const f0 = binFreqs[buckets.startBins[0]];
		assert.ok(Math.abs(buckets.xs[0] - freqToX(f0, width, SPECTRUM_F_MIN, SPECTRUM_F_MAX)) < 1e-4);
	}

	assert.ok(results.oct12.count < results.oct24.count);
	assert.ok(results.oct24.count < results.pixel.count);
	assert.ok(results.pixel.count < results.raw.count);
	assert.equal(results.raw.count, expectedCovered);
});

test('aggregateBucketPower computes mean (flat white noise / linear power) and max (narrowband peak)', () => {
	const binFreqs = new Float32Array([0, 1000, 1005, 1010, 1015, 2000, 2005]);
	const buckets = buildSpectrumBuckets(binFreqs, 600, 20, 20000, 'oct12');
	assert.equal(buckets.count, 2);

	// Flat white noise stays flat across buckets with different bin counts
	const flatPower = new Float64Array(binFreqs.length).fill(0.01); // -20 dB per bin
	const outDb = new Float32Array(buckets.count);
	aggregateBucketPower(flatPower, buckets, outDb, 'mean');
	for (let b = 0; b < buckets.count; b++) {
		assert.ok(Math.abs(outDb[b] - -20) < 1e-5);
	}

	// Linear power averaging: [0 dB, -Infinity] => -3.0103 dB
	const twoBinBuckets = {
		count: 1,
		startBins: Int32Array.from([0]),
		endBins: Int32Array.from([1]),
		xs: Float32Array.from([0]),
		freqs: Float32Array.from([1000]),
	};
	const twoBinPower = new Float64Array([dbToLinearPower(0), dbToLinearPower(-Infinity)]);
	const twoOut = new Float32Array(1);
	aggregateBucketPower(twoBinPower, twoBinBuckets, twoOut, 'mean');
	assert.ok(Math.abs(twoOut[0] - (-3.0102999566)) < 1e-5);

	// Narrowband peak preserved with 'max', diluted with 'mean'
	const peakPower = new Float64Array(binFreqs.length);
	peakPower[1] = 1.0; // 0 dB single bin in 4-bin bucket
	aggregateBucketPower(peakPower, buckets, outDb, 'max');
	assert.ok(Math.abs(outDb[0] - 0) < 1e-5);
	assert.equal(outDb[1], -Infinity);

	aggregateBucketPower(peakPower, buckets, outDb, 'mean');
	assert.ok(Math.abs(outDb[0] - 10 * Math.log10(0.25)) < 1e-5);
});

test('WelchPowerAverager computes exact linear mean, resets cleanly, and has zero bias on exponential periodogram', () => {
	const avg = new WelchPowerAverager(3);
	assert.equal(avg.frameCount, 0);

	avg.addPowerFrame(new Float64Array([dbToLinearPower(0), dbToLinearPower(-10), 0]));
	avg.addPowerFrame(new Float64Array([dbToLinearPower(-Infinity), dbToLinearPower(-10), 0.25]));
	assert.equal(avg.frameCount, 2);
	assert.ok(Math.abs(linearPowerToDb(avg.meanPower[0]) - (-3.0102999566)) < 1e-6);
	assert.ok(Math.abs(linearPowerToDb(avg.meanPower[1]) - -10) < 1e-6);
	assert.ok(Math.abs(avg.meanPower[2] - 0.125) < 1e-12);

	avg.reset();
	assert.equal(avg.frameCount, 0);
	assert.equal(avg.meanPower[0], 0);
	assert.equal(avg.sumPower[0], 0);

	// Monte Carlo: exponential(mean=1) periodogram frames should converge to 0 dB bias
	const rng = createSeededRng(42);
	const mcBins = 16;
	const mcAvg = new WelchPowerAverager(mcBins);
	const frame = new Float64Array(mcBins);
	const frames = 2000;
	for (let f = 0; f < frames; f++) {
		for (let k = 0; k < mcBins; k++) {
			const u = Math.max(1e-12, rng());
			frame[k] = -Math.log(u); // Exp(1) power
		}
		mcAvg.addPowerFrame(frame);
	}
	assert.equal(mcAvg.frameCount, frames);
	let totalPower = 0;
	for (let k = 0; k < mcBins; k++) {
		totalPower += mcAvg.meanPower[k];
		const dbErr = linearPowerToDb(mcAvg.meanPower[k]);
		assert.ok(Math.abs(dbErr) < 0.35, `bin ${k} deviation too high: ${dbErr.toFixed(4)} dB`);
	}
	const overallDbErr = linearPowerToDb(totalPower / mcBins);
	assert.ok(Math.abs(overallDbErr) < 0.1, `overall bias too high: ${overallDbErr.toFixed(4)} dB`);
});
