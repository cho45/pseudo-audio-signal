/**
 * Parse a value into a finite number, treating empty string/null/undefined as null.
 */
export function parseFiniteNumber(value) {
	if (value === '' || value === null || value === undefined) return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

/**
 * Convert a positive finite linear amplitude to dBFS.
 */
export function linearToDbfs(value) {
	return value > 0 && Number.isFinite(value) ? 20 * Math.log10(value) : null;
}

/**
 * Format a linear amplitude as a dBFS string.
 */
export function formatDbfs(value, digits = 2) {
	const dbfs = linearToDbfs(value);
	return dbfs !== null ? dbfs.toFixed(digits) : '-∞';
}

/**
 * Calculate crest factor (Peak / RMS) in dB.
 */
export function calcCrestFactorDb(peak, rms) {
	return peak > 0 && rms > 0 && Number.isFinite(peak) && Number.isFinite(rms)
		? 20 * Math.log10(peak / rms)
		: null;
}

/**
 * Estimate output voltage (mVrms) from linear RMS given a reference calibration point.
 */
export function calcCalibratedVoltageMv(rms, refGainDb, refVoltageMv) {
	const gDb = parseFiniteNumber(refGainDb);
	const vMv = parseFiniteNumber(refVoltageMv);
	if (gDb === null || vMv === null || vMv <= 0) return null;
	if (!Number.isFinite(rms) || rms < 0) return null;
	const refRms = Math.pow(10, gDb / 20);
	return rms * (vMv / refRms);
}

/**
 * Normalize MediaDeviceInfo[] into unique audio output entries, excluding the
 * browser's implicit default aliases ('', 'default') since the UI provides its own option.
 */
export function normalizeOutputDevices(rawDevices) {
	if (!Array.isArray(rawDevices)) {
		return { devices: [], hasUnnamed: false };
	}
	const seen = new Set();
	const devices = [];
	let hasUnnamed = false;

	for (const item of rawDevices) {
		if (!item || item.kind !== 'audiooutput') continue;
		const id = typeof item.deviceId === 'string' ? item.deviceId : '';
		if (!id || id === 'default' || seen.has(id)) continue;
		seen.add(id);

		const rawLabel = typeof item.label === 'string' ? item.label.trim() : '';
		const hasLabel = rawLabel.length > 0;
		if (!hasLabel) hasUnnamed = true;
		devices.push({
			deviceId: id,
			label: hasLabel ? rawLabel : `出力デバイス ${devices.length + 1}`,
			hasLabel,
		});
	}

	if (devices.length === 0) {
		hasUnnamed = true;
	}
	return { devices, hasUnnamed };
}
