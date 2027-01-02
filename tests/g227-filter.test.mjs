import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
	SPECTRUM_F_MIN,
	SPECTRUM_F_MAX,
	evalG227Gain,
	evalG227RelativeLossDb,
	evalPolyMag,
	evalSosMag,
	besselI0,
	designG227Filter,
	freqToX,
	calcAnalyserG227ExpectedDb,
} from '../g227-filter.js';
import {
	parseFiniteNumber,
	linearToDbfs,
	formatDbfs,
	calcCrestFactorDb,
	calcCalibratedVoltageMv,
	normalizeOutputDevices,
} from '../measurement-utils.js';

function runCascadeImpulse(sos, fir, length = 4096) {
	let sig = new Float64Array(length);
	sig[0] = 1.0;
	for (const sec of sos) {
		const { num, den } = sec;
		const next = new Float64Array(length);
		for (let n = 0; n < length; n++) {
			let acc = 0;
			for (let k = 0; k < num.length; k++) {
				if (n - k >= 0) acc += num[k] * sig[n - k];
			}
			for (let k = 1; k < den.length; k++) {
				if (n - k >= 0) acc -= den[k] * next[n - k];
			}
			next[n] = acc;
		}
		sig = next;
	}
	const y = new Float64Array(length);
	for (let n = 0; n < length; n++) {
		let acc = 0;
		for (let k = 0; k < fir.length; k++) {
			if (n - k >= 0) acc += fir[k] * sig[n - k];
		}
		y[n] = acc;
	}
	return y;
}

test('evalG227RelativeLossDb matches reference ITU-T G.227 curve', () => {
	assert.ok(Math.abs(evalG227RelativeLossDb(0) - 29.993) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(600)) < 1e-12);
	assert.ok(Math.abs(evalG227RelativeLossDb(33) - 20.089) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(50) - 16.758) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(100) - 11.005) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(300) - 2.656) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(1000) - 1.524) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(3000) - 17.916) < 0.01);
	assert.ok(Math.abs(evalG227RelativeLossDb(10000) - 45.192) < 0.01);
});

test('besselI0 basic properties', () => {
	assert.equal(besselI0(0), 1);
	assert.ok(Math.abs(besselI0(8.0) - 427.5641157218) < 1e-6);
});

test('designG227Filter validates arguments', () => {
	assert.throws(() => designG227Filter(0), RangeError);
	assert.throws(() => designG227Filter(-48000), RangeError);
	assert.throws(() => designG227Filter(NaN), RangeError);
	assert.throws(() => designG227Filter(3000), RangeError);
	assert.throws(() => designG227Filter(48000, { firLength: 96 }), RangeError);
	assert.throws(() => designG227Filter(48000, { firLength: 1 }), RangeError);
	assert.throws(() => designG227Filter(48000, { firLength: 2.5 }), RangeError);
});

for (const sr of [32000, 44100, 48000, 88200, 96000, 192000]) {
	test(`designG227Filter accuracy, symmetry, and stability at ${sr}Hz`, () => {
		const res = designG227Filter(sr);
		assert.equal(res.sampleRate, sr);
		assert.equal(res.fir.length, 97);
		assert.equal(res.sos.length, 2);
		for (const sec of res.sos) {
			assert.equal(sec.num.length, 3);
			assert.equal(sec.den.length, 3);
			assert.equal(sec.den[0], 1);
		}

		// Type-I exact symmetry
		for (let i = 0; i < 48; i++) {
			assert.ok(Math.abs(res.fir[i] - res.fir[96 - i]) < 1e-15);
		}

		// Frequency-domain error & band power
		let sqFig2 = 0;
		let maxFig2 = 0;
		let nFig2 = 0;
		let sqTel = 0;
		let nTel = 0;
		let pThFig2 = 0;
		let pAcFig2 = 0;
		let pThTel = 0;
		let pAcTel = 0;

		const step = 10;
		for (let f = 50; f <= 10000; f += step) {
			const w = (2 * Math.PI * f) / sr;
			const hTheory = evalG227Gain(f);
			const hIir = evalSosMag(res.sos, w);
			const hFir = evalPolyMag(res.fir, w);
			const hActual = hIir * hFir;
			const errDb = 20 * Math.log10(hActual / hTheory);

			sqFig2 += errDb * errDb;
			nFig2++;
			if (Math.abs(errDb) > maxFig2) maxFig2 = Math.abs(errDb);

			const wt = f === 50 || f === 10000 ? 0.5 : 1.0;
			pThFig2 += wt * hTheory * hTheory;
			pAcFig2 += wt * hActual * hActual;

			if (f >= 300 && f <= 3400) {
				sqTel += errDb * errDb;
				nTel++;
				const wTel = f === 300 || f === 3400 ? 0.5 : 1.0;
				pThTel += wTel * hTheory * hTheory;
				pAcTel += wTel * hActual * hActual;
			}
		}

		const rmseFig2 = Math.sqrt(sqFig2 / nFig2);
		const rmseTel = Math.sqrt(sqTel / nTel);
		const powerErrFig2Db = 10 * Math.log10(pAcFig2 / pThFig2);
		const powerErrTelDb = 10 * Math.log10(pAcTel / pThTel);

		assert.ok(rmseFig2 < (sr >= 44100 ? 0.004 : 0.01), `Fig2 RMSE too high: ${rmseFig2}`);
		assert.ok(maxFig2 < 0.025, `Fig2 max error too high: ${maxFig2}`);
		assert.ok(rmseTel < 0.005, `Telephone RMSE too high: ${rmseTel}`);
		assert.ok(Math.abs(powerErrFig2Db) < 0.02, `Fig2 power error too high: ${powerErrFig2Db}`);
		assert.ok(Math.abs(powerErrTelDb) < 0.02, `Tel power error too high: ${powerErrTelDb}`);

		// Time-domain stability & RMS normalization (Parseval check)
		const impulseResp = runCascadeImpulse(res.sos, res.fir, 4096);
		assert.ok(Math.abs(impulseResp[4095]) < 1e-6, `Impulse response tail not decayed: ${impulseResp[4095]}`);

		let energy = 0;
		for (let i = 0; i < impulseResp.length; i++) {
			energy += impulseResp[i] * impulseResp[i];
		}
		const normalizedEnergy = energy * res.normalizationFactor * res.normalizationFactor;
		assert.ok(
			normalizedEnergy > 0.998 && normalizedEnergy < 1.002,
			`Normalized impulse energy out of range: ${normalizedEnergy}`
		);
	});
}

