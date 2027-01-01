export class NoiseNode extends AudioWorkletNode {
	constructor(context, opts) {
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
		const processor = (() => {
			// AudioWorkletGlobalScope
			class NoiseProcessor extends AudioWorkletProcessor {
				constructor(opts) {
					super();
					this.type = opts.processorOptions.type;

					this.func = {
						whitenoise: function (chData) {
							const stdDev = 1;
							const mean = 0;
							for (let i = 0; i < chData.length; i += 2) {
								// Whitenoise by Box-Muller transform
								// Use 1.0 - Math.random() to avoid Math.log(0)
								const a = 1.0 - Math.random(), b = Math.random();
								const r = Math.sqrt(-2 * Math.log(a)) * stdDev;
								const theta = 2 * Math.PI * b;
								chData[i] = r * Math.sin(theta) + mean;
								if (i + 1 < chData.length) {
									chData[i + 1] = r * Math.cos(theta) + mean;
								}
							}
						}
					}[this.type];
					
					if (!this.func) throw `unsupported noise type ${this.type}`;
				}

				process(inputs, outputs, _parameters) {
					const output = outputs[0];

					for (let ch = 0; ch < output.length; ch++) {
						const chData = output[ch];
						this.func(chData);
					}

					return true;
				}
			}

			registerProcessor('noise-processor', NoiseProcessor);
		}).toString();

		const url = URL.createObjectURL(new Blob(['(', processor, ')()'], { type: 'application/javascript' }));
		try {
			await context.audioWorklet.addModule(url);
		} finally {
			URL.revokeObjectURL(url);
		}
	}
}
