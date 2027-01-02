import { createApp } from 'vue';
import { NoiseNode } from "./noise-node.js";
import { MeterNode } from "./meter-node.js";
import {
	SPECTRUM_F_MIN,
	SPECTRUM_F_MAX,
	designG227Filter,
	freqToX,
	calcAnalyserG227ExpectedDb,
} from "./g227-filter.js";
import {
	parseFiniteNumber,
	formatDbfs,
	calcCrestFactorDb,
	calcCalibratedVoltageMv,
	normalizeOutputDevices,
} from "./measurement-utils.js";
import {
	dbToLinearPower,
	buildSpectrumBuckets,
	aggregateBucketPower,
	WelchPowerAverager,
} from "./spectrum-utils.js";

const TEXT_INPUT_TYPES = new Set(['number', 'text', 'search', 'email', 'url', 'tel', 'password']);
const STORAGE_KEY_CAL = 'pseudo-audio-signal:calibration';
const STORAGE_KEY_SINK = 'pseudo-audio-signal:sink';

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
			startError: '',
			customFreq: 1000, // カスタム正弦波の周波数
			isClipping: false,
			clippedCount: 0,
			sampleRate: null,
			filterInfo: '',
			lowSampleRateWarning: false,
			supportsSinkId: false,
			outputDevices: [],
			selectedSinkId: '',
			hasUnnamedOutputDevices: false,
			isSwitchingSink: false,
			sinkStatus: '',
			calRefGainDb: -20,
			calRefVoltageMv: '',
			wavSampleRate: 48000,
			wavDurationSec: 10,
			wavBitDepth: 24,
			isExportingWav: false,
			wavExportStatus: '',
			spectrumAggregation: 'oct24',
			showSpectrumAvg: true,
			spectrumAvgFrames: 0,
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

		setSelectedSinkSilent: function (sinkId) {
			if (this.selectedSinkId === sinkId) return;
			this._skipNextSinkWatch = true;
			this.selectedSinkId = sinkId;
		},

		closeAudioGraph: async function () {
			this.stopDrawing();
			if (this._stopTimerId !== null) {
				clearTimeout(this._stopTimerId);
				this._stopTimerId = null;
			}
			if (this.meterNode) {
				this.meterNode.onmeter = null;
				this.meterNode.onmeterreset = null;
				this.meterNode = null;
			}
			this.meterSinkGain = null;
			this.analyser = null;
			this.outGain = null;
			this.offset10dBGain = null;
			this.oscillatorNode = null;
			this.oscillatorGain = null;
			this.noiseNode = null;
			this.pseudoAudioGain = null;
			this.whitenoiseGain = null;
			this.iirFilterNode1 = null;
			this.iirFilterNode2 = null;
			this.firFilterNode = null;
			this._initPromise = null;
			const ctx = this.audioContext;
			this.audioContext = null;
			this.sampleRate = null;
			this.filterInfo = '';
			this.lowSampleRateWarning = false;
			if (ctx) {
				await ctx.close().catch(() => {});
			}
		},

		_initAudioGraph: async function () {
			const sinkId = this.supportsSinkId && this.selectedSinkId ? this.selectedSinkId : '';
			let ctx;
			if (sinkId) {
				try {
					ctx = new AudioContext({ sinkId });
				} catch {
					ctx = new AudioContext();
				}
			} else {
				ctx = new AudioContext();
			}
			this.audioContext = ctx;
			try {
				if (sinkId && typeof ctx.setSinkId === 'function' && ctx.sinkId !== sinkId) {
					try {
						await ctx.setSinkId(sinkId);
					} catch {
						this.setSelectedSinkSilent('');
						this.saveSinkSelection('');
						this.sinkStatus = '選択されていた出力デバイスが利用できないため、システム既定に切り替えました';
					}
				}
				if (!ctx.audioWorklet) {
					throw new Error('AudioWorklet が利用できません（HTTPS または localhost 環境で開いてください）');
				}
				await NoiseNode.addModule(ctx);
				await MeterNode.addModule(ctx);

				const sr = ctx.sampleRate;
				const filter = designG227Filter(sr);
				this.normalizationFactor = filter.normalizationFactor;
				this.sampleRate = sr;
				this.filterInfo = `2次IIR×2(SOS) + ${filter.firLength}tap FIR (動的生成)`;
				this.lowSampleRateWarning = sr < 20000;

				console.log(`Designed G.227 filter for ${sr}Hz (norm: ${filter.normalizationFactor.toFixed(5)})`);

				this.oscillatorNode = ctx.createOscillator();
				this.oscillatorNode.type = "sine";
				this.oscillatorNode.frequency.value = 1000;
				this.oscillatorNode.start();
				this.oscillatorGain = ctx.createGain();
				this.oscillatorGain.gain.value = 0;

				this.noiseNode = new NoiseNode(ctx, {});
				this.pseudoAudioGain = ctx.createGain();
				this.pseudoAudioGain.gain.value = 0;

				this.whitenoiseGain = ctx.createGain();
				this.whitenoiseGain.gain.value = 0;

				// 高サンプルレート時の係数感度・float32量子化誤差を抑えるため、
				// 4次直接形ではなく 2次セクション(SOS)×2段を直列接続する
				// （BiquadFilterNode は任意係数を渡せないため IIRFilterNode を使用）
				this.iirFilterNode1 = ctx.createIIRFilter(filter.sos[0].num, filter.sos[0].den);
				this.iirFilterNode2 = ctx.createIIRFilter(filter.sos[1].num, filter.sos[1].den);

				const firBuffer = ctx.createBuffer(1, filter.fir.length, sr);
				const firData = firBuffer.getChannelData(0);
				for (let i = 0, len = filter.fir.length; i < len; i++) {
					firData[i] = filter.fir[i];
				}

				this.firFilterNode = ctx.createConvolver();
				this.firFilterNode.normalize = false;
				this.firFilterNode.buffer = firBuffer;

				this.offset10dBGain = ctx.createGain();
				this.offset10dBGain.gain.value = 1;
				this.meterNode = new MeterNode(ctx, {
					windowSeconds: 2,
					publishIntervalMs: 100,
					channelCount: 1,
				});
				this.meterNode.onmeter = (stats) => {
					// stop() 後の 40ms フェードアウト中や遅延配送メッセージで停止時表示が上書きされないようガード
					if (!this.isStarted) return;
					this.rms = stats.rms;
					this.avg = stats.averageAbsolute;
					this.rmsMovingAvg = stats.windowRms;
					this.peak = stats.windowPeak;
					this.clippedCount = stats.clippedCount;
					if (stats.blockClippedCount > 0) {
						this._clipHoldUntil = performance.now() + 2000;
					}
					this.isClipping = performance.now() < this._clipHoldUntil;
				};
				// stop() / resetMeasurements() 側で同期リセット済みのため onmeterreset は使わない
				// （遅延配送された meter-reset で再開直後の表示が一瞬 0 に戻るのを防ぐ）

				// 将来の 2ch 出力構成切替（L/R のみ・擬似バランス）と干渉しないよう、
				// メータは本線と並列に分岐接続し、無音 GainNode(0) 経由で destination に終端して稼働を維持する
				this.meterSinkGain = ctx.createGain();
				this.meterSinkGain.gain.value = 0;

				this.outGain = ctx.createGain();
				this.outGain.gain.value = 0;

				[
					this.noiseNode,
					this.iirFilterNode1,
					this.iirFilterNode2,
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
					ctx.destination
				].reduce((r, i) => (r.connect(i), i));

				[
					this.offset10dBGain,
					this.meterNode,
					this.meterSinkGain,
					ctx.destination
				].reduce((r, i) => (r.connect(i), i));

				this.analyser = ctx.createAnalyser();
				this.analyser.maxDecibels = 0;
				this.analyser.minDecibels = -120;
				this.analyser.fftSize = 2 ** 13;
				this.analyser.smoothingTimeConstant = 0;
				this.offset10dBGain.connect(this.analyser);

				const binCount = this.analyser.frequencyBinCount;
				this._freqData = new Float32Array(binCount);
				this._rawPower = new Float64Array(binCount);
				this._livePower = new Float64Array(binCount);
				this._hasLivePower = false;
				this._peakHoldPower = null;
				this._welchAverager = new WelchPowerAverager(binCount);

				this._spectrumFMin = SPECTRUM_F_MIN;
				this._spectrumFMax = Math.min(SPECTRUM_F_MAX, sr / 2);
				this._binFreqs = new Float32Array(binCount);
				for (let i = 0; i < binCount; i++) {
					this._binFreqs[i] = (sr / this.analyser.fftSize) * i;
				}

				this.syncCanvasSize();
				this.drawGrid();
			} catch (err) {
				if (this.audioContext === ctx) {
					this.audioContext = null;
				}
				ctx.close().catch(() => {});
				throw err;
			}
		},

		syncCanvasSize: function () {
			const gridCanvas = this.$refs.spectrumGrid;
			const specCanvas = this.$refs.spectrum;
			if (!gridCanvas || !specCanvas) return;

			const rect = gridCanvas.getBoundingClientRect();
			const cssWidth = rect.width > 0 ? rect.width : 600;
			const cssHeight = rect.height > 0 ? rect.height : 320;
			const dpr = Math.min(window.devicePixelRatio || 1, 3);
			const targetW = Math.max(1, Math.round(cssWidth * dpr));
			const targetH = Math.max(1, Math.round(cssHeight * dpr));

			if (gridCanvas.width !== targetW || gridCanvas.height !== targetH) {
				gridCanvas.width = targetW;
				gridCanvas.height = targetH;
			}
			if (specCanvas.width !== targetW || specCanvas.height !== targetH) {
				specCanvas.width = targetW;
				specCanvas.height = targetH;
			}

			this._canvasCssWidth = cssWidth;
			this._canvasCssHeight = cssHeight;
			this._canvasDpr = dpr;

			if (this.analyser && this.audioContext && this._binFreqs) {
				this.rebuildSpectrumBuckets();
			}
		},

		rebuildSpectrumBuckets: function () {
			if (!this._binFreqs) return;
			this._spectrumBuckets = buildSpectrumBuckets(
				this._binFreqs,
				this._canvasCssWidth,
				this._spectrumFMin,
				this._spectrumFMax,
				this.spectrumAggregation
			);
			this._bucketDb = new Float32Array(this._spectrumBuckets.count);
		},

		drawGrid: function () {
			if (!this.audioContext || !this.analyser || !this.$refs.spectrumGrid) return;
			const gridCanvas = this.$refs.spectrumGrid;
			const ctx = gridCanvas.getContext('2d');
			const width = this._canvasCssWidth;
			const height = this._canvasCssHeight;
			const dpr = this._canvasDpr;
			const fMin = this._spectrumFMin;
			const fMax = this._spectrumFMax;
			const maxDb = this.analyser.maxDecibels;
			const minDb = this.analyser.minDecibels;
			const range = minDb - maxDb; // -120

			const dbToY = (db) => ((db - maxDb) / range) * height;

			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, height);

			// 電話音声帯域 (300Hz - 3.4kHz) の薄い網掛け
			const telLow = Math.max(300, fMin);
			const telHigh = Math.min(3400, fMax);
			if (telHigh > telLow) {
				const x1 = freqToX(telLow, width, fMin, fMax);
				const x2 = freqToX(telHigh, width, fMin, fMax);
				ctx.fillStyle = "rgba(25, 118, 210, 0.05)";
				ctx.fillRect(x1, 0, x2 - x1, height);
			}

			// 縦グリッド線（対数周波数 20Hz - 20kHz）
			ctx.strokeStyle = "#cccccc";
			ctx.fillStyle = "#666666";
			ctx.lineWidth = 1;
			ctx.font = "11px sans-serif";
			ctx.textBaseline = "top";
			ctx.textAlign = "left";
			ctx.beginPath();
			for (const f of [33, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
				if (f < fMin || f > fMax) continue;
				const x = freqToX(f, width, fMin, fMax);
				ctx.moveTo(x, 0);
				ctx.lineTo(x, height);
				const label = f >= 1000 ? `${f / 1000}k` : `${f}`;
				if (f === fMax) {
					ctx.textAlign = "right";
					ctx.fillText(label, x - 4, 3);
					ctx.textAlign = "left";
				} else {
					ctx.fillText(label, x + 3, 3);
				}
			}
			ctx.stroke();

			// 横グリッド線（dBFS）
			ctx.beginPath();
			for (const dB of [-10, -20, -30, -40, -50, -60, -70, -80, -90, -100, -110]) {
				if (dB > maxDb || dB < minDb) continue;
				const y = dbToY(dB);
				ctx.moveTo(0, y);
				ctx.lineTo(width, y);
				ctx.fillText(`${dB} dB`, 4, y + 2);
			}
			ctx.stroke();

			// ITU-T G.227 理論曲線と ±2dB 許容帯オーバーレイ
			const showTheory = this.waveType === 'pseudoAudio' && this.effectiveGainRate > 0;
			if (showTheory) {
				const bandMin = Math.max(50, fMin);
				const bandMax = Math.min(10000, fMax);
				const bandSteps = 200;

				if (bandMax > bandMin) {
					ctx.fillStyle = "rgba(25, 118, 210, 0.14)";
					ctx.beginPath();
					for (let s = 0; s <= bandSteps; s++) {
						const f = bandMin * Math.pow(bandMax / bandMin, s / bandSteps);
						const x = freqToX(f, width, fMin, fMax);
						const db = calcAnalyserG227ExpectedDb(
							f,
							this.normalizationFactor,
							this.effectiveGainRate,
							this.analyser.fftSize
						);
						const y = dbToY(db + 2);
						if (s === 0) ctx.moveTo(x, y);
						else ctx.lineTo(x, y);
					}
					for (let s = bandSteps; s >= 0; s--) {
						const f = bandMin * Math.pow(bandMax / bandMin, s / bandSteps);
						const x = freqToX(f, width, fMin, fMax);
						const db = calcAnalyserG227ExpectedDb(
							f,
							this.normalizationFactor,
							this.effectiveGainRate,
							this.analyser.fftSize
						);
						const y = dbToY(db - 2);
						ctx.lineTo(x, y);
					}
					ctx.closePath();
					ctx.fill();
				}

				const curveSteps = 240;
				ctx.save();
				ctx.strokeStyle = "#1976d2";
				ctx.lineWidth = 1.8;
				ctx.setLineDash([5, 4]);
				ctx.beginPath();
				for (let s = 0; s <= curveSteps; s++) {
					const f = fMin * Math.pow(fMax / fMin, s / curveSteps);
					const x = freqToX(f, width, fMin, fMax);
					const db = calcAnalyserG227ExpectedDb(
						f,
						this.normalizationFactor,
						this.effectiveGainRate,
						this.analyser.fftSize
					);
					const y = dbToY(db);
					if (s === 0) ctx.moveTo(x, y);
					else ctx.lineTo(x, y);
				}
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.restore();
			}

			// 凡例（右上）
			const legendItems = [
				{ label: '実測', color: this.showSpectrumAvg ? 'rgba(0, 0, 0, 0.45)' : '#000000', dashed: false },
			];
			if (this.showSpectrumAvg) {
				legendItems.push({ label: '時間平均 (Welch)', color: '#e65100', dashed: false });
			}
			legendItems.push({ label: 'Peak Hold', color: 'rgba(255, 0, 0, 0.5)', dashed: false });
			if (showTheory) {
				legendItems.push({ label: 'G.227理論値 (±2dB)', color: '#1976d2', dashed: true });
			}
			const rowH = 18;
			const boxW = showTheory || this.showSpectrumAvg ? 160 : 104;
			const boxH = legendItems.length * rowH + 10;
			const boxX = width - boxW - 8;
			const boxY = 20;
			ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
			ctx.fillRect(boxX, boxY, boxW, boxH);
			ctx.strokeStyle = "rgba(0, 0, 0, 0.12)";
			ctx.lineWidth = 1;
			ctx.strokeRect(boxX, boxY, boxW, boxH);

			ctx.font = "11px sans-serif";
			ctx.textBaseline = "middle";
			ctx.textAlign = "left";
			legendItems.forEach((item, idx) => {
				const ly = boxY + 14 + idx * rowH;
				ctx.save();
				ctx.strokeStyle = item.color;
				ctx.lineWidth = 2;
				if (item.dashed) ctx.setLineDash([4, 3]);
				ctx.beginPath();
				ctx.moveTo(boxX + 8, ly);
				ctx.lineTo(boxX + 28, ly);
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.restore();
				ctx.fillStyle = "#333333";
				ctx.fillText(item.label, boxX + 34, ly);
			});
		},

		start: async function () {
			this.isStarted = true;
			this.startError = '';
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
				this.drawGrid();
				this.startDrawing();
			} catch (err) {
				this.isStarted = false;
				this.startError = err?.message || String(err);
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
			this.clippedCount = 0;
			if (this.meterNode) this.meterNode.reset();
			this._clipHoldUntil = 0;
			this._peakHoldPower = null;
			this._hasLivePower = false;
			if (this._welchAverager) this._welchAverager.reset();
			this.spectrumAvgFrames = 0;
			this._avgWarmupUntil = 0;
			this._lastAvgSampleTime = 0;
			this._lastDrawTime = 0;
		},

		resetMeasurements: function () {
			this._peakHoldPower = null;
			this._hasLivePower = false;
			this._clipHoldUntil = 0;
			this.isClipping = false;
			this.rms = 0;
			this.avg = 0;
			this.rmsMovingAvg = 0;
			this.peak = 0;
			this.clippedCount = 0;
			if (this.meterNode) this.meterNode.reset();
			this._lastDrawTime = 0;
			this._lastAvgSampleTime = 0;
			if (this._welchAverager) this._welchAverager.reset();
			this.spectrumAvgFrames = 0;
			if (this.analyser && this.audioContext) {
				this._avgWarmupUntil =
					performance.now() + Math.ceil((this.analyser.fftSize / this.audioContext.sampleRate) * 1000) + 30;
			} else {
				this._avgWarmupUntil = 0;
			}
		},

		resetPeakHold: function () {
			this._peakHoldPower = null;
			if (this._welchAverager) this._welchAverager.reset();
			this.spectrumAvgFrames = 0;
			this._avgWarmupUntil = 0;
			this._lastAvgSampleTime = 0;
		},

		clearCalibration: function () {
			this.calRefGainDb = -20;
			this.calRefVoltageMv = '';
			try {
				localStorage.removeItem(STORAGE_KEY_CAL);
			} catch {
				// Ignore storage errors (e.g. private browsing)
			}
		},

		saveSinkSelection: function (sinkId = this.selectedSinkId) {
			try {
				if (sinkId) {
					localStorage.setItem(STORAGE_KEY_SINK, sinkId);
				} else {
					localStorage.removeItem(STORAGE_KEY_SINK);
				}
			} catch {
				// Ignore storage errors
			}
		},

		refreshOutputDevices: async function ({ isDeviceChange = false, restoreSaved = false } = {}) {
			if (!this.supportsSinkId || !navigator.mediaDevices?.enumerateDevices) return;
			try {
				const raw = await navigator.mediaDevices.enumerateDevices();
				const { devices, hasUnnamed } = normalizeOutputDevices(raw);
				this.outputDevices = devices;
				this.hasUnnamedOutputDevices = hasUnnamed;

				if (restoreSaved) {
					let saved = '';
					try {
						saved = localStorage.getItem(STORAGE_KEY_SINK) || '';
					} catch {
						saved = '';
					}
					if (saved && devices.some((d) => d.deviceId === saved)) {
						this.setSelectedSinkSilent(saved);
					} else if (saved) {
						this.saveSinkSelection('');
					}
					return;
				}

				if (this.selectedSinkId && !devices.some((d) => d.deviceId === this.selectedSinkId)) {
					if (isDeviceChange) {
						if (this.isStarted) {
							this.stop();
						}
						await this.closeAudioGraph();
						this.setSelectedSinkSilent('');
						this.saveSinkSelection('');
						this.sinkStatus = '選択中の出力デバイスが切断されたため停止し、システム既定に戻しました';
					} else {
						this.setSelectedSinkSilent('');
						this.saveSinkSelection('');
					}
				}
			} catch (err) {
				this.sinkStatus = `出力デバイス一覧の取得に失敗しました: ${err?.message || err}`;
			}
		},

		requestDeviceLabels: async function () {
			if (!navigator.mediaDevices?.getUserMedia) {
				this.sinkStatus = 'この環境ではデバイス名取得が利用できません';
				return;
			}
			let stream = null;
			try {
				stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			} catch {
				this.sinkStatus = 'マイク権限が拒否されたためデバイス名を取得できませんでした';
				return;
			} finally {
				if (stream) {
					for (const track of stream.getTracks()) {
						track.stop();
					}
				}
			}
			this.sinkStatus = '';
			await this.refreshOutputDevices();
		},

		handleSinkChange: async function () {
			this.saveSinkSelection();
			this.sinkStatus = '';
			if (!this.audioContext && !this._initPromise) {
				return;
			}
			this.isSwitchingSink = true;
			const wasStarted = this.isStarted;
			try {
				if (wasStarted && this.audioContext && this.outGain) {
					setParamSmooth(this.outGain.gain, 0, this.audioContext.currentTime, 0.005);
					await new Promise((resolve) => setTimeout(resolve, 35));
				}
				const shouldRestart = wasStarted && this.isStarted;
				await this.closeAudioGraph();
				if (shouldRestart) {
					await this.start();
				}
			} catch (err) {
				this.isStarted = false;
				this.sinkStatus = `出力デバイスの切替に失敗しました: ${err?.message || err}`;
			} finally {
				this.isSwitchingSink = false;
			}
		},

		saveCalibration: function () {
			try {
				if (this.isCalibrated) {
					localStorage.setItem(
						STORAGE_KEY_CAL,
						JSON.stringify({
							refGainDb: this.calRefGainDb,
							refVoltageMv: this.calRefVoltageMv,
						})
					);
				} else {
					localStorage.removeItem(STORAGE_KEY_CAL);
				}
			} catch {
				// Ignore storage errors
			}
		},

		exportWav: function () {
			if (this.isExportingWav) return;
			const gainDb = parseFiniteNumber(this.gainValue);
			if (gainDb === null) {
				this.wavExportStatus = 'エラー: 有効なゲイン値 (dB) を入力してください';
				return;
			}
			const clampedGainDb = Math.max(-100, Math.min(0, gainDb));
			const rawDuration = parseFiniteNumber(this.wavDurationSec);
			const durationSec = Math.max(1, Math.min(300, rawDuration ?? 10));
			const sampleRate = this.wavSampleRate;
			const bitDepth = this.wavBitDepth;
			const customFreqRaw = parseFiniteNumber(this.customFreq);
			const maxFreq = Math.min(20000, sampleRate / 2);
			const customFreq = customFreqRaw !== null ? Math.max(20, Math.min(maxFreq, customFreqRaw)) : 1000;
			const bitLabel = bitDepth === 32 ? '32bit-float' : `${bitDepth}bit`;
			const filename = `${this.waveType}_${sampleRate}Hz_${durationSec}s_${bitLabel}.wav`;

			this.isExportingWav = true;
			this.wavExportStatus = 'WAVファイルを生成中... (0%)';

			const worker = new Worker(new URL('./wav-worker.js', import.meta.url), { type: 'module' });
			this._wavWorker = worker;
			const cleanup = () => {
				if (this._wavWorker === worker) {
					this._wavWorker = null;
				}
				worker.terminate();
				this.isExportingWav = false;
			};

			worker.addEventListener('message', (event) => {
				const msg = event.data;
				if (msg.type === 'progress') {
					this.wavExportStatus = `WAVファイルを生成中... (${Math.round(msg.progress * 100)}%)`;
				} else if (msg.type === 'done') {
					cleanup();
					const blob = new Blob([msg.buffer], { type: 'audio/wav' });
					const url = URL.createObjectURL(blob);
					const a = document.createElement('a');
					a.href = url;
					a.download = filename;
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
					setTimeout(() => URL.revokeObjectURL(url), 1000);

					const clipNote = msg.clippedSamples > 0
						? ` / 警告: ${msg.clippedSamples}サンプルがクリップ`
						: '';
					this.wavExportStatus = `${filename} を書き出しました (RMS: ${formatDbfs(msg.rms)} dBFS, Peak: ${formatDbfs(msg.peak)} dBFS${clipNote})`;
				} else if (msg.type === 'error') {
					cleanup();
					this.wavExportStatus = `エラー: ${msg.message}`;
				}
			});
			worker.addEventListener('error', (err) => {
				cleanup();
				this.wavExportStatus = `エラー: ${err.message || 'WAV生成Workerでエラーが発生しました'}`;
			});

			worker.postMessage({
				waveType: this.waveType,
				sampleRate,
				durationSec,
				gainDb: clampedGainDb,
				offset10dB: this.offset10dB,
				customFreq,
				bitDepth,
			});
		},

		cancelWavExport: function () {
			if (!this._wavWorker) return;
			this._wavWorker.terminate();
			this._wavWorker = null;
			this.isExportingWav = false;
			this.wavExportStatus = 'WAV生成をキャンセルしました';
		},

		startDrawing: function () {
			if (this._rafId !== null) return;
			const canvas = this.$refs.spectrum;
			const ctx = canvas.getContext('2d');
			const binCount = this.analyser.frequencyBinCount;
			const minDb = this.analyser.minDecibels;
			const maxDb = this.analyser.maxDecibels;
			const range = minDb - maxDb;
			const floorDb = minDb - 10;
			const freqData = this._freqData;
			const rawPower = this._rawPower;
			const livePower = this._livePower;
			const welch = this._welchAverager;
			const hopMs = Math.max(16, (this.analyser.fftSize / this.audioContext.sampleRate) * 250);
			const emaTauSec = 0.075;

			const drawBucketTrace = (buckets, bucketDb, strokeStyle, lineWidth, height) => {
				const count = buckets.count;
				if (count === 0) return;
				const xs = buckets.xs;
				ctx.beginPath();
				ctx.strokeStyle = strokeStyle;
				ctx.lineWidth = lineWidth;
				for (let b = 0; b < count; b++) {
					const db = bucketDb[b];
					const clampedDb = Number.isFinite(db) && db > floorDb ? db : floorDb;
					const y = ((clampedDb - maxDb) / range) * height;
					if (b === 0) {
						ctx.moveTo(xs[b], y);
					} else {
						ctx.lineTo(xs[b], y);
					}
				}
				ctx.stroke();
			};

			const draw = () => {
				if (!this.isStarted) {
					this._rafId = null;
					return;
				}

				const nowMs = performance.now();
				const width = this._canvasCssWidth;
				const height = this._canvasCssHeight;
				const dpr = this._canvasDpr;
				const buckets = this._spectrumBuckets;
				const bucketDb = this._bucketDb;

				this.analyser.getFloatFrequencyData(freqData);
				for (let i = 0; i < binCount; i++) {
					rawPower[i] = dbToLinearPower(freqData[i]);
				}

				// フレームレート非依存の線形パワーEMA（ライブ表示用）
				if (!this._hasLivePower || this._lastDrawTime === 0) {
					livePower.set(rawPower);
					this._hasLivePower = true;
				} else {
					const dtSec = Math.min(0.25, Math.max(0, (nowMs - this._lastDrawTime) / 1000));
					const alpha = Math.exp(-dtSec / emaTauSec);
					const oneMinusAlpha = 1 - alpha;
					for (let i = 0; i < binCount; i++) {
						livePower[i] = alpha * livePower[i] + oneMinusAlpha * rawPower[i];
					}
				}
				this._lastDrawTime = nowMs;

				// ピークホールドの更新（線形パワー）
				if (!this._peakHoldPower || this._peakHoldPower.length !== binCount) {
					this._peakHoldPower = new Float64Array(livePower);
				} else {
					const peak = this._peakHoldPower;
					for (let i = 0; i < binCount; i++) {
						if (livePower[i] > peak[i]) {
							peak[i] = livePower[i];
						}
					}
				}

				// Welch 線形パワー時間平均の更新（75%オーバーラップ相当）
				if (
					welch &&
					nowMs >= this._avgWarmupUntil &&
					(this._lastAvgSampleTime === 0 || nowMs - this._lastAvgSampleTime >= hopMs)
				) {
					welch.addPowerFrame(rawPower);
					this._lastAvgSampleTime = nowMs;
					this.spectrumAvgFrames = welch.frameCount;
				}

				ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
				ctx.clearRect(0, 0, width, height);

				if (buckets && bucketDb && buckets.count > 0) {
					aggregateBucketPower(this._peakHoldPower, buckets, bucketDb, 'max');
					drawBucketTrace(buckets, bucketDb, 'rgba(255, 0, 0, 0.35)', 1.1, height);

					aggregateBucketPower(livePower, buckets, bucketDb, 'mean');
					drawBucketTrace(
						buckets,
						bucketDb,
						this.showSpectrumAvg ? 'rgba(0, 0, 0, 0.45)' : '#000000',
						this.showSpectrumAvg ? 1.1 : 1.3,
						height
					);

					if (this.showSpectrumAvg && welch && welch.frameCount > 0) {
						aggregateBucketPower(welch.meanPower, buckets, bucketDb, 'mean');
						drawBucketTrace(buckets, bucketDb, '#e65100', 2.0, height);
					}
				}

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
					const clampedFreq = freq !== null
						? Math.max(20, Math.min(20000, this.audioContext.sampleRate / 2, freq))
						: 1000;
					setParamSmooth(this.oscillatorNode.frequency, clampedFreq, now, tau);
					oscGain = Math.sqrt(2);
					break;
				}
				case "pseudoAudio":
					pseudoGain = this.normalizationFactor;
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
				this.start().catch((err) => {
					this.startError = err?.message || String(err);
				});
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
				'KeyR': () => {
					if (this.isStarted) {
						this.resetPeakHold();
					}
				},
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
		clampedGainDb: function () {
			const v = parseFiniteNumber(this.gainValue);
			if (v === null) return null;
			return Math.max(-100, Math.min(0, v));
		},
		effectiveGainDb: function () {
			if (this.clampedGainDb === null) return null;
			return this.clampedGainDb + (this.offset10dB ? 10 : 0);
		},
		gainValueRate: function () {
			if (this.clampedGainDb === null) return 0;
			return Math.pow(10, this.clampedGainDb / 20);
		},
		effectiveGainRate: function () {
			return this.gainValueRate * (this.offset10dB ? Math.pow(10, 10 / 20) : 1);
		},
		maxCustomFreq: function () {
			return Math.min(20000, this.sampleRate ? Math.floor(this.sampleRate / 2) : 20000);
		},
		headroomWarning: function () {
			if (this.effectiveGainDb === null) return '';
			if (this.waveType === 'pseudoAudio' || this.waveType === 'whitenoise') {
				if (this.effectiveGainDb > -15) {
					return `実効ゲインが ${this.effectiveGainDb.toFixed(1)} dB です。ガウス雑音はピークが高いため -15 dB 超ではクリッピングのおそれがあります`;
				}
			} else if (this.effectiveGainDb > -3.01) {
				return `実効ゲインが ${this.effectiveGainDb.toFixed(1)} dB です。正弦波は -3 dB 超でピークが 0 dBFS を超えてクリップします`;
			}
			return '';
		},
		rmsDbfs: function () {
			return formatDbfs(this.rmsMovingAvg);
		},
		peakDbfs: function () {
			return formatDbfs(this.peak);
		},
		crestFactorDisplay: function () {
			const cf = calcCrestFactorDb(this.peak, this.rmsMovingAvg);
			return cf !== null ? `${cf.toFixed(2)} dB` : '---';
		},
		isCalibrated: function () {
			return calcCalibratedVoltageMv(1, this.calRefGainDb, this.calRefVoltageMv) !== null;
		},
		measuredVoltageDisplay: function () {
			if (!this.isCalibrated) return '---';
			if (!this.isStarted) return '0.00 mVrms';
			const v = calcCalibratedVoltageMv(this.rmsMovingAvg, this.calRefGainDb, this.calRefVoltageMv);
			return v !== null ? `${v.toFixed(2)} mVrms` : '---';
		},
		targetVoltageDisplay: function () {
			if (!this.isCalibrated) return '---';
			const v = calcCalibratedVoltageMv(this.effectiveGainRate, this.calRefGainDb, this.calRefVoltageMv);
			return v !== null ? `${v.toFixed(2)} mVrms` : '---';
		},
	},

	mounted() {
		// 非リアクティブな内部状態・バッファ
		this._initPromise = null;
		this._rafId = null;
		this._stopTimerId = null;
		this._rawPower = null;
		this._livePower = null;
		this._hasLivePower = false;
		this._peakHoldPower = null;
		this._welchAverager = null;
		this._spectrumBuckets = null;
		this._bucketDb = null;
		this._avgWarmupUntil = 0;
		this._lastAvgSampleTime = 0;
		this._lastDrawTime = 0;
		this._freqData = null;
		this._binFreqs = null;
		this._spectrumFMin = SPECTRUM_F_MIN;
		this._spectrumFMax = SPECTRUM_F_MAX;
		this._clipHoldUntil = 0;
		this._canvasCssWidth = 600;
		this._canvasCssHeight = 320;
		this._canvasDpr = 1;
		this._resizeObserver = null;
		this._onWindowResize = null;
		this._wavWorker = null;
		this._skipNextSinkWatch = false;
		this._onDeviceChange = null;

		this.syncCanvasSize();
		const handleResize = () => {
			this.syncCanvasSize();
			this.drawGrid();
		};
		if (typeof ResizeObserver === 'function' && this.$refs.spectrumGrid) {
			this._resizeObserver = new ResizeObserver(handleResize);
			this._resizeObserver.observe(this.$refs.spectrumGrid);
		}
		// ズームやモニタ移動による devicePixelRatio 変化にも追従するため併用
		this._onWindowResize = handleResize;
		window.addEventListener('resize', this._onWindowResize);

		// 保存された校正値を復元
		try {
			const saved = localStorage.getItem(STORAGE_KEY_CAL);
			if (saved) {
				const parsed = JSON.parse(saved);
				const g = parseFiniteNumber(parsed?.refGainDb);
				const v = parseFiniteNumber(parsed?.refVoltageMv);
				if (g !== null && v !== null && v > 0) {
					this.calRefGainDb = g;
					this.calRefVoltageMv = v;
				}
			}
		} catch {
			// Ignore malformed or inaccessible storage
		}

		// キーボードイベントリスナーの追加
		document.addEventListener('keydown', this.handleKeyDown);

		this.$watch('gainValue', () => {
			this.resetMeasurements();
			this.applySetting();
			this.drawGrid();
		});

		this.$watch('waveType', () => {
			this.resetMeasurements();
			this.applySetting();
			this.drawGrid();
		});

		this.$watch('offset10dB', () => {
			this.resetMeasurements();
			this.applySetting();
			this.drawGrid();
		});

		this.$watch('customFreq', () => {
			if (this.waveType === 'sineCustom') {
				this.resetMeasurements();
				this.applySetting();
			}
		});

		this.$watch('calRefGainDb', () => this.saveCalibration());
		this.$watch('calRefVoltageMv', () => this.saveCalibration());
		this.$watch('spectrumAggregation', () => {
			this.rebuildSpectrumBuckets();
		});
		this.$watch('showSpectrumAvg', () => {
			this.drawGrid();
		});

		this.supportsSinkId =
			typeof AudioContext !== 'undefined' &&
			typeof AudioContext.prototype.setSinkId === 'function' &&
			typeof navigator.mediaDevices?.enumerateDevices === 'function';
		if (this.supportsSinkId) {
			this.refreshOutputDevices({ restoreSaved: true });
			this._onDeviceChange = () => {
				this.refreshOutputDevices({ isDeviceChange: true });
			};
			navigator.mediaDevices.addEventListener?.('devicechange', this._onDeviceChange);
		}
		this.$watch('selectedSinkId', () => {
			if (this._skipNextSinkWatch) {
				this._skipNextSinkWatch = false;
				return;
			}
			this.handleSinkChange();
		});

		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.register('./sw.js').catch((err) => {
				console.warn('Service Worker registration failed:', err);
			});
		}
	},

	unmounted() {
		document.removeEventListener('keydown', this.handleKeyDown);
		if (this._resizeObserver) {
			this._resizeObserver.disconnect();
			this._resizeObserver = null;
		}
		if (this._onWindowResize) {
			window.removeEventListener('resize', this._onWindowResize);
			this._onWindowResize = null;
		}
		if (this._onDeviceChange) {
			navigator.mediaDevices?.removeEventListener?.('devicechange', this._onDeviceChange);
			this._onDeviceChange = null;
		}
		if (this._wavWorker) {
			this._wavWorker.terminate();
			this._wavWorker = null;
		}
		this.closeAudioGraph();
	}
};

createApp(appOptions).mount('#app');