test('SOS keeps float32 quantization error minimal at 192kHz and balances inter-stage gain', () => {
	const res192 = designG227Filter(192000);
	const sosF32 = res192.sos.map((sec) => ({
		num: Array.from(new Float32Array(sec.num)),
		den: Array.from(new Float32Array(sec.den)),
	}));

	let maxF32ErrDb = 0;
	for (let f = 50; f <= 10000; f += 10) {
		const w = (2 * Math.PI * f) / 192000;
		const h64 = evalSosMag(res192.sos, w);
		const h32 = evalSosMag(sosF32, w);
		const errDb = Math.abs(20 * Math.log10(h32 / h64));
		if (errDb > maxF32ErrDb) maxF32ErrDb = errDb;
	}
	assert.ok(maxF32ErrDb < 0.01, `192kHz SOS float32 error too high: ${maxF32ErrDb.toFixed(6)} dB`);

	for (const sr of [48000, 192000]) {
		const res = designG227Filter(sr);
		let max1 = 0;
		let max2 = 0;
		for (let f = 10; f <= 10000; f += 10) {
			const w = (2 * Math.PI * f) / sr;
			const g1 = evalPolyMag(res.sos[0].num, w) / evalPolyMag(res.sos[0].den, w);
			const g2 = evalPolyMag(res.sos[1].num, w) / evalPolyMag(res.sos[1].den, w);
			if (g1 > max1) max1 = g1;
			if (g2 > max2) max2 = g2;
		}
		assert.ok(max1 >= 1.5 && max1 <= 2.5, `sr=${sr}Hz sos[0] max gain out of range: ${max1}`);
		assert.ok(max2 >= 0.3 && max2 <= 0.7, `sr=${sr}Hz sos[1] max gain out of range: ${max2}`);
	}
});

