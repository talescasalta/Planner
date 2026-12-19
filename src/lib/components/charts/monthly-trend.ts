export function monthLabel(month: string, full = false): string {
	const [year, number] = month.split('-').map(Number);
	if (!year || !number || number > 12) return month;
	return new Date(year, number - 1, 1)
		.toLocaleDateString(
			'pt-BR',
			full ? { month: 'long', year: 'numeric' } : { month: 'short' }
		)
		.replace(/\.$/, '');
}

// Keep labels far enough apart for narrow charts, retaining the final month.
export function visibleMonthLabels(
	months: string[],
	width: number
): Set<string> {
	const capacity = Math.max(1, Math.floor(width / 48));
	if (months.length <= capacity) return new Set(months);
	if (capacity === 1) return new Set(months.slice(-1));
	const stride = Math.ceil((months.length - 1) / (capacity - 1));
	const labels = months.filter((_, index) => index % stride === 0);
	if (
		labels.length > 1 &&
		months.length - 1 - (labels.length - 1) * stride < stride / 2
	)
		labels.pop();
	return new Set([...labels, months[months.length - 1]]);
}

export function nextMonthIndex(
	key: string,
	index: number,
	length: number
): number | null {
	if (!length) return null;
	switch (key) {
		case 'ArrowLeft':
			return Math.max(0, index - 1);
		case 'ArrowRight':
			return Math.min(length - 1, index + 1);
		case 'Home':
			return 0;
		case 'End':
			return length - 1;
		default:
			return null;
	}
}
