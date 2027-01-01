import { generateWavBuffer } from './wav-generator.js';

self.addEventListener('message', (event) => {
	let lastReport = 0;
	try {
		const result = generateWavBuffer({
			...event.data,
			onProgress(progress) {
				const now = performance.now();
				if (progress >= 1 || now - lastReport >= 100) {
					lastReport = now;
					self.postMessage({ type: 'progress', progress });
				}
			},
		});
		const { bytes, sampleRate, durationSec, rms, peak, clippedSamples } = result;
		self.postMessage(
			{ type: 'done', buffer: bytes.buffer, sampleRate, durationSec, rms, peak, clippedSamples },
			[bytes.buffer]
		);
	} catch (err) {
		self.postMessage({ type: 'error', message: err?.message ?? String(err) });
	}
});
