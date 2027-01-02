/**
 * Channel-count independent sample-exact RMS and sample-peak meter state.
 * This module has no Web Audio or application dependencies.
 *
 * オーディオレンダリングスレッド上での GC グリッチを避けるため、
 * スライディングウィンドウは固定長 TypedArray の循環バッファで管理する。
 */
export class AudioMeter {
	constructor({
		sampleRate = 48000,
		windowSeconds = 2,
	} = {}) {
		if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
			throw new RangeError(`Invalid sampleRate: ${sampleRate}`);
		}
		if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) {
			throw new RangeError(`Invalid windowSeconds: ${windowSeconds}`);
		}

		this.sampleRate = sampleRate;
		this.windowSeconds = windowSeconds;
		this.windowFrames = Math.max(1, Math.round(sampleRate * windowSeconds));

		// WebAudio の標準レンダー量子 (128 samples) が再確保なしで収まる初期容量を確保
		this.ringCapacity = Math.max(16, Math.ceil(this.windowFrames / 128) + 4);
		this.ringSumSq = new Float64Array(this.ringCapacity);
		this.ringPeak = new Float64Array(this.ringCapacity);
		this.ringSampleCount = new Uint32Array(this.ringCapacity);
		this.ringFrameCount = new Uint32Array(this.ringCapacity);

		this.reset();
	}

	reset() {
		this.ringHead = 0;
		this.ringCount = 0;
		this.windowFrameCount = 0;
		this.windowSampleCount = 0;
		this.cumulativePeak = 0;
		this.cumulativeClippedCount = 0;
		this.resetPublish();
	}

	resetPublish() {
		this.publishSumSq = 0;
		this.publishAbsSum = 0;
		this.publishSampleCount = 0;
		this.publishPeak = 0;
		this.publishClippedCount = 0;
	}

	_growRing() {
		const oldCap = this.ringCapacity;
		const newCap = oldCap * 2;
		const newSumSq = new Float64Array(newCap);
		const newPeak = new Float64Array(newCap);
		const newSampleCount = new Uint32Array(newCap);
		const newFrameCount = new Uint32Array(newCap);

		for (let i = 0; i < this.ringCount; i++) {
			const idx = (this.ringHead + i) % oldCap;
			newSumSq[i] = this.ringSumSq[idx];
			newPeak[i] = this.ringPeak[idx];
			newSampleCount[i] = this.ringSampleCount[idx];
			newFrameCount[i] = this.ringFrameCount[idx];
		}

		this.ringCapacity = newCap;
		this.ringSumSq = newSumSq;
		this.ringPeak = newPeak;
		this.ringSampleCount = newSampleCount;
		this.ringFrameCount = newFrameCount;
		this.ringHead = 0;
	}

	push(channels) {
		if (!Array.isArray(channels) && !ArrayBuffer.isView(channels)) {
			throw new TypeError('channels must be an array or typed-array view');
		}

		const channelArrays = Array.isArray(channels) ? channels : [channels];
		const frameLength = channelArrays.length > 0 ? channelArrays[0]?.length ?? 0 : 0;
		if (frameLength === 0) return;

		let sumSq = 0;
		let absSum = 0;
		let peak = 0;
		let clippedCount = 0;
		let sampleCount = 0;

		for (let c = 0; c < channelArrays.length; c++) {
			const channel = channelArrays[c];
			if (!channel || channel.length !== frameLength) continue;
			for (let i = 0; i < frameLength; i++) {
				const sample = channel[i];
				if (!Number.isFinite(sample)) continue;
				const abs = sample < 0 ? -sample : sample;
				sumSq += sample * sample;
				absSum += abs;
				sampleCount++;
				if (abs > peak) peak = abs;
				if (abs >= 1) clippedCount++;
			}
		}

		if (peak > this.cumulativePeak) this.cumulativePeak = peak;
		this.cumulativeClippedCount += clippedCount;

		this.publishSumSq += sumSq;
		this.publishAbsSum += absSum;
		this.publishSampleCount += sampleCount;
		if (peak > this.publishPeak) this.publishPeak = peak;
		this.publishClippedCount += clippedCount;

		if (this.ringCount === this.ringCapacity) {
			this._growRing();
		}

		const tail = (this.ringHead + this.ringCount) % this.ringCapacity;
		this.ringSumSq[tail] = sumSq;
		this.ringPeak[tail] = peak;
		this.ringSampleCount[tail] = sampleCount;
		this.ringFrameCount[tail] = frameLength;
		this.ringCount++;
		this.windowFrameCount += frameLength;
		this.windowSampleCount += sampleCount;

		// 単一ブロックがウィンドウ長を超える場合でも最低 1 ブロックは残す
		while (this.ringCount > 1 && this.windowFrameCount > this.windowFrames) {
			const head = this.ringHead;
			this.windowFrameCount -= this.ringFrameCount[head];
			this.windowSampleCount -= this.ringSampleCount[head];
			this.ringHead = (head + 1) % this.ringCapacity;
			this.ringCount--;
		}
	}

	snapshot() {
		// 加減算ドリフトによる負値（Math.sqrt の NaN）を防ぐため、
		// 送信時のみ有効スロットを 1 パス走査して windowSumSq と windowPeak を算出する。
		let windowSumSq = 0;
		let windowPeak = 0;
		const cap = this.ringCapacity;
		let idx = this.ringHead;
		for (let i = 0; i < this.ringCount; i++) {
			windowSumSq += this.ringSumSq[idx];
			const p = this.ringPeak[idx];
			if (p > windowPeak) windowPeak = p;
			idx = idx + 1 === cap ? 0 : idx + 1;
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
				? Math.sqrt(windowSumSq / this.windowSampleCount)
				: 0,
			windowPeak,
			blockPeak: this.publishPeak,
			clippedCount: this.cumulativeClippedCount,
			blockClippedCount: this.publishClippedCount,
		};
	}
}
