import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
	createRng,
	generateWhiteNoise,
	generateSignalSamples,
	encodeWav,
	generateWavBuffer,
} from '../wav-generator.js';

function parseWavHeader(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const ascii = (start, len) => String.fromCharCode(...bytes.slice(start, start + len));
	return {
		riff: ascii(0, 4),
		chunkSize: view.getUint32(4, true),
		wave: ascii(8, 4),
		fmt: ascii(12, 4),
		fmtSize: view.getUint32(16, true),
		audioFormat: view.getUint16(20, true),
		numChannels: view.getUint16(22, true),
		sampleRate: view.getUint32(24, true),
		byteRate: view.getUint32(28, true),
		blockAlign: view.getUint16(32, true),
		bitDepth: view.getUint16(34, true),
		data: ascii(36, 4),
		dataSize: view.getUint32(40, true),
	};
}

function decodePcmSample(bytes, index, bitDepth) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bitDepth === 16) {
		return view.getInt16(44 + index * 2, true) / 32767;
	}
	const off = 44 + index * 3;
	let val = bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16);
	if (val & 0x800000) val -= 0x1000000;
	return val / 8388607;
}

function dftPower(samples, sampleRate, freqHz) {
	const w = (2 * Math.PI * freqHz) / sampleRate;
	let re = 0;
	let im = 0;
	for (let n = 0; n < samples.length; n++) {
		re += samples[n] * Math.cos(-w * n);
		im += samples[n] * Math.sin(-w * n);
	}
	return re * re + im * im;
}

test('encodeWav writes valid 16-bit and 24-bit mono PCM headers and clamps', () => {
	const input = new Float64Array([-1.5, -0.5, 0, 0.5, 1.5]);

	for (const bitDepth of [16, 24]) {
		const wav = encodeWav(input, 48000, { bitDepth });
		const bytesPerSample = bitDepth / 8;
		assert.equal(wav.length, 44 + input.length * bytesPerSample);

		const h = parseWavHeader(wav);
		assert.equal(h.riff, 'RIFF');
		assert.equal(h.wave, 'WAVE');
		assert.equal(h.fmt, 'fmt ');
		assert.equal(h.fmtSize, 16);
		assert.equal(h.audioFormat, 1);
		assert.equal(h.numChannels, 1);
		assert.equal(h.sampleRate, 48000);
		assert.equal(h.bitDepth, bitDepth);
		assert.equal(h.blockAlign, bytesPerSample);
		assert.equal(h.byteRate, 48000 * bytesPerSample);
		assert.equal(h.data, 'data');
		assert.equal(h.dataSize, input.length * bytesPerSample);
		assert.equal(h.chunkSize, 36 + h.dataSize);

		assert.ok(Math.abs(decodePcmSample(wav, 0, bitDepth) - -1) < 1e-4);
		assert.ok(Math.abs(decodePcmSample(wav, 1, bitDepth) - -0.5) < 1e-4);
		assert.ok(Math.abs(decodePcmSample(wav, 2, bitDepth)) < 1e-6);
		assert.ok(Math.abs(decodePcmSample(wav, 3, bitDepth) - 0.5) < 1e-4);
		assert.ok(Math.abs(decodePcmSample(wav, 4, bitDepth) - 1) < 1e-4);
	}

	assert.throws(() => encodeWav(input, 48000, { bitDepth: 8 }), RangeError);
	assert.throws(() => encodeWav(input, 0, { bitDepth: 16 }), RangeError);
});

test('encodeWav writes valid 32-bit IEEE float WAV preserving samples > 1.0', () => {
	const input = new Float64Array([-1.5, -0.5, 0, 0.5, 1.5]);
	const wav = encodeWav(input, 48000, { bitDepth: 32 });
	assert.equal(wav.length, 44 + input.length * 4);
	const h = parseWavHeader(wav);
	assert.equal(h.audioFormat, 3);
	assert.equal(h.numChannels, 1);
	assert.equal(h.sampleRate, 48000);
	assert.equal(h.bitDepth, 32);
	assert.equal(h.blockAlign, 4);
	assert.equal(h.byteRate, 48000 * 4);
	assert.equal(h.dataSize, input.length * 4);
	const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
	for (let i = 0; i < input.length; i++) {
		assert.equal(view.getFloat32(44 + i * 4, true), input[i]);
	}
});

