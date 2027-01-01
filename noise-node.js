export class NoiseNode extends AudioWorkletNode {
	constructor(context, opts = {}) {
		super(context, 'noise-processor', {
			numberOfInputs: 0,
			numberOfOutputs: 1,
			channelCount: 1,
			channelCountMode: "explicit",
			channelInterpretation: "discrete",
			outputChannelCount: [1],
			processorOptions: {
				type: opts.type || 'whitenoise'
			}
		});
	}

	static async addModule(context) {
		const url = new URL('./noise-processor.js', import.meta.url);
		await context.audioWorklet.addModule(url);
	}
}
