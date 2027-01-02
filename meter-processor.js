import { AudioMeter } from './meter-core.js';

// AudioWorklet processor for generic, reusable audio metering.
class AudioMeterProcessor extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const processorOptions = options?.processorOptions ?? {};
		const publishIntervalMs = processorOptions.publishIntervalMs ?? 100;
		if (!Number.isFinite(publishIntervalMs) || publishIntervalMs <= 0) {
			throw new RangeError(`Invalid publishIntervalMs: ${publishIntervalMs}`);
		}
		this.meter = new AudioMeter({
			sampleRate: globalThis.sampleRate,
			windowSeconds: processorOptions.windowSeconds ?? 2,
		});
		this.elapsedSamples = 0;
		this.publishIntervalSamples = Math.max(
			1,
			Math.round(globalThis.sampleRate * publishIntervalMs / 1000)
		);

		this.port.onmessage = (event) => {
			if (event.data?.type === 'reset') {
				this.meter.reset();
				this.elapsedSamples = 0;
				this.port.postMessage({ type: 'meter-reset', ...this.meter.snapshot() });
			} else if (event.data?.type === 'snapshot') {
				this.port.postMessage({ type: 'meter', ...this.meter.snapshot() });
			}
		};
	}

	process(inputs, outputs) {
		const input = inputs[0];
		const output = outputs[0];

		if (output) {
			for (let channel = 0; channel < output.length; channel++) {
				const inputChannel = input?.[channel];
				if (inputChannel) {
					output[channel].set(inputChannel);
				} else {
					output[channel].fill(0);
				}
			}
		}

		if (input?.length) {
			const frameLength = input[0]?.length ?? 0;
			this.meter.push(input);
			this.elapsedSamples += frameLength;
			if (this.elapsedSamples >= this.publishIntervalSamples) {
				this.elapsedSamples = 0;
				this.port.postMessage({ type: 'meter', ...this.meter.snapshot() });
				this.meter.resetPublish();
			}
		}

		return true;
	}
}

registerProcessor('independent-audio-meter', AudioMeterProcessor);