test('scripts/generate_coeffs.js --stdout and --output match designG227Filter', () => {
	const scriptPath = fileURLToPath(new URL('../scripts/generate_coeffs.js', import.meta.url));
	const stdoutText = execFileSync(process.execPath, [scriptPath, '--stdout'], { encoding: 'utf8' });
	const fromStdout = JSON.parse(stdoutText);

	const assertMatchesDesign = (coeffs) => {
		assert.deepEqual(Object.keys(coeffs).sort(), ['44100', '48000']);
		for (const sr of [44100, 48000]) {
			const res = designG227Filter(sr);
			const ref = coeffs[String(sr)];
			assert.equal(ref.sos.length, res.sos.length);
			for (let s = 0; s < res.sos.length; s++) {
				assert.equal(ref.sos[s].num.length, 3);
				assert.equal(ref.sos[s].den.length, 3);
				for (let i = 0; i < 3; i++) {
					assert.ok(Math.abs(res.sos[s].num[i] - ref.sos[s].num[i]) < 1e-12);
					assert.ok(Math.abs(res.sos[s].den[i] - ref.sos[s].den[i]) < 1e-12);
				}
			}
			assert.equal(ref.fir.length, res.fir.length);
			for (let i = 0; i < res.fir.length; i++) {
				assert.ok(Math.abs(res.fir[i] - ref.fir[i]) < 1e-12);
			}
			assert.ok(Math.abs(res.normalizationFactor - ref.normalization_factor) < 1e-12);
		}
	};

	assertMatchesDesign(fromStdout);

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g227-coeffs-'));
	const tmpOut = path.join(tmpDir, 'coeffs.json');
	try {
		execFileSync(process.execPath, [scriptPath, '--output', tmpOut], { stdio: 'pipe' });
		const fromFile = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
		assertMatchesDesign(fromFile);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('freqToX and calcAnalyserG227ExpectedDb behave accurately', () => {
	assert.equal(freqToX(SPECTRUM_F_MIN, 1000), 0);
	assert.ok(Math.abs(freqToX(SPECTRUM_F_MAX, 1000) - 1000) < 1e-9);
	const geomMid = Math.sqrt(SPECTRUM_F_MIN * SPECTRUM_F_MAX);
	assert.ok(Math.abs(freqToX(geomMid, 1000) - 500) < 1e-9);

	const db600 = calcAnalyserG227ExpectedDb(600, 7.0, 0.1, 8192);
	const db100 = calcAnalyserG227ExpectedDb(100, 7.0, 0.1, 8192);
	const db10k = calcAnalyserG227ExpectedDb(10000, 7.0, 0.1, 8192);
	const db600Legacy = calcAnalyserG227ExpectedDb(600, 7.0, 0.1, 8192, { linearPower: false });
	assert.ok(Number.isFinite(db600));
	assert.ok(Math.abs((db600 - db100) - 11.005) < 0.01);
	assert.ok(Math.abs((db600 - db10k) - 45.192) < 0.01);
	const expectedDiff = 20 * Math.log10(Math.sqrt(Math.PI) / 2);
	assert.ok(Math.abs((db600Legacy - db600) - expectedDiff) < 1e-9);
	assert.equal(calcAnalyserG227ExpectedDb(600, 7.0, 0, 8192), -Infinity);
});

test('measurement-utils helpers handle valid and edge-case inputs', () => {
	assert.equal(parseFiniteNumber(''), null);
	assert.equal(parseFiniteNumber(null), null);
	assert.equal(parseFiniteNumber(undefined), null);
	assert.equal(parseFiniteNumber(NaN), null);
	assert.equal(parseFiniteNumber(Infinity), null);
	assert.equal(parseFiniteNumber('-20.5'), -20.5);
	assert.equal(parseFiniteNumber(0), 0);

	assert.equal(linearToDbfs(0), null);
	assert.equal(linearToDbfs(-1), null);
	assert.ok(Math.abs(linearToDbfs(0.1) - -20) < 1e-9);
	assert.equal(formatDbfs(0), '-∞');
	assert.equal(formatDbfs(0.1), '-20.00');

	assert.equal(calcCrestFactorDb(0, 0.1), null);
	assert.equal(calcCrestFactorDb(1, 0), null);
	assert.ok(Math.abs(calcCrestFactorDb(Math.SQRT2, 1) - 3.0103) < 0.001);

	assert.equal(calcCalibratedVoltageMv(0.1, -20, ''), null);
	assert.equal(calcCalibratedVoltageMv(0.1, -20, 0), null);
	assert.equal(calcCalibratedVoltageMv(0.1, -20, -10), null);
	assert.ok(Math.abs(calcCalibratedVoltageMv(0.1, -20, 100) - 100) < 1e-9);
	assert.ok(Math.abs(calcCalibratedVoltageMv(0.1 * Math.sqrt(10), -20, 100) - 316.2278) < 0.001);
});

test('normalizeOutputDevices filters, deduplicates, and labels audio outputs', () => {
	assert.deepEqual(normalizeOutputDevices(null), { devices: [], hasUnnamed: false });
	assert.deepEqual(normalizeOutputDevices([]), { devices: [], hasUnnamed: true });

	const res = normalizeOutputDevices([
		{ kind: 'audioinput', deviceId: 'mic-1', label: 'Mic' },
		{ kind: 'audiooutput', deviceId: '', label: 'Empty ID' },
		{ kind: 'audiooutput', deviceId: 'default', label: 'System Default' },
		{ kind: 'audiooutput', deviceId: 'dac-1', label: '  USB DAC 96k  ' },
		{ kind: 'audiooutput', deviceId: 'dac-1', label: 'Duplicate' },
		{ kind: 'audiooutput', deviceId: 'dac-2', label: '   ' },
	]);

	assert.equal(res.hasUnnamed, true);
	assert.deepEqual(res.devices, [
		{ deviceId: 'dac-1', label: 'USB DAC 96k', hasLabel: true },
		{ deviceId: 'dac-2', label: '出力デバイス 2', hasLabel: false },
	]);

	const named = normalizeOutputDevices([
		{ kind: 'audiooutput', deviceId: 'dac-1', label: 'USB DAC' },
	]);
	assert.equal(named.hasUnnamed, false);
});
