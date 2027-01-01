#!/usr/bin/env node
/**
 * Generate ITU-T G.227 pseudo-audio / test signal WAV files (streaming).
 *
 * Usage:
 *   node scripts/generate_wav.js [options]
 */

import fs from 'node:fs';
import path from 'node:path';
import { createWavHeader, forEachSignalChunk, encodePcmChunk, createRng } from '../wav-generator.js';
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
  --bits <16|24|32>    Format: 16/24-bit PCM or 32-bit IEEE float (default: 24)
  --no-dither          Disable TPDF dither for 16-bit PCM output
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
		dither: null,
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
			case '--no-dither':
				opts.dither = false;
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

	if (opts.dither === null) {
		opts.dither = opts.bitDepth === 16;
	}
	if (!opts.output) {
		const bitLabel = opts.bitDepth === 32 ? '32bit-float' : `${opts.bitDepth}bit`;
		opts.output = path.resolve(
			`${opts.waveType}_${opts.sampleRate}Hz_${opts.durationSec}s_${bitLabel}.wav`
		);
	}
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
	printHelp();
	process.exit(0);
}

const chunkSize = 4096;
const numSamples = Math.round(opts.sampleRate * opts.durationSec);
const bytesPerSample = opts.bitDepth / 8;
const header = createWavHeader(numSamples, opts.sampleRate, { bitDepth: opts.bitDepth });
const chunkBytes = new Uint8Array(chunkSize * bytesPerSample);
const ditherSeed = opts.seed !== null ? (opts.seed ^ 0x9e3779b9) >>> 0 : null;
const ditherRng = opts.bitDepth === 16 && opts.dither ? createRng(ditherSeed) : null;

fs.mkdirSync(path.dirname(opts.output), { recursive: true });
const fd = fs.openSync(opts.output, 'w');
let totalBytes = 0;
let result;
try {
	fs.writeSync(fd, header);
	totalBytes += header.length;
	result = forEachSignalChunk(
		{
			waveType: opts.waveType,
			sampleRate: opts.sampleRate,
			durationSec: opts.durationSec,
			gainDb: opts.gainDb,
			offset10dB: opts.offset10dB,
			customFreq: opts.customFreq,
			seed: opts.seed,
			chunkSize,
		},
		(chunk) => {
			const end = encodePcmChunk(chunk, chunkBytes, 0, opts.bitDepth, ditherRng);
			fs.writeSync(fd, chunkBytes, 0, end);
			totalBytes += end;
		}
	);
} finally {
	fs.closeSync(fd);
}

const formatLabel = opts.bitDepth === 32 ? '32-bit float' : `${opts.bitDepth}-bit PCM`;
console.log(
	`Generated ${opts.output} (${opts.waveType}, ${result.sampleRate}Hz, ${formatLabel}, ${result.durationSec.toFixed(2)}s, ${totalBytes} bytes)`
);
console.log(
	`  RMS: ${result.rms.toFixed(5)} (${formatDbfs(result.rms)} dBFS), Peak: ${result.peak.toFixed(5)} (${formatDbfs(result.peak)} dBFS)`
);
if (result.clippedSamples > 0) {
	console.warn(`  WARNING: ${result.clippedSamples} samples clipped (|x| >= 1.0)`);
}
