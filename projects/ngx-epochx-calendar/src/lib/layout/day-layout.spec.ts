import { describe, expect, it } from 'vitest';
import { CalendarEvent, CalendarResource, CalendarResourceGroup } from '../interfaces/calendar';
import { DayLayout, DayLayoutInput, LayoutRow, PlacedEvent, ResourceRow } from './contract';
import { buildDayLayout, eventsInWindow, minuteOfDay, rowsInWindow } from './day-layout';

const STOCKHOLM = 'Europe/Stockholm';
const LANE_HEIGHT = 40;
const AVAILABILITY_HEIGHT = 18;
const GROUP_HEIGHT = 30;

const lane: CalendarResource = { id: 'lane', title: 'Lane' };

function event(id: string, start: string, end: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
	return {
		id,
		title: id,
		resourceId: 'lane',
		startDate: new Date(start),
		endDate: new Date(end),
		slots: 1,
		...overrides,
	};
}

/** An event on 10 June 2026, given in UTC wall-clock times. */
function utcEvent(id: string, start: string, end: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
	return event(id, `2026-06-10T${start}:00Z`, `2026-06-10T${end}:00Z`, overrides);
}

function layout(overrides: Partial<DayLayoutInput> = {}): DayLayout {
	return buildDayLayout({
		events: [],
		resources: [lane],
		groups: [],
		date: new Date('2026-06-10T12:00:00Z'),
		timezone: 'UTC',
		laneHeight: () => LANE_HEIGHT,
		availabilityHeight: AVAILABILITY_HEIGHT,
		groupHeight: GROUP_HEIGHT,
		collapsedGroupIds: new Set(),
		timeslotInterval: 30,
		...overrides,
	});
}

function resourceRow(result: DayLayout, resourceId = 'lane'): ResourceRow {
	const row = result.rows.find(
		(candidate): candidate is ResourceRow => candidate.kind === 'resource' && candidate.resource.id === resourceId,
	);

	if (!row) {
		throw new Error(`No row for resource ${resourceId}`);
	}

	return row;
}

function placedIn(overrides: Partial<DayLayoutInput>): PlacedEvent[] {
	return resourceRow(layout(overrides)).placed;
}

function rowNames(rows: readonly LayoutRow[]): string[] {
	return rows.map((row) => (row.kind === 'group' ? `group:${row.group.id}` : row.resource.id));
}

function overlaps(a: PlacedEvent, b: PlacedEvent): boolean {
	return a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}

