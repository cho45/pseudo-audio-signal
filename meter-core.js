/**
 * Channel-count independent true-RMS and true-peak meter state.
 * This module has no Web Audio or application dependencies.
 */
export class AudioMeter {
	constructor({
		sampleRate = 48000,
		windowSeconds = 2,
		publishIntervalSeconds = 0.1,
	} = {}) {
		if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
			throw new RangeError(`Invalid sampleRate: ${sampleRate}`);
		}
		if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) {
			throw new RangeError(`Invalid windowSeconds: ${windowSeconds}`);
		}
		if (!Number.isFinite(publishIntervalSeconds) || publishIntervalSeconds <= 0) {
			throw new RangeError(`Invalid publishIntervalSeconds: ${publishIntervalSeconds}`);
		}

		this.sampleRate = sampleRate;
		this.windowSeconds = windowSeconds;
		this.publishIntervalSeconds = publishIntervalSeconds;
		this.reset();
	}

	reset() {
		this.windowRing = [];
		this.windowSumSq = 0;
		this.windowSampleCount = 0;
		this.cumulativeSumSq = 0;
		this.cumulativeSampleCount = 0;
		this.cumulativeAbsSum = 0;
		this.cumulativePeak = 0;
		this.cumulativeClippedCount = 0;
		this.publishSumSq = 0;
		this.publishAbsSum = 0;
		this.publishSampleCount = 0;
		this.publishPeak = 0;
		this.publishClippedCount = 0;
	}

	resetPublish() {
		this.publishSumSq = 0;
		this.publishAbsSum = 0;
		this.publishSampleCount = 0;
		this.publishPeak = 0;
		this.publishClippedCount = 0;
	}

	push(channels) {
		if (!Array.isArray(channels) && !ArrayBuffer.isView(channels)) {
			throw new TypeError('channels must be an array or typed-array view');
		}

		const channelArrays = Array.isArray(channels) ? channels : [channels];
		const frameLength = channelArrays.length > 0 ? channelArrays[0]?.length ?? 0 : 0;
		if (frameLength === 0) return this.snapshot();

		let sumSq = 0;
		let absSum = 0;
		let peak = 0;
		let clippedCount = 0;
		let sampleCount = 0;

		for (const channel of channelArrays) {
			if (!channel || channel.length !== frameLength) continue;
			for (let i = 0; i < frameLength; i++) {
				const sample = Number(channel[i]);
				if (!Number.isFinite(sample)) continue;
				const abs = Math.abs(sample);
				sumSq += sample * sample;
				absSum += abs;
				sampleCount++;
				if (abs > peak) peak = abs;
				if (abs >= 1) clippedCount++;
			}
		}

		this.cumulativeSumSq += sumSq;
		this.cumulativeAbsSum += absSum;
		this.cumulativeSampleCount += sampleCount;
		this.cumulativePeak = Math.max(this.cumulativePeak, peak);
		this.cumulativeClippedCount += clippedCount;

		this.publishSumSq += sumSq;
		this.publishAbsSum += absSum;
		this.publishSampleCount += sampleCount;
		this.publishPeak = Math.max(this.publishPeak, peak);
		this.publishClippedCount += clippedCount;

		this.windowRing.push({
			duration: frameLength / this.sampleRate,
			sumSq,
			absSum,
			sampleCount,
			peak,
		});
		this.windowSumSq += sumSq;
		this.windowSampleCount += sampleCount;

		const maxDuration = this.windowSeconds;
		let duration = 0;
		for (let i = this.windowRing.length - 1; i >= 0; i--) duration += this.windowRing[i].duration;
		while (this.windowRing.length > 0 && duration > maxDuration) {
			const oldest = this.windowRing.shift();
			duration -= oldest.duration;
			this.windowSumSq -= oldest.sumSq;
			this.windowSampleCount -= oldest.sampleCount;
		}

		return this.snapshot();
	}

	snapshot() {
		let windowPeak = 0;
		for (const block of this.windowRing) {
			if (block.peak > windowPeak) windowPeak = block.peak;
		}
		return {
			rms: this.publishSampleCount > 0
				? Math.sqrt(this.publishSumSq / this.publishSampleCount)
				: 0,
			averageAbsolute: this.publishSampleCount > 0
				? this.publishAbsSum / this.publishSampleCount
				: 0,
			peak: this.cumulativePeak,
			windowRms: this.windowSampleCount > 0
				? Math.sqrt(this.windowSumSq / this.windowSampleCount)
				: 0,
			windowPeak,
			blockPeak: this.publishPeak,
			clippedCount: this.cumulativeClippedCount,
			blockClippedCount: this.publishClippedCount,
		};
	}
}
