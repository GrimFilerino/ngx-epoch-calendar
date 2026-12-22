import { CalendarEvent, CalendarResource } from '../interfaces/calendar';
import {
	AvailabilitySegment,
	DayLayout,
	DayLayoutInput,
	LayoutRow,
	MINUTES_IN_A_DAY,
	MinuteWindow,
	PlacedEvent,
	ResourceRow,
	RowWindow,
} from './contract';

const MILLISECONDS_IN_A_MINUTE = 60_000;
const MILLISECONDS_IN_A_DAY = MINUTES_IN_A_DAY * MILLISECONDS_IN_A_MINUTE;
const DEFAULT_TIMESLOT_INTERVAL = 30;

/** UTC offsets only change on quarter-hour boundaries, so one lookup covers a whole bucket. */
const OFFSET_BUCKET_MILLISECONDS = 15 * MILLISECONDS_IN_A_MINUTE;

type ClippedEvent = Omit<PlacedEvent, 'lane'>;

/** Wall-clock minutes since 1970-01-01 00:00 on the clock of one timezone. */
type WallClock = (epochMilliseconds: number) => number;

const formatterByTimezone = new Map<string, Intl.DateTimeFormat>();

export function buildDayLayout(input: DayLayoutInput): DayLayout {
	const eventsByResource = clipEventsByResource(input);
	const rows: LayoutRow[] = [];
	let totalHeight = 0;

	const addResource = (resource: CalendarResource): void => {
		const row = buildResourceRow(resource, eventsByResource.get(resource.id) ?? [], totalHeight, input);
		rows.push(row);
		totalHeight += row.height;
	};

	const { ungrouped, byGroup } = splitByGroup(input);
	ungrouped.forEach(addResource);

	for (const group of input.groups) {
		const expanded = !input.collapsedGroupIds.has(group.id);
		rows.push({ kind: 'group', group, top: totalHeight, height: input.groupHeight, expanded });
		totalHeight += input.groupHeight;

		if (expanded) {
			byGroup.get(group.id)?.forEach(addResource);
		}
	}

	return { rows, totalHeight };
}

/** Rows intersecting [top, bottom), widened by `overscan` rows on each side. Binary search. */
export function rowsInWindow(rows: readonly LayoutRow[], top: number, bottom: number, overscan: number): RowWindow {
	const first = firstIndexWhere(rows, (row) => row.top + row.height > top);
	const last = Math.max(first, firstIndexWhere(rows, (row) => row.top >= bottom));

	return {
		first: Math.max(0, first - overscan),
		last: Math.min(rows.length, last + overscan),
	};
}

/** Cards of a row overlapping the minute window. */
export function eventsInWindow(row: ResourceRow, window: MinuteWindow): PlacedEvent[] {
	const visible: PlacedEvent[] = [];

	if (window.startMinute >= window.endMinute) {
		return visible;
	}

	const earliestStart = window.startMinute - row.longestMinutes;
	const first = firstIndexWhere(row.placed, (placed) => placed.startMinute > earliestStart);

	for (let index = first; index < row.placed.length; index++) {
		const placed = row.placed[index];

		if (placed.startMinute >= window.endMinute) {
			break;
		}

		if (placed.endMinute > window.startMinute) {
			visible.push(placed);
		}
	}

	return visible;
}

/** Wall-clock minutes since midnight of `at` in `timezone`, or null when `at` is on another day than `date`. */
export function minuteOfDay(at: Date, date: Date, timezone: string): number | null {
	const wallClock = createWallClock(timezone);
	const minute = wallClock(at.getTime()) - startOfDay(wallClock(date.getTime()));

	return minute >= 0 && minute < MINUTES_IN_A_DAY ? minute : null;
}