test('16-bit TPDF dither is deterministic with seed and stays within ±1 LSB', () => {
	const input = new Float64Array(4000).fill(0);
	const a = encodeWav(input, 48000, { bitDepth: 16, dither: true, ditherRng: createRng(99) });
	const b = encodeWav(input, 48000, { bitDepth: 16, dither: true, ditherRng: createRng(99) });
	assert.deepEqual(a, b);
	const view = new DataView(a.buffer, a.byteOffset, a.byteLength);
	let sum = 0;
	let nonZero = 0;
	for (let i = 0; i < input.length; i++) {
		const v = view.getInt16(44 + i * 2, true);
		assert.ok(v >= -1 && v <= 1, `dithered zero sample out of [-1, 1] LSB: ${v}`);
		sum += v;
		if (v !== 0) nonZero++;
	}
	assert.ok(nonZero > 0, 'Expected TPDF dither to produce non-zero samples');
	assert.ok(Math.abs(sum / input.length) < 0.05, `Expected near-zero mean, got ${sum / input.length}`);
});

test('generateWavBuffer matches generateSignalSamples + encodeWav across chunk boundaries', () => {
	const opts = { waveType: 'pseudoAudio', sampleRate: 48000, durationSec: 0.25, gainDb: -20, seed: 1234 };
	const full = generateSignalSamples(opts);
	const expectedBytes = encodeWav(full.samples, 48000, { bitDepth: 24 });
	const streamed = generateWavBuffer({ ...opts, bitDepth: 24, chunkSize: 1000 });
	assert.deepEqual(streamed.bytes, expectedBytes);
	assert.equal(streamed.rms, full.rms);
	assert.equal(streamed.peak, full.peak);
	assert.equal(streamed.clippedSamples, full.clippedSamples);
});

test('generateSignalSamples clamps sineCustom frequency to Nyquist at low sample rates', () => {
	const res = generateSignalSamples({
		waveType: 'sineCustom',
		sampleRate: 32000,
		customFreq: 19000,
		durationSec: 0.1,
		gainDb: -20,
	});
	// Clamped to 16000 Hz (Nyquist): sin(pi * n) === 0 for every integer n
	assert.ok(res.peak < 1e-12, `Expected Nyquist sine=0 when clamped to 16kHz at 32kHz SR, got peak=${res.peak}`);
});

test('createRng and generateWhiteNoise are deterministic when seeded', () => {
	const a = generateWhiteNoise(100, createRng(123));
	const b = generateWhiteNoise(100, createRng(123));
	assert.deepEqual(a, b);
	// odd length support
	const odd = generateWhiteNoise(101, createRng(456));
	assert.equal(odd.length, 101);
	assert.ok(Number.isFinite(odd[100]));
});

test('generateSignalSamples validates arguments', () => {
	assert.throws(() => generateSignalSamples({ waveType: 'invalid' }), RangeError);
	assert.throws(() => generateSignalSamples({ sampleRate: 1000 }), RangeError);
	assert.throws(() => generateSignalSamples({ durationSec: 0 }), RangeError);
	assert.throws(() => generateSignalSamples({ gainDb: NaN }), RangeError);
	assert.throws(() => generateSignalSamples({ waveType: 'sineCustom', customFreq: 0 }), RangeError);
});

test('generateSignalSamples sine wave RMS, offset, and clipping detection', () => {
	const s1 = generateSignalSamples({ waveType: 'sine1000Hz', sampleRate: 48000, durationSec: 0.5, gainDb: -20 });
	assert.ok(Math.abs(s1.rms - 0.1) < 1e-4);
	assert.ok(Math.abs(s1.peak - 0.1 * Math.SQRT2) < 1e-4);
	assert.equal(s1.clippedSamples, 0);

	const s2 = generateSignalSamples({ waveType: 'sine1000Hz', sampleRate: 48000, durationSec: 0.5, gainDb: -20, offset10dB: true });
	assert.ok(Math.abs(s2.rms - 0.1 * Math.sqrt(10)) < 1e-4);
	assert.equal(s2.clippedSamples, 0);

	const sClip = generateSignalSamples({ waveType: 'sine1000Hz', sampleRate: 48000, durationSec: 0.1, gainDb: 0 });
	assert.ok(sClip.clippedSamples > 0);
	assert.ok(sClip.peak > 1.4);
});

