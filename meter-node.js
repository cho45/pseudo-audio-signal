export class MeterNode extends AudioWorkletNode {
	constructor(context, options = {}) {
		super(context, 'independent-audio-meter', {
			numberOfInputs: 1,
			numberOfOutputs: 1,
			outputChannelCount: [options.channelCount ?? 1],
			channelCount: options.channelCount ?? 1,
			channelCountMode: 'explicit',
			channelInterpretation: 'speakers',
			processorOptions: {
				windowSeconds: options.windowSeconds ?? 2,
				publishIntervalMs: options.publishIntervalMs ?? 100,
			},
		});

		this.onmeter = null;
		this.onmeterreset = null;
		this.port.onmessage = (event) => {
			if (event.data?.type === 'meter' && typeof this.onmeter === 'function') {
				this.onmeter(event.data);
			} else if (event.data?.type === 'meter-reset') {
				if (typeof this.onmeterreset === 'function') {
					this.onmeterreset(event.data);
				}
			}
		};
	}

	static async addModule(context) {
		await context.audioWorklet.addModule(new URL('./meter-processor.js', import.meta.url));
	}

	reset() {
		this.port.postMessage({ type: 'reset' });
	}

	requestSnapshot() {
		this.port.postMessage({ type: 'snapshot' });
	}
}