function clipEventsByResource({ events, date, timezone }: DayLayoutInput): Map<string, ClippedEvent[]> {
	const wallClock = createWallClock(timezone);
	const dayStart = startOfDay(wallClock(date.getTime()));

	// A full day of margin exceeds every UTC offset, so clamped instants still land outside the day
	// while events lasting for months cost no extra offset lookups.
	const earliest = dayStart * MILLISECONDS_IN_A_MINUTE - MILLISECONDS_IN_A_DAY;
	const latest = earliest + 3 * MILLISECONDS_IN_A_DAY;
	const toDayMinute = (at: Date): number =>
		wallClock(Math.min(latest, Math.max(earliest, at.getTime()))) - dayStart;

	const eventsByResource = new Map<string, ClippedEvent[]>();

	for (const event of events) {
		if (Number.isNaN(event.startDate.getTime()) || Number.isNaN(event.endDate.getTime())) {
			continue;
		}

		const clipped = clipToDay(event, toDayMinute(event.startDate), toDayMinute(event.endDate));

		if (clipped) {
			appendTo(eventsByResource, event.resourceId, clipped);
		}
	}

	return eventsByResource;
}

function clipToDay(event: CalendarEvent, start: number, end: number): ClippedEvent | null {
	// Also covers the repeated autumn hour, where the wall clock can end before it started.
	const visibleEnd = Math.max(end, start + 1);

	if (start >= MINUTES_IN_A_DAY || visibleEnd <= 0) {
		return null;
	}

	return {
		event,
		startMinute: Math.max(0, start),
		endMinute: Math.min(MINUTES_IN_A_DAY, visibleEnd),
		continuesBefore: start < 0,
		continuesAfter: visibleEnd > MINUTES_IN_A_DAY,
	};
}

function splitByGroup({ resources, groups }: DayLayoutInput): {
	ungrouped: CalendarResource[];
	byGroup: Map<string, CalendarResource[]>;
} {
	const knownGroupIds = new Set(groups.map((group) => group.id));
	const ungrouped: CalendarResource[] = [];
	const byGroup = new Map<string, CalendarResource[]>();

	for (const resource of resources) {
		if (resource.groupId && knownGroupIds.has(resource.groupId)) {
			appendTo(byGroup, resource.groupId, resource);
		} else {
			ungrouped.push(resource);
		}
	}

	return { ungrouped, byGroup };
}

function buildResourceRow(
	resource: CalendarResource,
	events: readonly ClippedEvent[],
	top: number,
	input: DayLayoutInput,
): ResourceRow {
	const { placed, laneCount, longestMinutes } = placeInLanes(events);
	const availability = resource.availabilitySegments ?? computeAvailability(resource, events, input.timeslotInterval);
	const availabilityHeight = availability.length > 0 ? input.availabilityHeight : 0;
	const laneHeight = input.laneHeight(resource);

	return {
		kind: 'resource',
		resource,
		top,
		height: availabilityHeight + Math.max(1, laneCount) * laneHeight,
		laneHeight,
		laneCount,
		availabilityHeight,
		availability,
		placed,
		longestMinutes,
	};
}

function placeInLanes(events: readonly ClippedEvent[]): Pick<ResourceRow, 'placed' | 'laneCount' | 'longestMinutes'> {
	const sorted = [...events].sort((a, b) => a.startMinute - b.startMinute);
	const laneEnds: number[] = [];
	let longestMinutes = 0;

	const placed = sorted.map((event): PlacedEvent => {
		const freeLane = laneEnds.findIndex((end) => end <= event.startMinute);
		const lane = freeLane === -1 ? laneEnds.length : freeLane;

		laneEnds[lane] = event.endMinute;
		longestMinutes = Math.max(longestMinutes, event.endMinute - event.startMinute);

		return { ...event, lane };
	});

	return { placed, laneCount: laneEnds.length, longestMinutes };
}

