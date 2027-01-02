import { test, expect, Page } from '@playwright/test';

test.describe('疑似音声発生器', () => {
  /**
   * UIから現在のRMS値（平均）を取得するヘルパー
   */
  async function getRMS(page: Page): Promise<number> {
      const text = await page.locator('.rms-highlight').textContent();
      // "RMS: 0.10000 (avg)" のような形式から数値を抽出
      const match = text?.match(/RMS:\s*([\d.]+)/);
      return match ? parseFloat(match[1]) : 0;
  }

  /**
   * 指定した時間待機してRMSが安定するのを待つ
   */
  async function waitAudioStable(page: Page, seconds: number = 2) {
      await page.waitForTimeout(seconds * 1000);
  }

  let pageErrors: Error[] = [];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    await page.goto('/');
  });

  test.afterEach(() => {
    expect(pageErrors).toEqual([]);
  });

  test('ページが正常に読み込まれる', async ({ page }) => {
    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.origin !== 'http://localhost:8227') {
        externalRequests.push(req.url());
      }
    });
    await page.reload();
    await expect(page).toHaveTitle(/ITU-T G.227/);
    await expect(page.locator('.toggle-btn')).toBeVisible();
    await expect(page.locator('.toggle-btn')).toHaveText('Start');
    expect(externalRequests).toEqual([]);
  });

  test('Start/Stopボタンのトグル', async ({ page }) => {
    const btn = page.locator('.toggle-btn');

    // 初期状態: Start
    await expect(btn).toHaveText('Start');
    await expect(btn).not.toHaveClass(/active/);

    // クリックで Start → Stop
    await btn.click();
    await expect(btn).toHaveText('Stop');
    await expect(btn).toHaveClass(/active/);

    // もう一度クリックで Stop → Start
    await btn.click();
    await expect(btn).toHaveText('Start');
    await expect(btn).not.toHaveClass(/active/);
  });

  test('キーボード: Spaceで再生/停止', async ({ page }) => {
    const btn = page.locator('.toggle-btn');

    await expect(btn).toHaveText('Start');

    await page.keyboard.press('Space');
    await expect(btn).toHaveText('Stop');

    await page.keyboard.press('Space');
    await expect(btn).toHaveText('Start');
  });

  test('キーボード: 数字キーで音源切り替え', async ({ page }) => {
    // 初期状態: 疑似音声
    await expect(page.locator('input[value="pseudoAudio"]')).toBeChecked();

    // 2: ホワイトノイズ
    await page.keyboard.press('Digit2');
    await expect(page.locator('input[value="whitenoise"]')).toBeChecked();

    // 3: 1000Hz
    await page.keyboard.press('Digit3');
    await expect(page.locator('input[value="sine1000Hz"]')).toBeChecked();

    // 4: 1500Hz
    await page.keyboard.press('Digit4');
    await expect(page.locator('input[value="sine1500Hz"]')).toBeChecked();

    // 5: カスタム
    await page.keyboard.press('Digit5');
    await expect(page.locator('input[value="sineCustom"]')).toBeChecked();

    // 1: 疑似音声に戻る
    await page.keyboard.press('Digit1');
    await expect(page.locator('input[value="pseudoAudio"]')).toBeChecked();
  });

  test('キーボード: O/+で+10dBオフセット切り替え', async ({ page }) => {
    const checkbox = page.locator('#offset10dB');

    await expect(checkbox).not.toBeChecked();

    await page.keyboard.press('KeyO');
    await expect(checkbox).toBeChecked();

    await page.keyboard.press('KeyO');
    await expect(checkbox).not.toBeChecked();

    // + キーでも同様
    await page.keyboard.press('Equal');
    await expect(checkbox).toBeChecked();
  });

  test('キーボード: 矢印キーでゲイン調整', async ({ page }) => {
    const gainInput = page.locator('#gainValue');

    // 初期値: -20
    await expect(gainInput).toHaveValue('-20');

    // 上矢印: +1
    await page.keyboard.press('ArrowUp');
    await expect(gainInput).toHaveValue('-19');

    // 下矢印: -1
    await page.keyboard.press('ArrowDown');
    await expect(gainInput).toHaveValue('-20');
  });

  test('ラジオボタンクリックで音源切り替え', async ({ page }) => {
    await page.locator('input[value="whitenoise"]').check();
    await expect(page.locator('input[value="whitenoise"]')).toBeChecked();

    await page.locator('input[value="sine1000Hz"]').check();
    await expect(page.locator('input[value="sine1000Hz"]')).toBeChecked();
  });

  test('カスタム周波数入力フィールドの表示/非表示', async ({ page }) => {
    const customFreqInput = page.locator('.custom-freq-input');

    // 初期状態では非表示
    await expect(customFreqInput).not.toBeVisible();

    // カスタム正弦波を選択すると表示
    await page.locator('input[value="sineCustom"]').check();
    await expect(customFreqInput).toBeVisible();

    // 別の音源を選択すると非表示
    await page.locator('input[value="pseudoAudio"]').check();
    await expect(customFreqInput).not.toBeVisible();
  });

  test('入力フィールドにフォーカス中はキーボードショートカット無効', async ({ page }) => {
    const gainInput = page.locator('#gainValue');

    // フォーカスしていない状態で2を押すとホワイトノイズに切り替わる
    await page.keyboard.press('Digit2');
    await expect(page.locator('input[value="whitenoise"]')).toBeChecked();

    // 疑似音声に戻す
    await page.keyboard.press('Digit1');

    // フォーカス中は切り替わらない
    await gainInput.focus();
    await page.keyboard.press('Digit2');
    await expect(page.locator('input[value="pseudoAudio"]')).toBeChecked();
  });

  test('ラジオボタン選択後も数字キーショートカットが動作すること', async ({ page }) => {
    await page.locator('input[value="whitenoise"]').check();
    await expect(page.locator('input[value="whitenoise"]')).toBeChecked();

    await page.keyboard.press('Digit3');
    await expect(page.locator('input[value="sine1000Hz"]')).toBeChecked();
  });

  test('修飾キー併用時はキーボードショートカットが発火しないこと', async ({ page }) => {
    await expect(page.locator('input[value="pseudoAudio"]')).toBeChecked();
    await expect(page.locator('#offset10dB')).not.toBeChecked();

    await page.keyboard.press('Control+Digit2');
    await page.keyboard.press('Meta+Digit2');
    await expect(page.locator('input[value="pseudoAudio"]')).toBeChecked();

    await page.keyboard.press('Control+Equal');
    await page.keyboard.press('Meta+Equal');
    await expect(page.locator('#offset10dB')).not.toBeChecked();
  });

  test('停止中に設定変更しても音声出力が開始されないこと', async ({ page }) => {
    const btn = page.locator('.toggle-btn');

    await btn.click();
    await expect(btn).toHaveText('Stop');

    await btn.click();
    await expect(btn).toHaveText('Start');

    await page.locator('#gainValue').fill('-10');
    await page.locator('input[value="sine1000Hz"]').check();
    await page.locator('#offset10dB').check();

    await waitAudioStable(page, 0.5);
    await expect(btn).toHaveText('Start');
    await expect(btn).not.toHaveClass(/active/);
    const rms = await getRMS(page);
    expect(rms).toBe(0);
    const peakText = await page.locator('.data-label', { hasText: /^peak:$/ }).locator('+ .data-value').textContent();
    expect(peakText).toMatch(/^0\.00000/);
  });

  test('Start/Stop の素早い連続操作でエラーが発生しないこと', async ({ page }) => {
    const btn = page.locator('.toggle-btn');

    await btn.click();
    await btn.click();
    await btn.click();
    await btn.click();

    await waitAudioStable(page, 0.2);
    await expect(btn).toHaveText('Start');
    await expect(btn).not.toHaveClass(/active/);
  });

  test('AudioWorklet 未対応時に起動エラーバナーが表示され未処理例外が出ないこと', async ({ page }) => {
    await page.addInitScript(() => {
      const Orig = window.AudioContext;
      window.AudioContext = class extends Orig {
        get audioWorklet() {
          return undefined as unknown as AudioWorklet;
        }
      };
    });
    await page.goto('/');
    await page.locator('.toggle-btn').click();
    await expect(page.locator('.start-error')).toBeVisible();
    await expect(page.locator('.start-error')).toContainText('AudioWorklet');
    await expect(page.locator('.toggle-btn')).toHaveText('Start');
  });

  test.describe('出力デバイス選択 (setSinkId)', () => {
    test('setSinkId による選択・切替時のサンプルレート追従・切断時の安全停止が動作すること', async ({ page }) => {
      await page.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        const devices = [
          { kind: 'audiooutput', deviceId: 'default', label: 'System Default' },
          { kind: 'audiooutput', deviceId: 'usb-dac-96', label: 'Mock USB DAC (96kHz)' },
        ];
        w.__mockOutputDevices = devices;

        const target = new EventTarget();
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            enumerateDevices: async () => (w.__mockOutputDevices as Array<unknown>).slice(),
            addEventListener: target.addEventListener.bind(target),
            removeEventListener: target.removeEventListener.bind(target),
            dispatchEvent: target.dispatchEvent.bind(target),
          },
        });
        w.__dispatchDeviceChange = () => target.dispatchEvent(new Event('devicechange'));

        const sinkSampleRates: Record<string, number> = {
          '': 48000,
          'usb-dac-96': 96000,
        };
        const Orig = window.AudioContext;
        class MockSinkAudioContext extends Orig {
          private _mockSinkId: string;
          constructor(options?: AudioContextOptions & { sinkId?: string }) {
            const sinkId = options?.sinkId || '';
            const sr = sinkSampleRates[sinkId] ?? 48000;
            super({ sampleRate: sr });
            this._mockSinkId = sinkId;
          }
          get sinkId() {
            return this._mockSinkId;
          }
          async setSinkId(id: string) {
            if (!(id in sinkSampleRates)) {
              throw new DOMException('Device not found', 'NotFoundError');
            }
            this._mockSinkId = id;
          }
        }
        window.AudioContext = MockSinkAudioContext as unknown as typeof AudioContext;
      });

      await page.goto('/');
      const select = page.locator('#outputDevice');
      const srValue = page.locator('.data-label', { hasText: /^sampleRate:$/ }).locator('+ .data-value');
      const btn = page.locator('.toggle-btn');

      await expect(select).toBeVisible();
      await expect(select.locator('option[value="usb-dac-96"]')).toHaveCount(1);

      // 1. 再生開始前に 96kHz DAC を選択して Start → 96000 Hz で初期化
      await select.selectOption('usb-dac-96');
      await btn.click();
      await expect(srValue).toHaveText('96000 Hz');
      await expect(btn).toHaveText('Stop');

      // 2. 再生中にシステム既定 (48kHz) へ切替 → 48000 Hz で再初期化・再生継続
      await select.selectOption('');
      await expect(srValue).toHaveText('48000 Hz');
      await expect(btn).toHaveText('Stop');

      // 3. 再生中に 96kHz DAC へ切替 → 96000 Hz、RMS が有効値
      await page.locator('input[value="sine1000Hz"]').check();
      await select.selectOption('usb-dac-96');
      await expect(srValue).toHaveText('96000 Hz');
      await expect.poll(async () => await getRMS(page), { timeout: 5000 }).toBeCloseTo(0.1, 3);

      // 4. 使用中 DAC の切断 (devicechange) → 安全停止 & 既定へ復帰 & 警告表示
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__mockOutputDevices = [
          { kind: 'audiooutput', deviceId: 'default', label: 'System Default' },
        ];
        (w.__dispatchDeviceChange as () => void)();
      });
      await expect(btn).toHaveText('Start');
      await expect(select).toHaveValue('');
      await expect(page.locator('.sink-status')).toContainText('切断');
    });

    test('setSinkId 非対応環境では出力デバイス選択UIが非表示であること', async ({ page }) => {
      await page.addInitScript(() => {
        const proto = AudioContext.prototype as unknown as Record<string, unknown>;
        delete proto.setSinkId;
      });
      await page.goto('/');
      await expect(page.locator('#outputDevice')).toHaveCount(0);
      await expect(page.locator('.toggle-btn')).toBeVisible();
    });
  });

  test.describe('音響特性の検証 (RMSレベル)', () => {
    test.beforeEach(async ({ page }) => {
      // 全てのテストで音声をスタートさせる
      await page.locator('.toggle-btn').click();
    });

    test('正弦波 (1000Hz, -20dB) のRMS値が約0.1であること', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await expect.poll(async () => await getRMS(page), { timeout: 5000 }).toBeCloseTo(0.1, 3);
    });

    test('ホワイトノイズ (-20dB) のRMS値が約0.1であること', async ({ page }) => {
      await page.locator('input[value="whitenoise"]').check();
      await waitAudioStable(page, 1);
      await expect.poll(async () => {
        const rms = await getRMS(page);
        return rms > 0.09 && rms < 0.11;
      }, { timeout: 6000 }).toBe(true);
    });

    test('疑似音声 (-20dB) のRMS値が約0.1であること', async ({ page }) => {
      await page.locator('input[value="pseudoAudio"]').check();
      await waitAudioStable(page, 1);
      await expect.poll(async () => {
        const rms = await getRMS(page);
        return rms > 0.09 && rms < 0.11;
      }, { timeout: 6000 }).toBe(true);
    });

    test('+10dBオフセットが正しく適用されること', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await page.locator('#offset10dB').check();
      // 0.1 * 10^(10/20) = 0.1 * 3.162277... = 0.3162277...
      await expect.poll(async () => await getRMS(page), { timeout: 6000 }).toBeCloseTo(0.3162, 3);
    });

    test('クリッピング警告と累積クリップサンプル数が表示されること', async ({ page }) => {
      const clipsValue = page.locator('.data-label', { hasText: /^clips:$/ }).locator('+ .data-value');
      await page.locator('input[value="sine1000Hz"]').check();
      await page.locator('#gainValue').fill('0');
      await expect(page.locator('.clip-warning')).toBeVisible({ timeout: 3000 });
      await expect.poll(async () => {
        const text = await clipsValue.textContent();
        return parseInt(text?.match(/(\d+)/)?.[1] ?? '0', 10);
      }, { timeout: 3000 }).toBeGreaterThan(0);

      await page.locator('#gainValue').fill('-20');
      await expect.poll(async () => {
        const text = await clipsValue.textContent();
        return parseInt(text?.match(/(\d+)/)?.[1] ?? '999999', 10);
      }, { timeout: 3000 }).toBeLessThan(200);
      await expect(page.locator('.clip-warning')).toBeHidden({ timeout: 5000 });
    });

    test('ゲイン入力が空のときは無音 (rate=0) になり0dB出力にならないこと', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await page.locator('#gainValue').fill('');

      const rateValue = page.locator('.data-label', { hasText: /^rate:$/ }).locator('+ .data-value');
      await expect(rateValue).toHaveText('0.00000');
      await waitAudioStable(page, 0.3);
      await expect(page.locator('.clip-warning')).toBeHidden();
    });

    test('実効ゲイン表示 (+10dB・クランプ) とヘッドルーム事前警告が動作すること', async ({ page }) => {
      const rateValue = page.locator('.data-label', { hasText: /^rate:$/ }).locator('+ .data-value');
      const headroom = page.locator('.headroom-warning');

      await page.locator('input[value="pseudoAudio"]').check();
      await page.locator('#gainValue').fill('-20');
      await expect(rateValue).toHaveText('0.10000 (-20.0 dB)');
      await expect(headroom).toBeHidden();

      await page.locator('#offset10dB').check();
      await expect(rateValue).toHaveText('0.31623 (-10.0 dB / +10dB含む)');
      await expect(headroom).toBeVisible();
      await expect(headroom).toContainText('-15 dB 超');

      await page.locator('#offset10dB').uncheck();
      await page.locator('#gainValue').fill('5');
      await expect(rateValue).toHaveText('1.00000 (0.0 dB)');
    });

    test('サンプルレート・動的フィルタ情報・Peak dBFS・クレストファクタが表示されること', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await expect.poll(async () => await getRMS(page), { timeout: 5000 }).toBeCloseTo(0.1, 3);

      const srValue = page.locator('.data-label', { hasText: /^sampleRate:$/ }).locator('+ .data-value');
      const filterValue = page.locator('.data-label', { hasText: /^filter:$/ }).locator('+ .data-value');
      const peakValue = page.locator('.data-label', { hasText: /^peak:$/ }).locator('+ .data-value');
      const crestValue = page.locator('.data-label', { hasText: /^crest:$/ }).locator('+ .data-value');

      await expect(srValue).toHaveText(/^\d+ Hz$/);
      await expect(filterValue).toContainText('2次IIR×2(SOS) + 97tap FIR');
      await expect(peakValue).toContainText('dBFS');

      await expect.poll(async () => {
        const sineCrestText = await crestValue.textContent();
        const sineCrest = parseFloat(sineCrestText?.match(/([\d.]+)\s*dB/)?.[1] ?? '0');
        return sineCrest > 2.8 && sineCrest < 3.3;
      }, { timeout: 5000 }).toBe(true);

      await page.locator('input[value="pseudoAudio"]').check();
      await expect.poll(async () => {
        const noiseCrestText = await crestValue.textContent();
        return parseFloat(noiseCrestText?.match(/([\d.]+)\s*dB/)?.[1] ?? '0');
      }, { timeout: 5000 }).toBeGreaterThan(6);
    });

    test('ピークホールドリセットボタンとRキーショートカットが動作すること', async ({ page }) => {
      const resetBtn = page.locator('.peak-reset-btn');
      await expect(resetBtn).toBeEnabled();
      await resetBtn.click();

      await page.keyboard.press('KeyR');
      await page.keyboard.press('Control+KeyR');
      await expect(page.locator('.toggle-btn')).toHaveText('Stop');
    });

    test('スペクトラム集約方式切替・時間平均トレースのトグルとフレームカウントリセットが動作すること', async ({ page }) => {
      const aggSelect = page.locator('#spectrumAggregation');
      const avgToggle = page.locator('#showSpectrumAvg');
      const avgBadge = page.locator('.spectrum-avg-badge');
      const resetBtn = page.locator('.peak-reset-btn');

      await expect(aggSelect).toHaveValue('oct24');
      await expect(avgToggle).toBeChecked();
      await expect(avgBadge).toBeVisible();

      // 時間平均フレームが増えることを確認
      await expect.poll(async () => {
        const text = await avgBadge.textContent();
        const match = text?.match(/平均:\s*(\d+)回/);
        return match ? parseInt(match[1], 10) : 0;
      }, { timeout: 6000 }).toBeGreaterThanOrEqual(2);

      // 集約方式の切替がエラーなく動作すること
      for (const mode of ['oct12', 'pixel', 'raw', 'oct24']) {
        await aggSelect.selectOption(mode);
        await expect(aggSelect).toHaveValue(mode);
      }

      // リセットボタンおよび R キーで平均回数がリセットされて再蓄積すること
      const countBeforeReset = await avgBadge.textContent().then((t) => {
        const m = t?.match(/平均:\s*(\d+)回/);
        return m ? parseInt(m[1], 10) : 0;
      });
      await resetBtn.click();
      await expect.poll(async () => {
        const t = await avgBadge.textContent();
        const m = t?.match(/平均:\s*(\d+)回/);
        const n = m ? parseInt(m[1], 10) : 0;
        return n < countBeforeReset || n === 1;
      }, { timeout: 3000 }).toBe(true);

      await page.keyboard.press('KeyR');
      await expect.poll(async () => {
        const t = await avgBadge.textContent();
        const m = t?.match(/平均:\s*(\d+)回/);
        return m ? parseInt(m[1], 10) : 0;
      }, { timeout: 5000 }).toBeGreaterThanOrEqual(1);

      // 時間平均トグルで凡例キャンバスとバッジが更新されること
      const gridOn = await page.evaluate(() => document.querySelectorAll('canvas')[0].toDataURL());
      await avgToggle.uncheck();
      await expect(avgBadge).toBeHidden();
      const gridOff = await page.evaluate(() => document.querySelectorAll('canvas')[0].toDataURL());
      expect(gridOff).not.toBe(gridOn);

      await avgToggle.check();
      await expect(avgBadge).toBeVisible();
    });

    test('AnalyserNode (smoothingTimeConstant=0) と Welch 平均のレベルが calcAnalyserG227ExpectedDb と一致すること', async ({ page }) => {
      const results = await page.evaluate(async () => {
        const { designG227Filter, calcAnalyserG227ExpectedDb } = await import('/g227-filter.js');
        const { dbToLinearPower, buildSpectrumBuckets, aggregateBucketPower, WelchPowerAverager } = await import('/spectrum-utils.js');
        const { generateSignalSamples } = await import('/wav-generator.js');

        const fftSize = 8192;
        const durationSec = 2.0;
        const gainDb = -20;
        const gainRate = Math.pow(10, gainDb / 20);

        const ctx = new AudioContext();
        const sr = ctx.sampleRate;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const filter = designG227Filter(sr);
        const { samples } = generateSignalSamples({
          waveType: 'pseudoAudio',
          sampleRate: sr,
          durationSec,
          gainDb,
          offset10dB: false,
          seed: 20270101,
        });

        const audioBuf = ctx.createBuffer(1, samples.length, sr);
        audioBuf.getChannelData(0).set(samples);

        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        src.loop = true;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = fftSize;
        analyser.smoothingTimeConstant = 0;
        analyser.minDecibels = -120;
        analyser.maxDecibels = 0;
        const smoothingReadback = analyser.smoothingTimeConstant;

        src.connect(analyser);
        src.start();

        const binCount = analyser.frequencyBinCount;
        const binFreqs = new Float32Array(binCount);
        for (let i = 0; i < binCount; i++) {
          binFreqs[i] = (sr / fftSize) * i;
        }
        const buckets = buildSpectrumBuckets(binFreqs, 600, 20, 20000, 'oct12');
        const testFreqs = [300, 600, 1000, 2000, 3400];

        const welch = new WelchPowerAverager(binCount);
        const freqData = new Float32Array(binCount);
        const powerFrame = new Float64Array(binCount);

        const warmupMs = Math.ceil((fftSize / sr) * 1000) + 40;
        await new Promise((r) => setTimeout(r, warmupMs));

        const hopMs = Math.max(16, (fftSize / sr) * 250);
        const targetFrames = 30;
        for (let f = 0; f < targetFrames; f++) {
          analyser.getFloatFrequencyData(freqData);
          for (let k = 0; k < binCount; k++) {
            powerFrame[k] = dbToLinearPower(freqData[k]);
          }
          welch.addPowerFrame(powerFrame);
          await new Promise((r) => setTimeout(r, hopMs));
        }

        src.stop();
        await ctx.close();

        const bucketDb = new Float32Array(buckets.count);
        aggregateBucketPower(welch.meanPower, buckets, bucketDb, 'mean');

        const checks = testFreqs.map((f) => {
          let bestIdx = 0;
          let bestDist = Infinity;
          for (let b = 0; b < buckets.count; b++) {
            const d = Math.abs(Math.log(buckets.freqs[b] / f));
            if (d < bestDist) {
              bestDist = d;
              bestIdx = b;
            }
          }
          const measuredDb = bucketDb[bestIdx];
          const expectedDb = calcAnalyserG227ExpectedDb(
            buckets.freqs[bestIdx],
            filter.normalizationFactor,
            gainRate,
            fftSize
          );
          return {
            freq: f,
            bucketFreq: buckets.freqs[bestIdx],
            measuredDb,
            expectedDb,
            diffDb: measuredDb - expectedDb,
          };
        });

        return { sr, smoothingReadback, frameCount: welch.frameCount, checks };
      });

      expect(results.smoothingReadback).toBe(0);
      expect(results.frameCount).toBe(30);
      for (const c of results.checks) {
        expect(
          Math.abs(c.diffDb),
          `sr=${results.sr}Hz freq=${c.freq}Hz bucket=${c.bucketFreq.toFixed(1)}Hz measured=${c.measuredDb.toFixed(2)}dB expected=${c.expectedDb.toFixed(2)}dB diff=${c.diffDb.toFixed(2)}dB`
        ).toBeLessThan(1.5);
      }
    });

    test('スペクトラムグリッドとG.227理論曲線オーバーレイが描画・更新されること', async ({ page }) => {
      await waitAudioStable(page, 0.3);

      const pseudoInfo = await page.evaluate(() => {
        const canvases = document.querySelectorAll('canvas');
        const grid = canvases[0];
        const spectrum = canvases[1];
        const gridRect = grid.getBoundingClientRect();
        const specRect = spectrum.getBoundingClientRect();
        const ctx = grid.getContext('2d')!;
        const img = ctx.getImageData(0, 0, grid.width, grid.height).data;
        let nonZero = 0;
        for (let i = 3; i < img.length; i += 16) {
          if (img[i] > 0) nonZero++;
        }
        return {
          nonZero,
          dataUrl: grid.toDataURL(),
          gridRatioDiff: Math.abs((grid.width / grid.height) - (gridRect.width / gridRect.height)),
          specRatioDiff: Math.abs((spectrum.width / spectrum.height) - (specRect.width / specRect.height)),
        };
      });
      expect(pseudoInfo.nonZero).toBeGreaterThan(1000);
      expect(pseudoInfo.gridRatioDiff).toBeLessThan(0.02);
      expect(pseudoInfo.specRatioDiff).toBeLessThan(0.02);

      await page.locator('input[value="sine1000Hz"]').check();
      await waitAudioStable(page, 0.2);

      const sineDataUrl = await page.evaluate(() => {
        const grid = document.querySelectorAll('canvas')[0];
        return grid.toDataURL();
      });
      expect(sineDataUrl).not.toBe(pseudoInfo.dataUrl);
    });

    test('基準電圧校正機能が動作しクリアできること', async ({ page }) => {
      await page.locator('.calibration-section summary').click();
      await page.locator('#calRefGainDb').fill('-20');
      await page.locator('#calRefVoltageMv').fill('100');

      await page.locator('input[value="sine1000Hz"]').check();
      const rmsVoltage = page.locator('.rms-voltage');
      await expect(rmsVoltage).toBeVisible();
      await expect.poll(async () => {
        const text = await rmsVoltage.textContent();
        const v = parseFloat(text?.match(/([\d.]+)\s*mVrms/)?.[1] ?? '0');
        return v > 95 && v < 105;
      }, { timeout: 5000 }).toBe(true);

      await page.locator('#offset10dB').check();
      await expect.poll(async () => {
        const text = await rmsVoltage.textContent();
        const v = parseFloat(text?.match(/([\d.]+)\s*mVrms/)?.[1] ?? '0');
        return v > 300 && v < 335;
      }, { timeout: 5000 }).toBe(true);

      await page.locator('.cal-clear-btn').click();
      await expect(rmsVoltage).toBeHidden();
    });
  });

  test('ピークホールドリセットボタンは停止中に無効であること', async ({ page }) => {
    await expect(page.locator('.peak-reset-btn')).toBeDisabled();
  });

  test('ブラウザUIからWAVファイルをダウンロードできること', async ({ page }) => {
    const fs = await import('node:fs');
    await page.locator('.wav-export-section summary').click();
    await page.locator('#wavSampleRate').selectOption('48000');
    await page.locator('#wavDurationSec').fill('1');
    await page.locator('#wavBitDepth').selectOption('24');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.wav-export-btn').click(),
    ]);

    expect(download.suggestedFilename()).toBe('pseudoAudio_48000Hz_1s_24bit.wav');
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const buf = fs.readFileSync(filePath!);
    expect(buf.length).toBe(44 + 48000 * 3);
    expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(buf.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(buf.readUInt32LE(24)).toBe(48000);
    expect(buf.readUInt16LE(34)).toBe(24);
    await expect(page.locator('.wav-export-status')).toBeVisible();
  });

  test('ブラウザUIから32-bit float WAVファイルをダウンロードできること', async ({ page }) => {
    const fs = await import('node:fs');
    await page.locator('.wav-export-section summary').click();
    await page.locator('#wavSampleRate').selectOption('48000');
    await page.locator('#wavDurationSec').fill('1');
    await page.locator('#wavBitDepth').selectOption('32');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.wav-export-btn').click(),
    ]);

    expect(download.suggestedFilename()).toBe('pseudoAudio_48000Hz_1s_32bit-float.wav');
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const buf = fs.readFileSync(filePath!);
    expect(buf.length).toBe(44 + 48000 * 4);
    expect(buf.readUInt16LE(20)).toBe(3);
    expect(buf.readUInt32LE(24)).toBe(48000);
    expect(buf.readUInt16LE(34)).toBe(32);
    await expect(page.locator('.wav-export-status')).toBeVisible();
  });

  test('PWA manifest と Service Worker オフライン動作が機能すること', async ({ page, context }) => {
    const manifestResp = await page.request.get('/manifest.webmanifest');
    expect(manifestResp.ok()).toBe(true);
    const manifest = await manifestResp.json();
    expect(manifest.display).toBe('standalone');

    // Service Worker が登録・アクティブ化され、ページを制御するのを待つ
    const hasActiveSw = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return !!reg.active;
    });
    expect(hasActiveSw).toBe(true);

    let hasController = await page.evaluate(() => !!navigator.serviceWorker.controller);
    if (!hasController) {
      await page.reload();
      hasController = await page.evaluate(() => !!navigator.serviceWorker.controller);
    }
    expect(hasController).toBe(true);

    try {
      await context.setOffline(true);
      await page.reload();
      await expect(page).toHaveTitle(/ITU-T G.227/);
      await page.locator('.toggle-btn').click();
      await page.locator('input[value="sine1000Hz"]').check();
      await expect.poll(async () => await getRMS(page), { timeout: 5000 }).toBeCloseTo(0.1, 3);
    } finally {
      await context.setOffline(false);
    }
  });

  test.describe('OfflineAudioContext によるブラウザ実フィルタ特性検証', () => {
    for (const sr of [44100, 48000, 96000, 192000]) {
      test(`${sr}Hz で G.227 理論特性と正規化エネルギーが一致すること`, async ({ page }) => {
        const result = await page.evaluate(async (sampleRate) => {
          const { designG227Filter, evalG227Gain } = await import('/g227-filter.js');
          const filter = designG227Filter(sampleRate);
          const length = 4096;
          const offline = new OfflineAudioContext(1, length, sampleRate);

          const impulse = offline.createBuffer(1, length, sampleRate);
          impulse.getChannelData(0)[0] = 1.0;

          const src = offline.createBufferSource();
          src.buffer = impulse;

          const iir1 = offline.createIIRFilter(filter.sos[0].num, filter.sos[0].den);
          const iir2 = offline.createIIRFilter(filter.sos[1].num, filter.sos[1].den);

          const firBuf = offline.createBuffer(1, filter.fir.length, sampleRate);
          const firCh = firBuf.getChannelData(0);
          for (let i = 0; i < filter.fir.length; i++) {
            firCh[i] = filter.fir[i];
          }
          const conv = offline.createConvolver();
          conv.normalize = false;
          conv.buffer = firBuf;

          src.connect(iir1);
          iir1.connect(iir2);
          iir2.connect(conv);
          conv.connect(offline.destination);
          src.start(0);

          const rendered = await offline.startRendering();
          const samples = rendered.getChannelData(0);

          let energy = 0;
          for (let i = 0; i < samples.length; i++) {
            energy += samples[i] * samples[i];
          }

          const freqs = [50, 100, 300, 600, 1000, 2000, 3400, 5000, 10000];
          const errors = freqs.map((f) => {
            const w = (2 * Math.PI * f) / sampleRate;
            let re = 0;
            let im = 0;
            for (let n = 0; n < samples.length; n++) {
              re += samples[n] * Math.cos(-w * n);
              im += samples[n] * Math.sin(-w * n);
            }
            const actualMag = Math.hypot(re, im);
            const theoryMag = evalG227Gain(f);
            return { freq: f, errDb: 20 * Math.log10(actualMag / theoryMag) };
          });

          return {
            normalizedEnergy: energy * filter.normalizationFactor * filter.normalizationFactor,
            errors,
          };
        }, sr);

        expect(result.normalizedEnergy).toBeGreaterThan(0.99);
        expect(result.normalizedEnergy).toBeLessThan(1.01);
        for (const { freq, errDb } of result.errors) {
          expect(Math.abs(errDb), `sr=${sr}Hz freq=${freq}Hz err=${errDb.toFixed(4)}dB`).toBeLessThan(0.05);
        }
      });
    }
  });
});
