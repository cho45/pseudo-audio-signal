#!/usr/bin/env node
/**
 * Generate ITU-T G.227 filter coefficients using g227-filter.js.
 *
 * Usage:
 *   node scripts/generate_coeffs.js
 *   node scripts/generate_coeffs.js --output /path/to/coeffs.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { designG227Filter } from '../g227-filter.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUTPUT_PATH = path.resolve(SCRIPT_DIR, '..', 'coeffs.json');
const SAMPLE_RATES = [44100, 48000];

function parseOutputPath(argv) {
	const idx = argv.indexOf('--output');
	if (idx === -1) return DEFAULT_OUTPUT_PATH;
	const value = argv[idx + 1];
	if (!value) {
		throw new Error('Missing path after --output');
	}
	return path.resolve(value);
}

const outputPath = parseOutputPath(process.argv.slice(2));
const coeffs = {};

for (const sr of SAMPLE_RATES) {
	const filter = designG227Filter(sr);
	coeffs[String(sr)] = {
		sos: filter.sos,
		fir: filter.fir,
		normalization_factor: filter.normalizationFactor,
	};
}

fs.writeFileSync(outputPath, JSON.stringify(coeffs, null, 2) + '\n', 'utf8');
console.log(`Generated ${outputPath}`);
