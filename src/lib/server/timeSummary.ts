import type { TimeEntry } from '../../types';

/**
 * Hours per work item within [start, end). Entries are clipped to the range and running
 * entries count up to `now`. Each work item is rounded to hundredths here, so that the
 * displayed rows add up exactly to the parent and grand totals.
 */
export function getDirectHours(entries: TimeEntry[], start: Date, end: Date, now = new Date()) {
	const milliseconds = new Map<number, number>();
	for (const entry of entries) {
		const spanStart = new Date(entry.startTime).getTime();
		const spanEnd = entry.endTime ? new Date(entry.endTime).getTime() : now.getTime();
		const overlap = Math.min(spanEnd, end.getTime()) - Math.max(spanStart, start.getTime());
		if (overlap > 0) {
			milliseconds.set(entry.workItemId, (milliseconds.get(entry.workItemId) ?? 0) + overlap);
		}
	}
	return new Map([...milliseconds].map(([id, ms]) => [id, roundHours(ms / 3_600_000)]));
}

/** Rounds to hundredths of an hour, also clearing floating-point drift from sums. */
export function roundHours(hours: number) {
	return Math.round(hours * 100) / 100;
}