describe('buildDayLayout', () => {
	describe('lanes', () => {
		it('gives overlapping events their own lanes and reuses the lowest free one', () => {
			const placed = placedIn({
				events: [
					utcEvent('a', '10:00', '12:00'),
					utcEvent('b', '10:30', '11:00'),
					utcEvent('c', '10:45', '13:00'),
					utcEvent('d', '11:15', '11:45'),
				],
			});

			expect(placed.map(({ event: { id }, lane }) => [id, lane])).toEqual([['a', 0], ['b', 1], ['c', 2], ['d', 1]]);
		});

		it('sorts unsorted input by start, then by input order, without mutating it', () => {
			const events = Object.freeze([
				utcEvent('late', '12:00', '13:00'),
				utcEvent('second', '09:00', '10:00'),
				utcEvent('third', '09:00', '12:30'),
				utcEvent('first', '08:00', '12:30'),
			]);
			const row = resourceRow(layout({ events }));

			expect(row.placed.map(({ event: { id }, lane }) => [id, lane])).toEqual([
				['first', 0], ['second', 1], ['third', 2], ['late', 1],
			]);
			expect(row.laneCount).toBe(3);
			expect(row.longestMinutes).toBe(270);
			expect(row.placed[0].event).toBe(events[3]);
		});

		it('lets touching events share a lane', () => {
			const row = resourceRow(layout({
				events: [utcEvent('b', '11:00', '12:00'), utcEvent('a', '10:00', '11:00')],
			}));

			expect(row.placed.map(({ lane }) => lane)).toEqual([0, 0]);
			expect(row.height).toBe(LANE_HEIGHT);
		});

		it('gives an empty resource one lane of height', () => {
			expect(resourceRow(layout())).toMatchObject({ laneCount: 0, height: LANE_HEIGHT, placed: [], longestMinutes: 0 });
		});
	});

	describe('clipping', () => {
		const overnight = event('overnight', '2026-06-10T22:00:00Z', '2026-06-11T02:00:00Z');

		it('shows an event past midnight on both days', () => {
			expect(placedIn({ events: [overnight] })).toMatchObject([
				{ startMinute: 1320, endMinute: 1440, continuesBefore: false, continuesAfter: true },
			]);
			expect(placedIn({ events: [overnight], date: new Date('2026-06-11T12:00:00Z') })).toMatchObject([
				{ startMinute: 0, endMinute: 120, continuesBefore: true, continuesAfter: false },
			]);
		});

		it('shows a multi-day event on every day in between, also when it lasts for years', () => {
			const events = [
				event('days', '2026-06-08T10:00:00Z', '2026-06-12T10:00:00Z'),
				event('years', '2020-01-01T00:00:00Z', '2030-01-01T00:00:00Z'),
			];
			const wholeDay = { startMinute: 0, endMinute: 1440, continuesBefore: true, continuesAfter: true };

			expect(placedIn({ events })).toMatchObject([wholeDay, wholeDay]);
		});

		it('keeps an event ending exactly at midnight off the next day', () => {
			const events = [event('a', '2026-06-10T22:00:00Z', '2026-06-11T00:00:00Z')];

			expect(placedIn({ events })).toMatchObject([{ endMinute: 1440, continuesAfter: false }]);
			expect(placedIn({ events, date: new Date('2026-06-11T12:00:00Z') })).toEqual([]);
		});

		it('leaves out other days, unknown resources and invalid dates', () => {
			const events = [
				event('before', '2026-06-09T10:00:00Z', '2026-06-09T11:00:00Z'),
				event('after', '2026-06-11T00:00:00Z', '2026-06-11T11:00:00Z'),
				utcEvent('unknown', '10:00', '11:00', { resourceId: 'missing' }),
				event('invalid', 'nonsense', '2026-06-10T11:00:00Z'),
			];

			expect(placedIn({ events })).toEqual([]);
		});

		it('floors seconds', () => {
			const events = [event('a', '2026-06-10T10:00:59Z', '2026-06-10T10:30:59Z')];

			expect(placedIn({ events })).toMatchObject([{ startMinute: 600, endMinute: 630 }]);
		});

		it('gives zero-length and reversed events one minute', () => {
			const events = [
				event('midnight', '2026-06-10T00:00:00Z', '2026-06-10T00:00:00Z'),
				utcEvent('zero', '10:00', '10:00'),
				utcEvent('reversed', '11:00', '09:00'),
				utcEvent('last', '23:59', '23:59'),
			];

			expect(placedIn({ events }).map(({ startMinute, endMinute }) => [startMinute, endMinute])).toEqual([
				[0, 1], [600, 601], [660, 661], [1439, 1440],
			]);
		});
	});

	describe('timezones', () => {
		it('keeps wall-clock minutes on the spring DST day', () => {
			const placed = placedIn({
				timezone: STOCKHOLM,
				date: new Date('2026-03-29T12:00:00+02:00'),
				events: [
					event('across', '2026-03-29T01:30:00+01:00', '2026-03-29T03:30:00+02:00'),
					event('morning', '2026-03-29T10:00:00+02:00', '2026-03-29T11:00:00+02:00'),
					event('evening', '2026-03-29T23:00:00+02:00', '2026-03-30T00:00:00+02:00'),
				],
			});

			expect(placed.map(({ startMinute, endMinute }) => [startMinute, endMinute])).toEqual([
				[90, 210], [600, 660], [1380, 1440],
			]);
		});

		it('keeps wall-clock minutes on the autumn DST day', () => {
			const placed = placedIn({
				timezone: STOCKHOLM,
				date: new Date('2026-10-25T12:00:00+01:00'),
				events: [
					event('repeated', '2026-10-25T02:50:00+02:00', '2026-10-25T02:10:00+01:00'),
					event('morning', '2026-10-25T10:00:00+01:00', '2026-10-25T11:00:00+01:00'),
					event('evening', '2026-10-25T23:00:00+01:00', '2026-10-26T00:00:00+01:00'),
				],
			});

			expect(placed.map(({ startMinute, endMinute }) => [startMinute, endMinute])).toEqual([
				[170, 171], [600, 660], [1380, 1440],
			]);
		});

		it.each([
			['Asia/Kolkata', '2026-06-10T10:00:00+05:30'],
			['Pacific/Kiritimati', '2026-06-10T10:00:00+14:00'],
			['Pacific/Pago_Pago', '2026-06-10T10:00:00-11:00'],
		])('uses the day and clock of %s', (timezone, start) => {
			const startDate = new Date(start);
			const events = [event('a', start, start, { endDate: new Date(startDate.getTime() + 3_600_000) })];

			expect(placedIn({ timezone, date: startDate, events })).toMatchObject([{ startMinute: 600, endMinute: 660 }]);
		});

		it.each(['', 'Not/AZone'])('falls back to the browser timezone for "%s"', (timezone) => {
			const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
			const events = [utcEvent('a', '12:00', '12:30')];

			expect(placedIn({ timezone, events })).toEqual(placedIn({ timezone: browserTimezone, events }));
			expect(placedIn({ timezone, events })).toHaveLength(1);
		});
	});

	describe('rows', () => {
		const groups: CalendarResourceGroup[] = [{ id: 'g1', title: 'One' }, { id: 'g2', title: 'Two' }];
		const resources: CalendarResource[] = [
			{ id: 'a', title: 'A', groupId: 'g2' },
			{ id: 'b', title: 'B' },
			{ id: 'c', title: 'C', groupId: 'g1' },
			{ id: 'd', title: 'D', groupId: 'missing' },
			{ id: 'e', title: 'E', groupId: 'g2' },
		];

		it('puts ungrouped resources first and each group before its resources', () => {
			const result = layout({ resources, groups });

			expect(rowNames(result.rows)).toEqual(['b', 'd', 'group:g1', 'c', 'group:g2', 'a', 'e']);
			expect(result.rows.map((row) => row.top)).toEqual([0, 40, 80, 110, 150, 180, 220]);
			expect(result.totalHeight).toBe(260);
		});

		it('leaves out the resources of a collapsed group', () => {
			const result = layout({ resources, groups, collapsedGroupIds: new Set(['g2']) });

			expect(rowNames(result.rows)).toEqual(['b', 'd', 'group:g1', 'c', 'group:g2']);
			expect(result.rows.at(-1)).toMatchObject({ kind: 'group', expanded: false, top: 150, height: GROUP_HEIGHT });
			expect(result.totalHeight).toBe(180);
		});

		it('grows with lanes, the lane height of the resource and the availability strip', () => {
			const result = layout({
				resources: [{ ...lane, availability: { enabled: true, maxSlots: 4 } }, { id: 'b', title: 'B' }],
				events: [utcEvent('a', '10:00', '12:00'), utcEvent('b', '11:00', '13:00')],
				laneHeight: (resource) => (resource.id === 'lane' ? 50 : 20),
			});

			expect(resourceRow(result)).toMatchObject({ height: 118, laneHeight: 50, availabilityHeight: 18 });
			expect(resourceRow(result, 'b')).toMatchObject({ top: 118, height: 20, availabilityHeight: 0 });
		});

		it('handles no resources', () => {
			expect(layout({ resources: [] })).toEqual({ rows: [], totalHeight: 0 });
		});
	});

	describe('availability', () => {
		const events = [
			utcEvent('a', '10:00', '11:00', { slots: 2 }),
			utcEvent('b', '10:30', '11:30', { slots: 3 }),
			utcEvent('empty', '12:00', '12:00', { slots: 5 }),
			event('overnight', '2026-06-09T22:00:00Z', '2026-06-10T00:30:00Z'),
		];

		function segmentsAt(availability: CalendarResource['availability'], startMinutes: number[]): string[] {
			const row = resourceRow(layout({ resources: [{ ...lane, availability }], events }));

			return row.availability
				.filter((segment) => startMinutes.includes(segment.startMinute))
				.map((segment) => `${segment.label} ${segment.cssClass}`);
		}

		const times = [0, 30, 600, 630, 660, 690, 720];

		it('counts up', () => {
			expect(segmentsAt({ enabled: true, maxSlots: 3, fullClass: 'red', freeClass: 'green' }, times)).toEqual([
				'1 green free', '0 green free', '2 green free', '5 red full', '3 red full', '0 green free', '0 green free',
			]);
		});

		it('counts down from maxSlots without going below zero', () => {
			expect(segmentsAt({ enabled: true, maxSlots: 4, removeSlots: true }, times)).toEqual([
				'3 free', '4 free', '2 free', '0 full', '1 free', '4 free', '4 free',
			]);
		});

		it('covers the day with one segment per timeslot, cutting off the last', () => {
			const resources = [{ ...lane, availability: { enabled: true, maxSlots: 1 } }];
			const segments = resourceRow(layout({ resources, timeslotInterval: 700 })).availability;

			expect(segments.map(({ startMinute, endMinute }) => [startMinute, endMinute])).toEqual([
				[0, 700], [700, 1400], [1400, 1440],
			]);
		});

		it('prefers ready-made segments, also when there are none', () => {
			const availability = { enabled: true, maxSlots: 1 };
			const segment = { startMinute: 60, endMinute: 120, label: '3/4', cssClass: 'custom' };

			expect(resourceRow(layout({ resources: [{ ...lane, availability, availabilitySegments: [segment] }] })))
				.toMatchObject({ availability: [segment], availabilityHeight: AVAILABILITY_HEIGHT });
			expect(resourceRow(layout({ resources: [{ ...lane, availability, availabilitySegments: [] }] })))
				.toMatchObject({ availability: [], availabilityHeight: 0 });
		});

		it('has no segments when disabled', () => {
			const resources = [{ ...lane, availability: { enabled: false, maxSlots: 1 } }];

			expect(resourceRow(layout({ resources }))).toMatchObject({ availability: [], availabilityHeight: 0 });
		});
	});
});

