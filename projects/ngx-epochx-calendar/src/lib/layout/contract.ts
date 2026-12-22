import { CalendarEvent, CalendarResource, CalendarResourceGroup } from '../interfaces/calendar';

export const MINUTES_IN_A_DAY = 1440;

/** One strip cell above a row's cards, e.g. free places per timeslot. */
export interface AvailabilitySegment {
	startMinute: number;
	endMinute: number;
	label: string;
	cssClass: string;
}

/** Minutes are wall-clock minutes of the shown day, clipped to 0..1440. */
export interface PlacedEvent {
	event: CalendarEvent;
	lane: number;
	startMinute: number;
	endMinute: number;
	continuesBefore: boolean;
	continuesAfter: boolean;
}

export interface ResourceRow {
	kind: 'resource';
	resource: CalendarResource;
	top: number;
	height: number;
	laneHeight: number;
	laneCount: number;
	availabilityHeight: number;
	availability: AvailabilitySegment[];
	/** Sorted by startMinute, then by input order. */
	placed: PlacedEvent[];
	/** Longest placed duration, so a window query can stop searching early. */
	longestMinutes: number;
}

export interface GroupRow {
	kind: 'group';
	group: CalendarResourceGroup;
	top: number;
	height: number;
	expanded: boolean;
}

export type LayoutRow = ResourceRow | GroupRow;

export interface DayLayout {
	rows: LayoutRow[];
	totalHeight: number;
}

export interface DayLayoutInput {
	events: readonly CalendarEvent[];
	resources: readonly CalendarResource[];
	groups: readonly CalendarResourceGroup[];
	date: Date;
	timezone: string;
	/** Height of one lane (one card slot) in this resource's row. */
	laneHeight: (resource: CalendarResource) => number;
	availabilityHeight: number;
	groupHeight: number;
	collapsedGroupIds: ReadonlySet<string>;
	timeslotInterval: number;
}

/** Half-open: [first, last). */
export interface RowWindow {
	first: number;
	last: number;
}

export interface MinuteWindow {
	startMinute: number;
	endMinute: number;
}
