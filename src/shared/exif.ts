// EXIF stores unsigned 32-bit rationals. Preserve exact fractions (especially shutters like 1/60).
export function rational(value: string) {
	if (!/^\d{1,10}(?:\.\d{1,24}|\/\d{1,10})?$/.test(value)) return
	const [integer, fraction] = value.split('.')
	// Existing uploads may contain the camera's full decimal expansion of 1/60 etc.
	if (fraction && !Number(integer) && Number(value) > 0) {
		const denominator = Math.round(1 / Number(value))
		if (denominator <= 0xffffffff && Math.abs(Number(value) * denominator - 1) < 1e-10) return `1/${denominator}`
	}
	const precision = fraction && 10 ** Math.min(fraction.length, 8)
	const [n, d = 1] = precision ? [Math.round(Number(value) * precision), precision] : value.split('/').map(Number)
	if (n > 0 && n <= 0xffffffff && d > 0 && d <= 0xffffffff) return `${n}/${d}`
}

export function validExif(field: string, value: string) {
	if (!value) return true
	if (field === 'aperture' || field === 'exposure') return Boolean(rational(value))
	if (field === 'iso') return /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535
	if (field === 'taken') {
		if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value)) return false
		const date = new Date(`${value}Z`)
		return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
	}
	return true
}
