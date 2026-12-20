import type { FxRate } from './fx-rates';
import type { QuoteRow } from './investment-positions';

const DAY_MS = 86_400_000;

export function recentFx(rates: FxRate[], date: string) {
	const close = rates.findLast((rate) => rate.date <= date);
	return close && Date.parse(date) - Date.parse(close.date) <= 7 * DAY_MS
		? close.rate
		: null;
}

function nativePrice(mark: QuoteRow | undefined) {
	return mark && Number(mark.native_price) > 0
		? Number(mark.native_price)
		: null;
}

// Reconstruct historical closes between two prices stated by Wise. The
// current indicative annual rate is not a historical rate.
function interpolatedPrice(anchors: QuoteRow[], date: string) {
	const before = anchors.findLast((mark) => mark.quote_date < date);
	const after = anchors.find((mark) => mark.quote_date > date);
	if (!before || !after) return null;
	const span = Date.parse(after.quote_date) - Date.parse(before.quote_date);
	if (span > 93 * DAY_MS) return null;
	const part = (Date.parse(date) - Date.parse(before.quote_date)) / span;
	const first = Number(before.native_price);
	const last = Number(after.native_price);
	return first * (last / first) ** part;
}

export function wiseMark(
	marks: QuoteRow[],
	anchors: QuoteRow[],
	rates: FxRate[],
	date: string
) {
	const latest = marks.findLast((mark) => mark.quote_date <= date);
	const price = nativePrice(latest);
	const fx = recentFx(rates, date);
	if (latest?.quote_date === date && price !== null)
		return {
			native: price,
			brl: latest.price,
			fx: latest.price / price,
			estimated: latest.source !== 'wise'
		};
	const interpolated = interpolatedPrice(anchors, date);
	if (interpolated !== null && fx !== null)
		return {
			native: interpolated,
			brl: interpolated * fx,
			fx,
			estimated: true
		};
	if (
		latest &&
		price !== null &&
		Date.parse(date) - Date.parse(latest.quote_date) <= 12 * DAY_MS
	) {
		const conversion = fx ?? latest.price / price;
		return {
			native: price,
			brl: price * conversion,
			fx: conversion,
			estimated: true
		};
	}
	return null;
}
