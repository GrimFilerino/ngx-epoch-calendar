import { CalendarEvent, CalendarResource } from '@yret1/ngx-epoch-calendar';

const COLORS = ['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'];
const OPENS_AT_MINUTE = 8 * 60;
const OPEN_MINUTES = 14 * 60;
const MINUTES_PER_BOOKING = [60, 90, 45, 120];

export function createResources(count: number, showAvailability: boolean): CalendarResource[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `resource-${index}`,
		title: `Lane ${index + 1}`,
		availability: showAvailability ? { enabled: true, maxSlots: 20 } : undefined,
	}));
}

/** The same input always gives the same day, so benchmark runs can be compared. */
export function createEvents(count: number, resourceCount: number, day: Date, titlePrefix = 'Guest'): CalendarEvent[] {
	const perResource = Math.max(1, Math.ceil(count / resourceCount));
	return Array.from({ length: count }, (_, index) => {
		const position = Math.floor(index / resourceCount);
		const start = OPENS_AT_MINUTE + Math.floor((position * OPEN_MINUTES) / perResource / 5) * 5;
		const length = MINUTES_PER_BOOKING[(index + position) % MINUTES_PER_BOOKING.length];
		return {
			id: `event-${index}`,
			title: `${titlePrefix} ${index + 1}`,
			subTitle: 'Bowling',
			resourceId: `resource-${index % resourceCount}`,
			slots: 1 + (index % 8),
			color: COLORS[index % COLORS.length],
			startDate: atMinute(day, start),
			endDate: atMinute(day, start + length),
		};
	});
}

function atMinute(day: Date, minute: number): Date {
	return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minute);
}
