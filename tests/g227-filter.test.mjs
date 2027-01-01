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
} from '../measurement-utils.js';

function runCascadeImpulse(iir, fir, length = 4096) {
	const num = iir.num;
	const den = iir.den;
	const yIir = new Float64Array(length);
	for (let n = 0; n < length; n++) {
		let acc = n < num.length ? num[n] : 0;
		for (let k = 1; k < den.length; k++) {
			if (n - k >= 0) acc -= den[k] * yIir[n - k];
		}
		yIir[n] = acc;
	}
	const y = new Float64Array(length);
	for (let n = 0; n < length; n++) {
		let acc = 0;
		for (let k = 0; k < fir.length; k++) {
			if (n - k >= 0) acc += fir[k] * yIir[n - k];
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
		assert.equal(res.iir.num.length, 5);
		assert.equal(res.iir.den.length, 5);
		assert.equal(res.iir.den[0], 1);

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
			const hIir = evalPolyMag(res.iir.num, w) / evalPolyMag(res.iir.den, w);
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
		const impulseResp = runCascadeImpulse(res.iir, res.fir, 4096);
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

test('coeffs.json matches designG227Filter and scripts/generate_coeffs.js output', () => {
	const coeffsPath = new URL('../coeffs.json', import.meta.url);
	const expectedText = fs.readFileSync(coeffsPath, 'utf8');
	const coeffs = JSON.parse(expectedText);

	for (const sr of [44100, 48000]) {
		const res = designG227Filter(sr);
		const ref = coeffs[String(sr)];
		for (let i = 0; i < 5; i++) {
			assert.ok(Math.abs(res.iir.num[i] - ref.iir.num[i]) < 1e-12);
			assert.ok(Math.abs(res.iir.den[i] - ref.iir.den[i]) < 1e-12);
		}
		assert.equal(ref.fir.length, res.fir.length);
		for (let i = 0; i < res.fir.length; i++) {
			assert.ok(Math.abs(res.fir[i] - ref.fir[i]) < 1e-12);
		}
		assert.ok(Math.abs(res.normalizationFactor - ref.normalization_factor) < 1e-12);
	}

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'g227-coeffs-'));
	const tmpOut = path.join(tmpDir, 'coeffs.json');
	try {
		execFileSync(
			process.execPath,
			[fileURLToPath(new URL('../scripts/generate_coeffs.js', import.meta.url)), '--output', tmpOut],
			{ stdio: 'pipe' }
		);
		const generated = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
		assert.deepEqual(Object.keys(generated).sort(), Object.keys(coeffs).sort());
		for (const key of Object.keys(coeffs)) {
			const gen = generated[key];
			const exp = coeffs[key];
			assert.equal(gen.iir.num.length, exp.iir.num.length);
			assert.equal(gen.iir.den.length, exp.iir.den.length);
			assert.equal(gen.fir.length, exp.fir.length);
			for (let i = 0; i < exp.iir.num.length; i++) {
				assert.ok(Math.abs(gen.iir.num[i] - exp.iir.num[i]) < 1e-12);
			}
			for (let i = 0; i < exp.iir.den.length; i++) {
				assert.ok(Math.abs(gen.iir.den[i] - exp.iir.den[i]) < 1e-12);
			}
			for (let i = 0; i < exp.fir.length; i++) {
				assert.ok(Math.abs(gen.fir[i] - exp.fir[i]) < 1e-12);
			}
			assert.ok(Math.abs(gen.normalization_factor - exp.normalization_factor) < 1e-12);
		}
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
