#!/usr/bin/env node
/**
 * Generate ITU-T G.227 pseudo-audio / test signal WAV files.
 *
 * Usage:
 *   node scripts/generate_wav.js [options]
 */

import fs from 'node:fs';
import path from 'node:path';
import { generateSignalSamples, encodeWav } from '../wav-generator.js';
import { formatDbfs } from '../measurement-utils.js';

function printHelp() {
	console.log(`Usage: node scripts/generate_wav.js [options]

Options:
  --type <type>        Signal type: pseudoAudio, whitenoise, sine1000Hz, sine1500Hz, sineCustom (default: pseudoAudio)
  --freq <Hz>          Frequency for sineCustom (default: 1000)
  --sr <Hz>            Sample rate (default: 48000)
  --duration <sec>     Duration in seconds (default: 10)
  --gain <dB>          Output gain relative to RMS=1.0 (default: -20)
  --offset-10db        Apply +10dB offset (for F3E, F1E, G1E)
  --bits <16|24>       PCM bit depth (default: 24)
  --seed <int>         Optional PRNG seed for reproducible noise
  -o, --output <path>  Output WAV file path
  -h, --help           Show this help
`);
}

function parseArgs(argv) {
	const opts = {
		waveType: 'pseudoAudio',
		customFreq: 1000,
		sampleRate: 48000,
		durationSec: 10,
		gainDb: -20,
		offset10dB: false,
		bitDepth: 24,
		seed: null,
		output: null,
		help: false,
	};

	const readValue = (i, flag) => {
		const val = argv[i + 1];
		if (val === undefined) throw new Error(`Missing value for ${flag}`);
		return val;
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case '-h':
			case '--help':
				opts.help = true;
				break;
			case '--type':
				opts.waveType = readValue(i++, arg);
				break;
			case '--freq':
				opts.customFreq = Number(readValue(i++, arg));
				break;
			case '--sr':
				opts.sampleRate = Number(readValue(i++, arg));
				break;
			case '--duration':
				opts.durationSec = Number(readValue(i++, arg));
				break;
			case '--gain':
				opts.gainDb = Number(readValue(i++, arg));
				break;
			case '--offset-10db':
				opts.offset10dB = true;
				break;
			case '--bits':
				opts.bitDepth = Number(readValue(i++, arg));
				break;
			case '--seed':
				opts.seed = Number(readValue(i++, arg));
				break;
			case '-o':
			case '--output':
				opts.output = path.resolve(readValue(i++, arg));
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	if (!opts.output) {
		opts.output = path.resolve(
			`${opts.waveType}_${opts.sampleRate}Hz_${opts.durationSec}s_${opts.bitDepth}bit.wav`
		);
	}
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
	printHelp();
	process.exit(0);
}

const result = generateSignalSamples({
	waveType: opts.waveType,
	sampleRate: opts.sampleRate,
	durationSec: opts.durationSec,
	gainDb: opts.gainDb,
	offset10dB: opts.offset10dB,
	customFreq: opts.customFreq,
	seed: opts.seed,
});
const wavBytes = encodeWav(result.samples, result.sampleRate, { bitDepth: opts.bitDepth });

fs.mkdirSync(path.dirname(opts.output), { recursive: true });
fs.writeFileSync(opts.output, wavBytes);

console.log(
	`Generated ${opts.output} (${opts.waveType}, ${result.sampleRate}Hz, ${opts.bitDepth}-bit, ${result.durationSec.toFixed(2)}s, ${wavBytes.length} bytes)`
);
console.log(
	`  RMS: ${result.rms.toFixed(5)} (${formatDbfs(result.rms)} dBFS), Peak: ${result.peak.toFixed(5)} (${formatDbfs(result.peak)} dBFS)`
);
if (result.clippedSamples > 0) {
	console.warn(`  WARNING: ${result.clippedSamples} samples clipped (|x| >= 1.0)`);
}