function computeAvailability(
	resource: CalendarResource,
	events: readonly ClippedEvent[],
	timeslotInterval: number,
): AvailabilitySegment[] {
	const availability = resource.availability;

	if (!availability?.enabled) {
		return [];
	}

	const interval = timeslotInterval > 0 ? timeslotInterval : DEFAULT_TIMESLOT_INTERVAL;
	const changes = occupancyChanges(events, interval);
	const segments: AvailabilitySegment[] = [];
	let occupied = 0;

	for (let index = 0; index * interval < MINUTES_IN_A_DAY; index++) {
		occupied += changes[index];

		const slots = availability.removeSlots ? Math.max(0, availability.maxSlots - occupied) : occupied;
		const isFull = availability.removeSlots ? slots === 0 : slots >= availability.maxSlots;
		const customClass = isFull ? availability.fullClass : availability.freeClass;

		segments.push({
			startMinute: index * interval,
			endMinute: Math.min(MINUTES_IN_A_DAY, (index + 1) * interval),
			label: String(slots),
			cssClass: `${customClass ?? ''} ${isFull ? 'full' : 'free'}`.trim(),
		});
	}

	return segments;
}

/** Difference array: entry i is how much the occupied places change at timeslot i. */
function occupancyChanges(events: readonly ClippedEvent[], interval: number): number[] {
	const changes = new Array<number>(Math.ceil(MINUTES_IN_A_DAY / interval) + 1).fill(0);

	for (const { event, startMinute, endMinute } of events) {
		// These get a visible minute on the calendar but occupy no time.
		if (event.endDate.getTime() <= event.startDate.getTime()) {
			continue;
		}

		const slots = event.slots ?? 0;
		changes[Math.ceil(startMinute / interval)] += slots;
		changes[Math.ceil(endMinute / interval)] -= slots;
	}

	return changes;
}

function createWallClock(timezone: string): WallClock {
	const formatter = formatterFor(timezone);
	const offsetByBucket = new Map<number, number>();

	return (epochMilliseconds) => {
		const bucket = Math.floor(epochMilliseconds / OFFSET_BUCKET_MILLISECONDS);
		let offset = offsetByBucket.get(bucket);

		if (offset === undefined) {
			offset = utcOffsetAt(bucket * OFFSET_BUCKET_MILLISECONDS, formatter);
			offsetByBucket.set(bucket, offset);
		}

		return Math.floor((epochMilliseconds + offset) / MILLISECONDS_IN_A_MINUTE);
	};
}

function utcOffsetAt(epochMilliseconds: number, formatter: Intl.DateTimeFormat): number {
	const values = new Map(
		formatter.formatToParts(epochMilliseconds).map((part) => [part.type, Number(part.value)] as const),
	);
	const read = (type: Intl.DateTimeFormatPartTypes): number => values.get(type) ?? 0;
	const wallClockAsUtc = Date.UTC(
		read('year'), read('month') - 1, read('day'), read('hour'), read('minute'), read('second'),
	);

	return wallClockAsUtc - epochMilliseconds;
}

function formatterFor(timezone: string): Intl.DateTimeFormat {
	const cached = formatterByTimezone.get(timezone);

	if (cached) {
		return cached;
	}

	const formatter = createFormatter(timezone);
	formatterByTimezone.set(timezone, formatter);

	return formatter;
}

function createFormatter(timezone: string): Intl.DateTimeFormat {
	const options: Intl.DateTimeFormatOptions = {
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
	};

	try {
		return new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone });
	} catch (error) {
		if (error instanceof RangeError) {
			return new Intl.DateTimeFormat('en-US', options);
		}

		throw error;
	}
}

function startOfDay(wallClockMinute: number): number {
	return Math.floor(wallClockMinute / MINUTES_IN_A_DAY) * MINUTES_IN_A_DAY;
}

/** Index of the first item matching a predicate that stays true once it is true, or the length. */
function firstIndexWhere<T>(items: readonly T[], matches: (item: T) => boolean): number {
	let low = 0;
	let high = items.length;

	while (low < high) {
		const middle = (low + high) >>> 1;

		if (matches(items[middle])) {
			high = middle;
		} else {
			low = middle + 1;
		}
	}

	return low;
}

function appendTo<T>(lists: Map<string, T[]>, key: string, item: T): void {
	const list = lists.get(key);

	if (list) {
		list.push(item);
	} else {
		lists.set(key, [item]);
	}
}
