#!/usr/bin/env node
/**
 * Generate ITU-T G.227 filter coefficients using g227-filter.js.
 *
 * Usage:
 *   node scripts/generate_coeffs.js                 # Write to ./coeffs.json
 *   node scripts/generate_coeffs.js --stdout        # Print JSON to stdout
 *   node scripts/generate_coeffs.js --output -      # Print JSON to stdout
 *   node scripts/generate_coeffs.js --output <path> # Write to specified file
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { designG227Filter } from '../g227-filter.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUTPUT_PATH = path.resolve(SCRIPT_DIR, '..', 'coeffs.json');
const SAMPLE_RATES = [44100, 48000];

function parseOutputTarget(argv) {
	if (argv.includes('--stdout')) return null;
	const idx = argv.indexOf('--output');
	if (idx === -1) return DEFAULT_OUTPUT_PATH;
	const value = argv[idx + 1];
	if (!value) {
		throw new Error('Missing path after --output');
	}
	if (value === '-') return null;
	return path.resolve(value);
}

const outputPath = parseOutputTarget(process.argv.slice(2));
const coeffs = {};

for (const sr of SAMPLE_RATES) {
	const filter = designG227Filter(sr);
	coeffs[String(sr)] = {
		sos: filter.sos,
		fir: filter.fir,
		normalization_factor: filter.normalizationFactor,
	};
}

const json = JSON.stringify(coeffs, null, 2) + '\n';
if (outputPath === null) {
	process.stdout.write(json);
} else {
	fs.writeFileSync(outputPath, json, 'utf8');
	console.log(`Generated ${outputPath}`);
}