describe('rowsInWindow', () => {
	const resources = Array.from({ length: 10 }, (_, index) => ({ id: `${index}`, title: `${index}` }));
	const { rows } = layout({ resources });

	it.each([
		{ name: 'exact edges', top: 80, bottom: 160, overscan: 0, first: 2, last: 4 },
		{ name: 'partly visible rows', top: 79, bottom: 161, overscan: 0, first: 1, last: 5 },
		{ name: 'overscan', top: 80, bottom: 160, overscan: 1, first: 1, last: 5 },
		{ name: 'overscan at the edges', top: 0, bottom: 400, overscan: 5, first: 0, last: 10 },
		{ name: 'above all rows', top: -100, bottom: 0, overscan: 0, first: 0, last: 0 },
		{ name: 'below all rows', top: 400, bottom: 500, overscan: 0, first: 10, last: 10 },
	])('handles $name', ({ top, bottom, overscan, first, last }) => {
		expect(rowsInWindow(rows, top, bottom, overscan)).toEqual({ first, last });
	});

	it('handles an empty list', () => {
		expect(rowsInWindow([], 0, 500, 3)).toEqual({ first: 0, last: 0 });
	});
});

describe('eventsInWindow', () => {
	const row = resourceRow(layout({
		events: [
			utcEvent('long', '08:00', '14:00'),
			utcEvent('short', '09:00', '09:30'),
			utcEvent('noon', '12:00', '13:00'),
		],
	}));

	it.each([
		{ startMinute: 0, endMinute: 480, ids: [] },
		{ startMinute: 0, endMinute: 481, ids: ['long'] },
		{ startMinute: 570, endMinute: 720, ids: ['long'] },
		{ startMinute: 569, endMinute: 721, ids: ['long', 'short', 'noon'] },
		{ startMinute: 840, endMinute: 1440, ids: [] },
		{ startMinute: 600, endMinute: 600, ids: [] },
	])('returns $ids for $startMinute-$endMinute', ({ startMinute, endMinute, ids }) => {
		expect(eventsInWindow(row, { startMinute, endMinute }).map((placed) => placed.event.id)).toEqual(ids);
	});

	it('handles a row without events', () => {
		expect(eventsInWindow(resourceRow(layout()), { startMinute: 0, endMinute: 1440 })).toEqual([]);
	});
});

