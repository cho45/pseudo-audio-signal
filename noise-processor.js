// AudioWorkletGlobalScope
class NoiseProcessor extends AudioWorkletProcessor {
	constructor(opts) {
		super();
		this.type = opts.processorOptions?.type || 'whitenoise';

		this.func = {
			whitenoise: function (chData) {
				const stdDev = 1;
				const mean = 0;
				for (let i = 0; i < chData.length; i += 2) {
					// Whitenoise by Box-Muller transform
					// Use 1.0 - Math.random() to avoid Math.log(0)
					const a = 1.0 - Math.random();
					const b = Math.random();
					const r = Math.sqrt(-2 * Math.log(a)) * stdDev;
					const theta = 2 * Math.PI * b;
					chData[i] = r * Math.sin(theta) + mean;
					if (i + 1 < chData.length) {
						chData[i + 1] = r * Math.cos(theta) + mean;
					}
				}
			}
		}[this.type];

		if (!this.func) {
			throw new Error(`unsupported noise type ${this.type}`);
		}
	}

	process(_inputs, outputs, _parameters) {
		const output = outputs[0];

		for (let ch = 0; ch < output.length; ch++) {
			this.func(output[ch]);
		}

		return true;
	}
}

registerProcessor('noise-processor', NoiseProcessor);
