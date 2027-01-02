import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioMeter } from '../meter-core.js';

test('AudioMeter computes true RMS, average absolute, peak, and clip count', () => {
	const meter = new AudioMeter({ sampleRate: 1000, windowSeconds: 1 });
	const samples = new Float32Array([0.1, -0.1, 0.2, -0.2, 1.0, -1.5]);

	meter.push([samples]);
	const stats = meter.snapshot();

	assert.ok(Math.abs(stats.rms - Math.sqrt((0.01 + 0.01 + 0.04 + 0.04 + 1 + 2.25) / 6)) < 1e-6);
	assert.ok(Math.abs(stats.averageAbsolute - ((0.1 + 0.1 + 0.2 + 0.2 + 1 + 1.5) / 6)) < 1e-6);
	assert.equal(stats.peak, 1.5);
	assert.equal(stats.blockPeak, 1.5);
	assert.equal(stats.clippedCount, 2);
	assert.equal(stats.blockClippedCount, 2);
	assert.equal(stats.windowRms, stats.rms);
	assert.equal(stats.windowPeak, 1.5);
});

test('AudioMeter averages across stereo channels and remains independent of channel meaning', () => {
	const meter = new AudioMeter({ sampleRate: 1000, windowSeconds: 1 });
	meter.push([
		new Float32Array([0.5, 0.5]),
		new Float32Array([-0.5, -0.5]),
	]);

	const stats = meter.snapshot();
	assert.equal(stats.rms, 0.5);
	assert.equal(stats.averageAbsolute, 0.5);
	assert.equal(stats.peak, 0.5);
});

test('AudioMeter reset clears cumulative, publish, and window measurements', () => {
	const meter = new AudioMeter({ sampleRate: 1000, windowSeconds: 1 });
	meter.push([new Float32Array([1.0, -1.0])]);
	meter.reset();

	const stats = meter.snapshot();
	assert.equal(stats.rms, 0);
	assert.equal(stats.averageAbsolute, 0);
	assert.equal(stats.peak, 0);
	assert.equal(stats.windowRms, 0);
	assert.equal(stats.windowPeak, 0);
	assert.equal(stats.clippedCount, 0);
	assert.equal(stats.blockClippedCount, 0);
});

test('AudioMeter sliding window drops old samples and recomputes window peak', () => {
	const meter = new AudioMeter({ sampleRate: 10, windowSeconds: 0.2 });
	meter.push([new Float32Array([1.0, 1.0])]);
	assert.equal(meter.snapshot().windowPeak, 1);

	meter.push([new Float32Array([0.1, 0.1])]);
	meter.push([new Float32Array([0.1, 0.1])]);
	meter.push([new Float32Array([0.1, 0.1])]);
	meter.push([new Float32Array([0.1, 0.1])]);
	meter.push([new Float32Array([0.1, 0.1])]);
	const dropped = meter.snapshot();
	assert.ok(Math.abs(dropped.windowPeak - 0.1) < 1e-6);
	assert.ok(dropped.windowRms < 0.101);
});

test('AudioMeter validates configuration', () => {
	assert.throws(() => new AudioMeter({ sampleRate: 0 }), RangeError);
	assert.throws(() => new AudioMeter({ windowSeconds: 0 }), RangeError);
	assert.throws(() => new AudioMeter({ publishIntervalSeconds: 0 }), RangeError);
});