test('generateSignalSamples whitenoise and pseudoAudio RMS & spectral shape', () => {
	const wn1 = generateSignalSamples({ waveType: 'whitenoise', sampleRate: 48000, durationSec: 2, gainDb: -20, seed: 7 });
	const wn2 = generateSignalSamples({ waveType: 'whitenoise', sampleRate: 48000, durationSec: 2, gainDb: -20, seed: 7 });
	assert.deepEqual(wn1.samples, wn2.samples);
	assert.ok(wn1.rms > 0.095 && wn1.rms < 0.105, `whitenoise RMS=${wn1.rms}`);

	for (const sr of [48000, 96000]) {
		const pa = generateSignalSamples({ waveType: 'pseudoAudio', sampleRate: sr, durationSec: 4, gainDb: -20, seed: 42 });
		assert.ok(pa.rms > 0.092 && pa.rms < 0.108, `pseudoAudio(${sr}Hz) RMS=${pa.rms}`);

		// Average PSD over blocks to verify G.227 shaping (300-3400Hz dominant, 10kHz strongly attenuated)
		const p600 = [];
		const p10k = [];
		let totalBand = 0;
		let telBand = 0;
		const segLen = 2048;
		const segCount = Math.floor(pa.samples.length / segLen);
		for (let s = 0; s < Math.min(segCount, 20); s++) {
			const seg = pa.samples.subarray(s * segLen, (s + 1) * segLen);
			p600.push(dftPower(seg, sr, 600));
			p10k.push(dftPower(seg, sr, 10000));
		}
		const avg600 = p600.reduce((a, b) => a + b, 0) / p600.length;
		const avg10k = p10k.reduce((a, b) => a + b, 0) / p10k.length;
		const attenDb = 10 * Math.log10(avg600 / avg10k);
		assert.ok(attenDb > 35, `Expected 10kHz attenuation > 35dB at ${sr}Hz, got ${attenDb.toFixed(1)}dB`);

		// Rough band energy check on a subset of bins
		const seg = pa.samples.subarray(0, 4096);
		for (let f = 100; f <= 12000; f += 100) {
			const p = dftPower(seg, sr, f);
			totalBand += p;
			if (f >= 300 && f <= 3400) telBand += p;
		}
		assert.ok(telBand / totalBand > 0.85, `Expected 300-3400Hz energy > 85%, got ${(telBand / totalBand * 100).toFixed(1)}%`);
	}
});

test('scripts/generate_wav.js CLI creates valid WAV file', () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g227-wav-'));
	const tmpOut = path.join(tmpDir, 'out.wav');
	try {
		execFileSync(
			process.execPath,
			[
				fileURLToPath(new URL('../scripts/generate_wav.js', import.meta.url)),
				'--type', 'pseudoAudio',
				'--sr', '48000',
				'--duration', '1',
				'--gain', '-20',
				'--bits', '24',
				'--seed', '42',
				'--output', tmpOut,
			],
			{ stdio: 'pipe' }
		);
		const bytes = new Uint8Array(fs.readFileSync(tmpOut));
		assert.equal(bytes.length, 44 + 48000 * 3);
		const h = parseWavHeader(bytes);
		assert.equal(h.riff, 'RIFF');
		assert.equal(h.wave, 'WAVE');
		assert.equal(h.sampleRate, 48000);
		assert.equal(h.bitDepth, 24);

		// Verify 32-bit float and 16-bit PCM streaming CLI options
		const tmp32 = path.join(tmpDir, 'out32.wav');
		execFileSync(
			process.execPath,
			[
				fileURLToPath(new URL('../scripts/generate_wav.js', import.meta.url)),
				'--type', 'sine1000Hz',
				'--sr', '48000',
				'--duration', '0.1',
				'--gain', '-20',
				'--bits', '32',
				'--output', tmp32,
			],
			{ stdio: 'pipe' }
		);
		const b32 = new Uint8Array(fs.readFileSync(tmp32));
		assert.equal(b32.length, 44 + 4800 * 4);
		const h32 = parseWavHeader(b32);
		assert.equal(h32.audioFormat, 3);
		assert.equal(h32.bitDepth, 32);

		const tmp16 = path.join(tmpDir, 'out16.wav');
		execFileSync(
			process.execPath,
			[
				fileURLToPath(new URL('../scripts/generate_wav.js', import.meta.url)),
				'--type', 'sine1000Hz',
				'--sr', '48000',
				'--duration', '0.1',
				'--gain', '-20',
				'--bits', '16',
				'--seed', '7',
				'--output', tmp16,
			],
			{ stdio: 'pipe' }
		);
		const b16 = new Uint8Array(fs.readFileSync(tmp16));
		assert.equal(b16.length, 44 + 4800 * 2);
		const h16 = parseWavHeader(b16);
		assert.equal(h16.audioFormat, 1);
		assert.equal(h16.bitDepth, 16);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('Vue 3 is vendored locally with zero external CDN dependencies', () => {
	const vendorPath = new URL('../vendor/vue.esm-browser.prod.js', import.meta.url);
	const stat = fs.statSync(vendorPath);
	assert.ok(stat.size > 10000, `Unexpected vendored Vue size: ${stat.size}`);

	const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
	const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
	const vueLocal = './vendor/vue.esm-browser.prod.js';

	assert.ok(html.includes(vueLocal));
	assert.ok(html.includes('type="importmap"'));
	assert.ok(html.includes('manifest.webmanifest'));
	assert.ok(!html.includes('cdn.jsdelivr.net'));
	assert.ok(!html.includes('fonts.googleapis.com'));

	assert.ok(sw.includes(vueLocal));
	assert.ok(!sw.includes('cdn.jsdelivr.net'));
	assert.ok(!sw.includes('fonts.googleapis.com'));
});
