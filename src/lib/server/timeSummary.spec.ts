import { describe, expect, it } from 'vitest';
import { getBillingPeriodRange } from './reportingPeriods';
import { getDirectHours } from './timeSummary';

const iso = (range: { start: Date; end: Date }) => [range.start.toISOString(), range.end.toISOString()];

describe('getBillingPeriodRange', () => {
	it('uses local midnight, including across a year boundary', () => {
		const now = new Date('2026-01-10T12:00:00Z');
		expect(iso(getBillingPeriodRange(15, 0, now))).toEqual(['2025-12-15T05:00:00.000Z', '2026-01-15T05:00:00.000Z']);
		expect(iso(getBillingPeriodRange(15, -1, now))).toEqual(['2025-11-15T05:00:00.000Z', '2025-12-15T05:00:00.000Z']);
	});

	it('stays in the old period late on its last local evening', () => {
		// 9pm on Nov 30 in New York is already Dec 1 in UTC
		const now = new Date('2026-12-01T02:00:00Z');
		expect(iso(getBillingPeriodRange(1, 0, now))).toEqual(['2026-11-01T04:00:00.000Z', '2026-12-01T05:00:00.000Z']);
	});
});

describe('getDirectHours', () => {
	const start = new Date('2026-12-01T05:00:00Z');
	const end = new Date('2027-01-01T05:00:00Z');
	const entry = (workItemId: number, startTime: string, endTime?: string) => ({
		id: 1, workItemId, clientId: 1, startTime, endTime
	});

	it('clips entries to the period and counts running entries up to now', () => {
		const hours = getDirectHours(
			[
				entry(1, '2026-12-01T04:00:00Z', '2026-12-01T06:00:00Z'),
				entry(2, '2026-12-28T10:00:00Z')
			],
			start,
			end,
			new Date('2026-12-28T11:30:00Z')
		);
		expect([...hours]).toEqual([[1, 1], [2, 1.5]]);
	});
});
