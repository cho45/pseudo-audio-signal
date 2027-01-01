import { createApp } from 'https://cdn.jsdelivr.net/npm/vue@3.5.17/dist/vue.esm-browser.js';
import { NoiseNode } from "./noise-node.js";

const TEXT_INPUT_TYPES = new Set(['number', 'text', 'search', 'email', 'url', 'tel', 'password']);

function parseFiniteNumber(value) {
	if (value === '' || value === null || value === undefined) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

function setParamSmooth(param, value, now, tau = 0.005) {
	if (typeof param.cancelAndHoldAtTime === 'function') {
		param.cancelAndHoldAtTime(now);
	} else {
		param.cancelScheduledValues(now);
		param.setValueAtTime(param.value, now);
	}
	param.setTargetAtTime(value, now, tau);
}

const appOptions = {
	data() {
		return {
			gainValue: -20,
			avg: 0.0,
			rms: 0.0,
			rmsMovingAvg: 0.0,
			peak: 0.0,
			waveType: "pseudoAudio",
			offset10dB: false, // F3E, F1E, G1E のときは 正弦波に対して +10dB の音声入力が必要
			isStarted: false,
			customFreq: 1000, // カスタム正弦波の周波数
			isClipping: false,
			sampleRate: null,
			coeffSampleRate: null,
			sampleRateMismatch: false,
		};
	},

	methods: {
		ensureAudioInitialized: function () {
			if (!this._initPromise) {
				this._initPromise = this._initAudioGraph().catch((err) => {
					this._initPromise = null;
					throw err;
				});
			}
			return this._initPromise;
		},

		_initAudioGraph: async function () {
			const ctx = new AudioContext();
			this.audioContext = ctx;
			try {
				const [, allCoeffs] = await Promise.all([
					NoiseNode.addModule(ctx),
					this.coeffsPromise,
				]);

				this.oscillatorNode = this.audioContext.createOscillator();
				this.oscillatorNode.type = "sine";
				this.oscillatorNode.frequency.value = 1000;
				this.oscillatorNode.start();
				this.oscillatorGain = this.audioContext.createGain();
				this.oscillatorGain.gain.value = 0;

				this.noiseNode = new NoiseNode(this.audioContext, {});
				this.pseudoAudioGain = this.audioContext.createGain();
				this.pseudoAudioGain.gain.value = 0;

				this.whitenoiseGain = this.audioContext.createGain();
				this.whitenoiseGain.gain.value = 0;

				const sr = this.audioContext.sampleRate;
				// 最も近いサンプリングレートの係数を選択
				const availableSrs = Object.keys(allCoeffs).map(Number);
				const targetSr = availableSrs.reduce((prev, curr) =>
					Math.abs(curr - sr) < Math.abs(prev - sr) ? curr : prev
				);
				const { iir: iir1, fir: firCoeffs, normalization_factor } = allCoeffs[targetSr];
				this.normalizationFactor = normalization_factor;
				this.sampleRate = sr;
				this.coeffSampleRate = targetSr;
				this.sampleRateMismatch = (targetSr !== sr);

				if (this.sampleRateMismatch) {
					console.warn(`Sample rate mismatch: actual ${sr}Hz, using coefficients for ${targetSr}Hz`);
				} else {
					console.log(`Using coefficients for ${targetSr}Hz (Actual SR: ${sr}Hz)`);
				}

				this.iirFilterNode1 = this.audioContext.createIIRFilter(iir1.num, iir1.den);

				const firBuffer = this.audioContext.createBuffer(1, firCoeffs.length, sr);
				const firData = firBuffer.getChannelData(0);
				for (let i = 0, len = firCoeffs.length; i < len; i++) {
					firData[i] = firCoeffs[i];
				}

				this.firFilterNode = this.audioContext.createConvolver();
				this.firFilterNode.normalize = false;
				this.firFilterNode.buffer = firBuffer;

				this.offset10dBGain = this.audioContext.createGain();
				this.offset10dBGain.gain.value = 1;

				this.outGain = this.audioContext.createGain();
				this.outGain.gain.value = 0;

				[
					this.noiseNode,
					this.iirFilterNode1,
					this.firFilterNode,
					this.pseudoAudioGain,
					this.outGain
				].reduce((r, i) => (r.connect(i), i));

				[
					this.noiseNode,
					this.whitenoiseGain,
					this.outGain
				].reduce((r, i) => (r.connect(i), i));

				[
					this.oscillatorNode,
					this.oscillatorGain,
					this.outGain
				].reduce((r, i) => (r.connect(i), i));

				[
					this.outGain,
					this.offset10dBGain,
					this.audioContext.destination
				].reduce((r, i) => (r.connect(i), i));

				this.analyser = this.audioContext.createAnalyser();
				this.analyser.maxDecibels = -20;
				this.analyser.minDecibels = -120;
				this.analyser.fftSize = 2 ** 13;
				this.offset10dBGain.connect(this.analyser);

				const binCount = this.analyser.frequencyBinCount;
				this._freqData = new Float32Array(binCount);
				this._timeData = new Float32Array(this.analyser.fftSize);
				const range = this.analyser.minDecibels - this.analyser.maxDecibels; // -100
				this._freqMax = Math.log(sr / 2);
				this._freqLog = new Float32Array(binCount);
				for (let i = 0; i < binCount; i++) {
					this._freqLog[i] = i === 0 ? -Infinity : Math.log(sr / this.analyser.fftSize * i);
				}

				const gridCanvas = this.$refs.spectrumGrid;
				const gridCtx = gridCanvas.getContext('2d');
				gridCtx.clearRect(0, 0, gridCanvas.width, gridCanvas.height);
				gridCtx.strokeStyle = "#cccccc";
				gridCtx.fillStyle = "#cccccc";
				gridCtx.font = "20px sans-serif";
				gridCtx.textBaseline = "top";
				gridCtx.beginPath();
				for (const f of [33, 50, 100, 500, 1000, 5000, 10000]) {
					const freq = Math.log(f);
					const x = freq / this._freqMax * gridCanvas.width;
					gridCtx.moveTo(x, 0);
					gridCtx.lineTo(x, gridCanvas.height);
					gridCtx.fillText(`${f}`, x + 2, 0);
				}
				gridCtx.stroke();

				gridCtx.beginPath();
				for (const dB of [-10, -20, -30, -40, -50, -60, -70, -80, -90, -100]) {
					const y = (dB - this.analyser.maxDecibels) / range;
					gridCtx.moveTo(0, gridCanvas.height * y);
					gridCtx.lineTo(gridCanvas.width, gridCanvas.height * y);
					gridCtx.fillText(`${dB} dB`, 0, gridCanvas.height * y);
				}
				gridCtx.stroke();
			} catch (err) {
				if (this.audioContext === ctx) {
					this.audioContext = null;
				}
				ctx.close().catch(() => {});
				throw err;
			}
		},

		start: async function () {
			this.isStarted = true;
			if (this._stopTimerId !== null) {
				clearTimeout(this._stopTimerId);
				this._stopTimerId = null;
			}
			try {
				await this.ensureAudioInitialized();
				if (!this.isStarted) {
					if (this.audioContext && this.audioContext.state === 'running') {
						this.audioContext.suspend();
					}
					return;
				}
				if (this.audioContext.state === 'suspended') {
					await this.audioContext.resume();
				}
				if (!this.isStarted) {
					if (this.audioContext && this.audioContext.state === 'running') {
						this.audioContext.suspend();
					}
					return;
				}
				this.resetMeasurements();
				this.applySetting();
				this.startDrawing();
			} catch (err) {
				this.isStarted = false;
				throw err;
			}
		},

		stop: function () {
			this.isStarted = false;
			this.stopDrawing();
			if (this._stopTimerId !== null) {
				clearTimeout(this._stopTimerId);
				this._stopTimerId = null;
			}
			if (this.audioContext && this.outGain) {
				const now = this.audioContext.currentTime;
				setParamSmooth(this.outGain.gain, 0, now, 0.005);
				this._stopTimerId = setTimeout(() => {
					this._stopTimerId = null;
					if (!this.isStarted && this.audioContext && this.audioContext.state === 'running') {
						this.audioContext.suspend();
					}
				}, 40);
			}
			this.rms = 0;
			this.avg = 0;
			this.peak = 0;
			this.rmsMovingAvg = 0;
			this.isClipping = false;
			this._msHistory = [];
			this._clipHoldUntil = 0;
		},

		resetMeasurements: function () {
			this._msHistory = [];
			this._peakHoldData = null;
			this._clipHoldUntil = 0;
			this.isClipping = false;
		},

		startDrawing: function () {
			if (this._rafId !== null) return;
			const canvas = this.$refs.spectrum;
			const ctx = canvas.getContext('2d');
			const binCount = this.analyser.frequencyBinCount;
			const range = this.analyser.minDecibels - this.analyser.maxDecibels;
			const freqMax = this._freqMax;
			const freqLog = this._freqLog;
			const freqData = this._freqData;
			const timeData = this._timeData;

			const draw = () => {
				if (!this.isStarted) {
					this._rafId = null;
					return;
				}

				this.analyser.getFloatFrequencyData(freqData);

				// ピークホールドの更新
				if (!this._peakHoldData || this._peakHoldData.length !== binCount) {
					this._peakHoldData = new Float32Array(freqData);
				} else {
					for (let i = 0; i < binCount; i++) {
						if (freqData[i] > this._peakHoldData[i]) {
							this._peakHoldData[i] = freqData[i];
						}
					}
				}

				ctx.clearRect(0, 0, canvas.width, canvas.height);

				// ピークホールドの描画 (i=0のDCビンはMath.log(0)=-Infinityのためスキップ)
				ctx.beginPath();
				ctx.strokeStyle = "rgba(255, 0, 0, 0.3)";
				for (let i = 1; i < binCount; i++) {
					const x = freqLog[i] / freqMax * canvas.width;
					const y = (this._peakHoldData[i] - this.analyser.maxDecibels) / range;
					if (i === 1) {
						ctx.moveTo(x, canvas.height * y);
					} else {
						ctx.lineTo(x, canvas.height * y);
					}
				}
				ctx.stroke();

				// 現在のスペクトラムの描画
				ctx.beginPath();
				ctx.strokeStyle = "#000000";
				for (let i = 1; i < binCount; i++) {
					const x = freqLog[i] / freqMax * canvas.width;
					const y = (freqData[i] - this.analyser.maxDecibels) / range;
					if (i === 1) {
						ctx.moveTo(x, canvas.height * y);
					} else {
						ctx.lineTo(x, canvas.height * y);
					}
				}
				ctx.stroke();

				// 時間領域データによる計測
				this.analyser.getFloatTimeDomainData(timeData);
				let sumAbs = 0;
				let sumSq = 0;
				let maxAbs = 0;
				const timeLen = timeData.length;
				for (let i = 0; i < timeLen; i++) {
					const sample = timeData[i];
					const abs = Math.abs(sample);
					sumAbs += abs;
					sumSq += sample * sample;
					if (abs > maxAbs) maxAbs = abs;
				}
				const ms = sumSq / timeLen;
				this.avg = sumAbs / timeLen;
				this.rms = Math.sqrt(ms);
				this.peak = maxAbs;

				// 移動平均の計算（時間ベース2秒間、二乗平均から平方根を算出）
				const nowMs = performance.now();
				this._msHistory.push({ t: nowMs, ms });
				const cutoff = nowMs - 2000;
				while (this._msHistory.length > 1 && this._msHistory[0].t < cutoff) {
					this._msHistory.shift();
				}
				let msSum = 0;
				for (let i = 0; i < this._msHistory.length; i++) {
					msSum += this._msHistory[i].ms;
				}
				this.rmsMovingAvg = Math.sqrt(msSum / this._msHistory.length);

				// クリッピング検出（2秒間ラッチ）
				if (maxAbs >= 1.0) {
					this._clipHoldUntil = nowMs + 2000;
				}
				this.isClipping = nowMs < this._clipHoldUntil;

				this._rafId = requestAnimationFrame(draw);
			};

			this._rafId = requestAnimationFrame(draw);
		},

		stopDrawing: function () {
			if (this._rafId !== null) {
				cancelAnimationFrame(this._rafId);
				this._rafId = null;
			}
		},

		applySetting: function () {
			if (!this.audioContext || !this.outGain || !this.isStarted) return;
			const now = this.audioContext.currentTime;
			const tau = 0.005;

			let oscGain = 0;
			let pseudoGain = 0;
			let whiteGain = 0;

			switch (this.waveType) {
				case "sine1000Hz":
					setParamSmooth(this.oscillatorNode.frequency, 1000, now, tau);
					oscGain = Math.sqrt(2);
					break;
				case "sine1500Hz":
					setParamSmooth(this.oscillatorNode.frequency, 1500, now, tau);
					oscGain = Math.sqrt(2);
					break;
				case "sineCustom": {
					const freq = parseFiniteNumber(this.customFreq);
					const clampedFreq = freq !== null ? Math.max(20, Math.min(20000, freq)) : 1000;
					setParamSmooth(this.oscillatorNode.frequency, clampedFreq, now, tau);
					oscGain = Math.sqrt(2);
					break;
				}
				case "pseudoAudio":
					pseudoGain = this.normalizationFactor;
					console.log(`pseudoAudio gain: ${this.normalizationFactor.toFixed(3)}`);
					break;
				case "whitenoise":
					whiteGain = 1;
					break;
			}

			setParamSmooth(this.oscillatorGain.gain, oscGain, now, tau);
			setParamSmooth(this.pseudoAudioGain.gain, pseudoGain, now, tau);
			setParamSmooth(this.whitenoiseGain.gain, whiteGain, now, tau);
			setParamSmooth(this.outGain.gain, this.gainValueRate, now, tau);
			setParamSmooth(this.offset10dBGain.gain, this.offset10dB ? Math.pow(10, 10 / 20) : 1, now, tau);
		},

		toggleStartStop: function () {
			if (this.isStarted) {
				this.stop();
			} else {
				this.start();
			}
		},

		handleKeyDown: function (event) {
			if (event.ctrlKey || event.metaKey || event.altKey) {
				return;
			}

			const target = event.target;
			const tagName = target && target.tagName;

			// テキスト入力系フィールドにフォーカスがある場合はスキップ
			if (
				target?.isContentEditable ||
				tagName === 'TEXTAREA' ||
				tagName === 'SELECT' ||
				(tagName === 'INPUT' && TEXT_INPUT_TYPES.has(target.type))
			) {
				return;
			}

			// ボタン・リンク・ラジオ/チェックボックス等では Space のネイティブ操作を優先
			if (
				event.code === 'Space' &&
				(tagName === 'BUTTON' || tagName === 'SUMMARY' || tagName === 'A' || tagName === 'INPUT')
			) {
				return;
			}

			// ラジオボタンでは ArrowUp/ArrowDown のネイティブ操作を優先
			if (
				tagName === 'INPUT' &&
				target.type === 'radio' &&
				(event.code === 'ArrowUp' || event.code === 'ArrowDown')
			) {
				return;
			}

			const keyActions = {
				'Space': () => this.toggleStartStop(),
				'ArrowUp': () => {
					const parsed = parseFiniteNumber(this.gainValue);
					const base = parsed !== null ? parsed : -20;
					this.gainValue = Math.min(0, Math.round((base + 1) * 10) / 10);
				},
				'ArrowDown': () => {
					const parsed = parseFiniteNumber(this.gainValue);
					const base = parsed !== null ? parsed : -20;
					this.gainValue = Math.max(-100, Math.round((base - 1) * 10) / 10);
				},
				'Digit1': () => this.waveType = 'pseudoAudio',
				'Digit2': () => this.waveType = 'whitenoise',
				'Digit3': () => this.waveType = 'sine1000Hz',
				'Digit4': () => this.waveType = 'sine1500Hz',
				'Digit5': () => this.waveType = 'sineCustom',
				'KeyO': () => this.offset10dB = !this.offset10dB,
				'Equal': () => this.offset10dB = !this.offset10dB, // + key (without shift)
				'KeyF': () => {
					if (this.waveType === 'sineCustom') {
						const freqInput = document.getElementById('customFreq');
						if (freqInput) freqInput.focus();
					}
				}
			};

			const action = keyActions[event.code];
			if (action) {
				event.preventDefault();
				action();
			}
		},
	},

	computed: {
		gainValueRate: function () {
			const v = parseFiniteNumber(this.gainValue);
			if (v === null) return 0;
			const clamped = Math.max(-100, Math.min(0, v));
			return Math.pow(10, clamped / 20);
		},
		rmsDbfs: function () {
			return this.rmsMovingAvg > 0 ? (20 * Math.log10(this.rmsMovingAvg)).toFixed(2) : '-∞';
		}
	},

	mounted() {
		// 非リアクティブな内部状態・バッファ
		this._initPromise = null;
		this._rafId = null;
		this._stopTimerId = null;
		this._msHistory = [];
		this._peakHoldData = null;
		this._freqData = null;
		this._timeData = null;
		this._freqLog = null;
		this._freqMax = 0;
		this._clipHoldUntil = 0;

		this.coeffsPromise = fetch('./coeffs.json').then((res) => {
			if (!res.ok) throw new Error(`Failed to load coeffs.json: ${res.status}`);
			return res.json();
		});

		// キーボードイベントリスナーの追加
		document.addEventListener('keydown', this.handleKeyDown);

		this.$watch('gainValue', () => {
			this.resetMeasurements();
			this.applySetting();
		});

		this.$watch('waveType', () => {
			this.resetMeasurements();
			this.applySetting();
		});

		this.$watch('offset10dB', () => {
			this.resetMeasurements();
			this.applySetting();
		});

		this.$watch('customFreq', () => {
			if (this.waveType === 'sineCustom') {
				this.resetMeasurements();
				this.applySetting();
			}
		});
	},

	unmounted() {
		document.removeEventListener('keydown', this.handleKeyDown);
		this.stopDrawing();
		if (this._stopTimerId !== null) {
			clearTimeout(this._stopTimerId);
			this._stopTimerId = null;
		}
		if (this.audioContext) {
			this.audioContext.close();
			this.audioContext = null;
		}
	}
};

createApp(appOptions).mount('#app');
