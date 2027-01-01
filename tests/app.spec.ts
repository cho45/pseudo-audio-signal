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
    await expect(page).toHaveTitle(/ITU-T G.227/);
    await expect(page.locator('.toggle-btn')).toBeVisible();
    await expect(page.locator('.toggle-btn')).toHaveText('Start');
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

  test.describe('音響特性の検証 (RMSレベル)', () => {
    test.beforeEach(async ({ page }) => {
      // 全てのテストで音声をスタートさせる
      await page.locator('.toggle-btn').click();
    });

    test('正弦波 (1000Hz, -20dB) のRMS値が約0.1であること', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await waitAudioStable(page, 3);
      const rms = await getRMS(page);
      // 正弦波は安定しているため、誤差は小さめに見積もる
      expect(rms).toBeCloseTo(0.1, 3);
    });

    test('ホワイトノイズ (-20dB) のRMS値が約0.1であること', async ({ page }) => {
      await page.locator('input[value="whitenoise"]').check();
      await waitAudioStable(page, 3); // ノイズは平均化に時間がかかるため長めに待機
      const rms = await getRMS(page);
      // ノイズの統計的性質を考慮し、±10%程度の誤差を許容
      expect(rms).toBeGreaterThan(0.09);
      expect(rms).toBeLessThan(0.11);
    });

    test('疑似音声 (-20dB) のRMS値が約0.1であること', async ({ page }) => {
      await page.locator('input[value="pseudoAudio"]').check();
      await waitAudioStable(page, 3);
      const rms = await getRMS(page);
      // 疑似音声もノイズベースなので誤差を許容
      expect(rms).toBeGreaterThan(0.09);
      expect(rms).toBeLessThan(0.11);
    });

    test('+10dBオフセットが正しく適用されること', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await page.locator('#offset10dB').check();
      await waitAudioStable(page, 5); // 窓幅120フレーム（約2秒）が確実に埋まるよう十分に待機
      const rms = await getRMS(page);
      // 0.1 * 10^(10/20) = 0.1 * 3.162277... = 0.3162277...
      expect(rms).toBeCloseTo(0.3162, 3);
    });

    test('クリッピング警告が表示されること', async ({ page }) => {
      await page.locator('input[value="sine1000Hz"]').check();
      await page.locator('#gainValue').fill('0');
      await expect(page.locator('.clip-warning')).toBeVisible({ timeout: 3000 });

      await page.locator('#gainValue').fill('-20');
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

    test('サンプルレート・動的フィルタ情報・Peak dBFS・クレストファクタが表示されること', async ({ page }) => {
      const srValue = page.locator('.data-label', { hasText: /^sampleRate:$/ }).locator('+ .data-value');
      const filterValue = page.locator('.data-label', { hasText: /^filter:$/ }).locator('+ .data-value');
      const peakValue = page.locator('.data-label', { hasText: /^peak:$/ }).locator('+ .data-value');
      const crestValue = page.locator('.data-label', { hasText: /^crest:$/ }).locator('+ .data-value');

      await page.locator('input[value="sine1000Hz"]').check();
      await waitAudioStable(page, 3);

      await expect(srValue).toHaveText(/^\d+ Hz$/);
      await expect(filterValue).toContainText('4次IIR + 97tap FIR');
      await expect(peakValue).toContainText('dBFS');

      const sineCrestText = await crestValue.textContent();
      const sineCrest = parseFloat(sineCrestText?.match(/([\d.]+)\s*dB/)?.[1] ?? '0');
      expect(sineCrest).toBeGreaterThan(2.8);
      expect(sineCrest).toBeLessThan(3.2);

      await page.locator('input[value="pseudoAudio"]').check();
      await waitAudioStable(page, 3);

      const noiseCrestText = await crestValue.textContent();
      const noiseCrest = parseFloat(noiseCrestText?.match(/([\d.]+)\s*dB/)?.[1] ?? '0');
      expect(noiseCrest).toBeGreaterThan(6);
    });

    test('ピークホールドリセットボタンとRキーショートカットが動作すること', async ({ page }) => {
      const resetBtn = page.locator('.peak-reset-btn');
      await expect(resetBtn).toBeEnabled();
      await resetBtn.click();

      await page.keyboard.press('KeyR');
      await page.keyboard.press('Control+KeyR');
      await expect(page.locator('.toggle-btn')).toHaveText('Stop');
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
      await waitAudioStable(page, 3);

      const rmsVoltage = page.locator('.rms-voltage');
      await expect(rmsVoltage).toBeVisible();
      const v1Text = await rmsVoltage.textContent();
      const v1 = parseFloat(v1Text?.match(/([\d.]+)\s*mVrms/)?.[1] ?? '0');
      expect(v1).toBeGreaterThan(95);
      expect(v1).toBeLessThan(105);

      await page.locator('#offset10dB').check();
      await waitAudioStable(page, 3);

      const v2Text = await rmsVoltage.textContent();
      const v2 = parseFloat(v2Text?.match(/([\d.]+)\s*mVrms/)?.[1] ?? '0');
      expect(v2).toBeGreaterThan(300);
      expect(v2).toBeLessThan(335);

      await page.locator('.cal-clear-btn').click();
      await expect(rmsVoltage).toBeHidden();
    });
  });

  test('ピークホールドリセットボタンは停止中に無効であること', async ({ page }) => {
    await expect(page.locator('.peak-reset-btn')).toBeDisabled();
  });

  test.describe('OfflineAudioContext によるブラウザ実フィルタ特性検証', () => {
    for (const sr of [44100, 48000, 96000]) {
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

          const iir = offline.createIIRFilter(filter.iir.num, filter.iir.den);

          const firBuf = offline.createBuffer(1, filter.fir.length, sampleRate);
          const firCh = firBuf.getChannelData(0);
          for (let i = 0; i < filter.fir.length; i++) {
            firCh[i] = filter.fir[i];
          }
          const conv = offline.createConvolver();
          conv.normalize = false;
          conv.buffer = firBuf;

          src.connect(iir);
          iir.connect(conv);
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
