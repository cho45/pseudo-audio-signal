import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioMeter } from '../meter-core.js';

test('AudioMeter computes sample-exact RMS, average absolute, peak, and clip count', () => {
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

test('AudioMeter decays cleanly to exact zero after loud signal without NaN drift', () => {
	const meter = new AudioMeter({ sampleRate: 48000, windowSeconds: 0.5 });
	const loud = new Float32Array(128).fill(10);
	const fractionalA = new Float32Array(128).fill(0.3);
	const fractionalB = new Float32Array(128).fill(0.001);
	const silence = new Float32Array(128);
	// 2進浮動小数点で丸め誤差が出る値を混在させて加減算ドリフトを誘発する
	for (let i = 0; i < 60; i++) meter.push([loud]);
	for (let i = 0; i < 40; i++) meter.push([fractionalA]);
	for (let i = 0; i < 40; i++) meter.push([fractionalB]);
	for (let i = 0; i < 300; i++) meter.push([silence]);
	const stats = meter.snapshot();
	assert.equal(stats.windowRms, 0);
	assert.equal(stats.windowPeak, 0);
	assert.ok(!Number.isNaN(stats.windowRms));
	assert.equal(stats.peak, 10);
});

test('AudioMeter ring buffer handles wrap-around and dynamic growth accurately', () => {
	// Wrap-around with 128-sample blocks at 48 kHz (window = 1s = 375 blocks)
	const meter = new AudioMeter({ sampleRate: 48000, windowSeconds: 1 });
	const initialCap = meter.ringCapacity;
	const quiet = new Float32Array(128).fill(0.2);
	const loud = new Float32Array(128).fill(0.8);
	for (let i = 0; i < 1000; i++) meter.push([i < 500 ? loud : quiet]);
	assert.equal(meter.ringCapacity, initialCap, '128-sample blocks must not grow ring');
	const s = meter.snapshot();
	assert.ok(Math.abs(s.windowRms - 0.2) < 1e-6);
	assert.ok(Math.abs(s.windowPeak - 0.2) < 1e-6);

	// Tiny blocks forcing ring growth (2-sample blocks across 1s at 1000 Hz = 500 blocks)
	const tiny = new AudioMeter({ sampleRate: 1000, windowSeconds: 1 });
	const bLow = new Float32Array([0.1, 0.1]);
	const bHigh = new Float32Array([0.5, 0.5]);
	for (let i = 0; i < 250; i++) tiny.push([bLow]);
	for (let i = 0; i < 250; i++) tiny.push([bHigh]);
	assert.ok(tiny.ringCapacity > 16);
	const ts = tiny.snapshot();
	assert.ok(Math.abs(ts.windowRms - Math.sqrt((0.01 + 0.25) / 2)) < 1e-6);
	assert.ok(Math.abs(ts.windowPeak - 0.5) < 1e-6);
});

test('AudioMeter retains at least one block even when block exceeds windowSeconds', () => {
	const meter = new AudioMeter({ sampleRate: 1000, windowSeconds: 0.05 });
	meter.push([new Float32Array(200).fill(0.3)]);
	const stats = meter.snapshot();
	assert.ok(Math.abs(stats.windowRms - 0.3) < 1e-6);
	assert.ok(Math.abs(stats.windowPeak - 0.3) < 1e-6);
});

test('AudioMeter validates configuration', () => {
	assert.throws(() => new AudioMeter({ sampleRate: 0 }), RangeError);
	assert.throws(() => new AudioMeter({ windowSeconds: 0 }), RangeError);
});