describe('minuteOfDay', () => {
	const date = new Date('2026-06-10T12:00:00+02:00');

	it.each([
		['2026-06-10T00:00:00+02:00', 0],
		['2026-06-10T10:15:59+02:00', 615],
		['2026-06-10T23:59:59+02:00', 1439],
		['2026-06-09T23:59:59+02:00', null],
		['2026-06-11T00:00:00+02:00', null],
	])('maps %s to %s', (at, expected) => {
		expect(minuteOfDay(new Date(at), date, STOCKHOLM)).toBe(expected);
	});

	it('uses the wall clock after a DST change', () => {
		const dstDay = new Date('2026-03-29T00:00:00+01:00');

		expect(minuteOfDay(new Date('2026-03-29T10:00:00+02:00'), dstDay, STOCKHOLM)).toBe(600);
	});
});

describe('random days', () => {
	/** Linear congruential generator, so a failure can be reproduced from its seed. */
	function randomFrom(seed: number): (limit: number) => number {
		let state = seed;

		return (limit) => {
			state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
			return Math.floor((state / 2 ** 32) * limit);
		};
	}

	const dayStart = Date.parse('2026-06-10T00:00:00Z');

	function randomEvents(random: (limit: number) => number): CalendarEvent[] {
		return Array.from({ length: random(80) }, (_, index) => {
			const start = dayStart + (random(1900) - 300) * 60_000;
			const longestDuration = random(10) === 0 ? 2000 : 180;

			return {
				id: `${index}`,
				title: '',
				resourceId: 'lane',
				startDate: new Date(start),
				endDate: new Date(start + random(longestDuration) * 60_000),
				slots: random(4),
			};
		});
	}

	it.each(Array.from({ length: 50 }, (_, seed) => seed))('matches brute force for seed %i', (seed) => {
		const random = randomFrom(seed);
		const events = randomEvents(random);
		const resources = [{ ...lane, availability: { enabled: true, maxSlots: 5 } }];
		const row = resourceRow(layout({ events, resources }));

		const collisions = row.placed.filter((a, index) =>
			row.placed.slice(index + 1).some((b) => a.lane === b.lane && overlaps(a, b)),
		);
		expect(collisions).toEqual([]);

		const mostSimultaneous = Math.max(0, ...row.placed.map(({ startMinute }) =>
			row.placed.filter((other) => other.startMinute <= startMinute && startMinute < other.endMinute).length,
		));
		expect(row.laneCount).toBe(mostSimultaneous);

		const expectedLabels = row.availability.map(({ startMinute }) => {
			const slotStart = dayStart + startMinute * 60_000;
			const active = events.filter((e) => e.startDate.getTime() <= slotStart && slotStart < e.endDate.getTime());
			return String(active.reduce((sum, { slots }) => sum + slots, 0));
		});
		expect(row.availability.map(({ label }) => label)).toEqual(expectedLabels);

		for (let attempt = 0; attempt < 20; attempt++) {
			const startMinute = random(1440);
			const endMinute = startMinute + 1 + random(400);
			const expected = row.placed.filter((p) => p.startMinute < endMinute && p.endMinute > startMinute);

			expect(eventsInWindow(row, { startMinute, endMinute })).toEqual(expected);
		}
	});
});
