/*
MIT License
Copyright (c) 2026 Grimfilerino 
*/

import { NgTemplateOutlet } from '@angular/common';
import {
	afterNextRender,
	afterRenderEffect,
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	ElementRef,
	inject,
	input,
	linkedSignal,
	NgZone,
	output,
	signal,
	TemplateRef,
	untracked,
	viewChild,
} from '@angular/core';
import { DateTime } from 'luxon';
import {
	CalendarEvent,
	CalendarEventClicked,
	CalendarResource,
	CalendarResourceGroup,
	CalendarSettings,
} from '../../interfaces/calendar';
import {
	AvailabilitySegment,
	GroupRow,
	MinuteWindow,
	MINUTES_IN_A_DAY,
	PlacedEvent,
	ResourceRow,
	RowWindow,
} from '../../layout/contract';
import { buildDayLayout, eventsInWindow, minuteOfDay, rowsInWindow } from '../../layout/day-layout';
import { FormatTimeSlotPipe } from '../../pipes/format';
import { TimeSlot } from '../../types';

const DEFAULT_INTERVAL = 30;
const COLLAPSED_LANE_HEIGHT = 28;
const HEADER_HEIGHT = 30;
const MILLISECONDS_IN_A_MINUTE = 60_000;

const OVERSCAN_HEIGHT = 400;
const OVERSCAN_WIDTH = 600;
const MINIMUM_CHUNK_WIDTH = 240;
const CHUNK_MINUTES = 60;

export interface DayCalendarEventContext {
	$implicit: CalendarEvent;
	title: string;
	subTitle: string | undefined;
	class: string | undefined;
	color: string | undefined;
	metadata: CalendarEvent['metadata'];
	resourceId: string;
	collapsed: boolean;
}

export interface DayCalendarResourceContext {
	$implicit: CalendarResource;
	id: string;
	title: string;
	metadata: CalendarResource['metadata'];
	collapsed: boolean;
}

export interface DayCalendarAvailabilityContext {
	$implicit: AvailabilitySegment;
	resource: CalendarResource;
}

export interface DayCalendarResourceHeaderContext {
	/** The configured `resourceLabelText`. */
	$implicit: string;
}

export type LaneHeight = number | ((resource: CalendarResource) => number);

interface TimelineGeometry {
	width: number;
	pixelsPerMinute: number;
}

interface VisibleCard {
	key: string;
	event: CalendarEvent;
	label: string;
	left: number;
	top: number;
	width: number;
}

interface VisibleSegment {
	segment: AvailabilitySegment;
	left: number;
	width: number;
}

interface VisibleGroupRow {
	kind: 'group';
	key: string;
	row: GroupRow;
}

interface VisibleResourceRow {
	kind: 'resource';
	key: string;
	row: ResourceRow;
	collapsed: boolean;
	cards: VisibleCard[];
	segments: VisibleSegment[];
}

type VisibleRow = VisibleGroupRow | VisibleResourceRow;

@Component({
	selector: 'ngx-epochx-day-calendar',
	imports: [NgTemplateOutlet],
	templateUrl: './ngx-epochx-day-calendar.html',
	styleUrl: './ngx-epochx-day-calendar.css',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: {
		'[style.--epochx-background]': 'calendarSettings().design?.backgroundColor',
		'[style.--epochx-text]': 'calendarSettings().design?.textColor',
		'[style.--epochx-grid]': 'calendarSettings().design?.gridColor',
		'[style.--epochx-off-hours]': 'calendarSettings().design?.businessHourColor',
		'[style.--epochx-icon]': 'calendarSettings().design?.iconColor',
	},
})
export class NgxEpochxDayCalendar {
	private readonly zone = inject(NgZone);
	private readonly destroyRef = inject(DestroyRef);

	readonly date = input.required<Date>();
	readonly calendarSettings = input.required<CalendarSettings>();
	readonly resources = input.required<CalendarResource[]>();
	readonly events = input<CalendarEvent[]>([]);
	readonly resourceGroups = input<CalendarResourceGroup[]>([]);

	/** Height in px of one lane. Collapsed resources always use a compact lane. */
	readonly laneHeight = input<LaneHeight>(48);
	readonly availabilityHeight = input(18);
	readonly groupHeight = input(30);
	readonly resourceColumnWidth = input(200);
	/** Minimum px width of one label interval. The timeline stretches when the container is wider. */
	readonly slotLabelWidth = input(80);
	/** When false the cards are plain wrappers: not focusable, and `eventClicked` never emits. */
	readonly eventInteractive = input(true);

	readonly eventTemplate = input<TemplateRef<DayCalendarEventContext> | null>(null);
	readonly resourceTemplate = input<TemplateRef<DayCalendarResourceContext> | null>(null);
	readonly availabilityTemplate = input<TemplateRef<DayCalendarAvailabilityContext> | null>(null);
	readonly resourceHeaderTemplate = input<TemplateRef<DayCalendarResourceHeaderContext> | null>(null);

	readonly resourceGroupToggled = output<Record<string, boolean>>();
	readonly eventClicked = output<CalendarEventClicked>();

	readonly collapsedResources = signal<ReadonlySet<string>>(new Set());

	private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');

	/** Keeps what the user toggled when the host passes a new array with unchanged `expanded` flags. */
	private readonly collapsedGroups = linkedSignal<readonly CalendarResourceGroup[], ReadonlySet<string>>({
		source: this.resourceGroups,
		computation: (groups, previous) => {
			const previousFlags = new Map(previous?.source.map((group) => [group.id, group.expanded]));

			return new Set(
				groups
					.filter((group) =>
						previous && previousFlags.has(group.id) && previousFlags.get(group.id) === group.expanded
							? previous.value.has(group.id)
							: group.expanded === false,
					)
					.map((group) => group.id),
			);
		},
	});

	private readonly refreshCount = signal(0);
	private readonly now = signal(new Date());
	private readonly viewport = signal(
		{ width: 0, height: 0 },
		{ equal: (a, b) => a.width === b.width && a.height === b.height },
	);

	/** Scroll offsets as of the last change of the visible window, not the live ones. */
	private readonly windowTop = signal(0);
	private readonly windowLeft = signal(0);
	private hasScrolledInitially = false;

	private readonly timeslotInterval = computed(() => this.calendarSettings().timeslotInterval || DEFAULT_INTERVAL);
	private readonly labelInterval = computed(() => this.calendarSettings().timeslotLabelInterval || DEFAULT_INTERVAL);

	private readonly layout = computed(() => {
		this.refreshCount();
		const collapsed = this.collapsedResources();
		const laneHeight = this.laneHeight();

		return buildDayLayout({
			events: this.events(),
			resources: this.resources(),
			groups: this.resourceGroups(),
			date: this.date(),
			timezone: this.calendarSettings().timezone,
			laneHeight: (resource) => {
				if (collapsed.has(resource.id)) {
					return COLLAPSED_LANE_HEIGHT;
				}
				return typeof laneHeight === 'function' ? laneHeight(resource) : laneHeight;
			},
			availabilityHeight: this.availabilityHeight(),
			groupHeight: this.groupHeight(),
			collapsedGroupIds: this.collapsedGroups(),
			timeslotInterval: this.timeslotInterval(),
		});
	});

	/** Stable across layouts, so updated events reuse their DOM. Repeated ids get a counter. */
	private readonly cardKeys = computed(() => {
		const keys = new Map<PlacedEvent, string>();

		for (const row of this.layout().rows) {
			if (row.kind === 'group') {
				continue;
			}

			const occurrences = new Map<string, number>();
			for (const placed of row.placed) {
				const occurrence = occurrences.get(placed.event.id) ?? 0;
				occurrences.set(placed.event.id, occurrence + 1);
				keys.set(placed, `${placed.event.id}#${occurrence}`);
			}
		}

		return keys;
	});

	private readonly geometry = computed<TimelineGeometry>(() => {
		const minimumWidth = (MINUTES_IN_A_DAY / this.labelInterval()) * this.slotLabelWidth();
		const width = Math.max(minimumWidth, this.viewport().width - this.resourceColumnWidth());

		return { width, pixelsPerMinute: width / MINUTES_IN_A_DAY };
	});

	private readonly rowWindow = computed(() => this.rowWindowAt(this.windowTop()), { equal: isSameRowWindow });
	private readonly minuteWindow = computed(() => this.minuteWindowAt(this.windowLeft()), {
		equal: isSameMinuteWindow,
	});

	private readonly formatMinute = computed(() => createMinuteFormatter(this.calendarSettings().locale ?? 'en'));

	protected readonly headerHeight = HEADER_HEIGHT;
	protected readonly resourceLabelText = computed(() => this.calendarSettings().resourceLabelText ?? 'Resources');
	protected readonly canCollapse = computed(() => this.calendarSettings().enableResourceCollapse !== false);
	protected readonly timelineWidth = computed(() => this.geometry().width);
	protected readonly totalHeight = computed(() => this.layout().totalHeight);
	protected readonly slotWidth = computed(() => this.timeslotInterval() * this.geometry().pixelsPerMinute);
	protected readonly labelWidth = computed(() => this.labelInterval() * this.geometry().pixelsPerMinute);

	protected readonly timeLabels = computed(() => {
		const { startMinute, endMinute } = this.minuteWindow();
		const { pixelsPerMinute } = this.geometry();
		const interval = this.labelInterval();
		const format = this.formatMinute();
		const labels: { minute: number; text: string; left: number }[] = [];

		for (let minute = Math.floor(startMinute / interval) * interval; minute < endMinute; minute += interval) {
			labels.push({ minute, text: format(minute), left: minute * pixelsPerMinute });
		}

		return labels;
	});

	protected readonly offHours = computed(() => {
		const { pixelsPerMinute } = this.geometry();

		return findOffHours(this.calendarSettings(), this.date()).map(({ startMinute, endMinute }) => ({
			left: startMinute * pixelsPerMinute,
			width: (endMinute - startMinute) * pixelsPerMinute,
		}));
	});

	protected readonly nowOffset = computed(() => {
		const minute = minuteOfDay(this.now(), this.date(), this.calendarSettings().timezone);
		return minute === null ? null : minute * this.geometry().pixelsPerMinute;
	});

	protected readonly visibleRows = computed<VisibleRow[]>(() => {
		const { first, last } = this.rowWindow();
		const collapsed = this.collapsedResources();

		return this.layout()
			.rows.slice(first, last)
			.map((row): VisibleRow => {
				if (row.kind === 'group') {
					return { kind: 'group', key: `group:${row.group.id}`, row };
				}

				return {
					kind: 'resource',
					key: `resource:${row.resource.id}`,
					row,
					collapsed: collapsed.has(row.resource.id),
					cards: this.visibleCards(row),
					segments: this.visibleSegments(row),
				};
			});
	});

	constructor() {
		afterNextRender(() => {
			this.zone.runOutsideAngular(() => {
				this.watchViewport();
				this.watchScroll();
				this.watchClock();
			});
		});

		// A new layout or size can change what the current scroll position shows without a scroll event.
		afterRenderEffect(() => {
			this.layout();
			this.geometry();
			const isMeasured = this.viewport().width > 0;

			untracked(() => {
				if (isMeasured && !this.hasScrolledInitially) {
					this.jumpToCurrentTime();
				} else {
					this.syncWindow();
				}
			});
		});
	}

	toggleResource(resourceId: string): void {
		this.collapsedResources.update((collapsed) => toggled(collapsed, resourceId));
	}

	getResourceCollapsedStatus(resourceId: string): boolean {
		return this.collapsedResources().has(resourceId);
	}

	/** Rebuilds the calendar after inputs were changed in place. New references update by themselves. */
	refreshCalendar(): void {
		this.refreshCount.update((count) => count + 1);
	}

	/** @param offset px to add; negative values leave room to the left of the current time. */
	jumpToCurrentTime(offset = 0): void {
		const now = new Date();
		this.scrollToMinute(minuteOfDay(now, now, this.calendarSettings().timezone) ?? 0, offset);
	}

	scrollToTime(time: TimeSlot): void {
		this.scrollToMinute(parseMinute(time));
	}

	protected toggleGroup(group: CalendarResourceGroup): void {
		this.collapsedGroups.update((collapsed) => toggled(collapsed, group.id));
		this.resourceGroupToggled.emit({ [group.id]: !this.collapsedGroups().has(group.id) });
	}

	protected activate(event: CalendarEvent): void {
		if (this.eventInteractive()) {
			this.eventClicked.emit({ resourceId: event.resourceId, eventId: event.id, event });
		}
	}

	protected activateWithKeyboard(keyboardEvent: KeyboardEvent, event: CalendarEvent): void {
		const isActivationKey = keyboardEvent.key === 'Enter' || keyboardEvent.key === ' ';

		// Controls inside a template turn these keys into a click, which already bubbles to the card.
		if (!isActivationKey || keyboardEvent.target !== keyboardEvent.currentTarget || !this.eventInteractive()) {
			return;
		}

		keyboardEvent.preventDefault();
		if (!keyboardEvent.repeat) {
			this.activate(event);
		}
	}

	private visibleCards(row: ResourceRow): VisibleCard[] {
		const { pixelsPerMinute } = this.geometry();
		const keys = this.cardKeys();
		const format = this.formatMinute();

		return eventsInWindow(row, this.minuteWindow()).map((placed) => ({
			key: keys.get(placed) ?? placed.event.id,
			event: placed.event,
			label: `${placed.event.title}, ${format(placed.startMinute)}–${format(placed.endMinute)}`,
			left: placed.startMinute * pixelsPerMinute,
			top: row.availabilityHeight + placed.lane * row.laneHeight,
			width: (placed.endMinute - placed.startMinute) * pixelsPerMinute,
		}));
	}

	private visibleSegments(row: ResourceRow): VisibleSegment[] {
		const { pixelsPerMinute } = this.geometry();
		const { startMinute, endMinute } = this.minuteWindow();

		return row.availability
			.filter((segment) => segment.startMinute < endMinute && segment.endMinute > startMinute)
			.map((segment) => ({
				segment,
				left: segment.startMinute * pixelsPerMinute,
				width: (segment.endMinute - segment.startMinute) * pixelsPerMinute,
			}));
	}

	private rowWindowAt(top: number): RowWindow {
		const bottom = top + Math.max(0, this.viewport().height - HEADER_HEIGHT);
		return rowsInWindow(this.layout().rows, top - OVERSCAN_HEIGHT, bottom + OVERSCAN_HEIGHT, 0);
	}

	/** Snapped to whole chunks, so scrolling within a chunk changes nothing. */
	private minuteWindowAt(left: number): MinuteWindow {
		const { width, pixelsPerMinute } = this.geometry();
		const visibleWidth = Math.max(0, this.viewport().width - this.resourceColumnWidth());
		// The stored offset can exceed a timeline that just became narrower.
		const visibleLeft = Math.min(left, Math.max(0, width - visibleWidth));
		const chunk = CHUNK_MINUTES * Math.ceil(MINIMUM_CHUNK_WIDTH / (CHUNK_MINUTES * pixelsPerMinute));
		const overscan = OVERSCAN_WIDTH / pixelsPerMinute;
		const start = Math.floor((visibleLeft / pixelsPerMinute - overscan) / chunk) * chunk;
		const end = Math.ceil(((visibleLeft + visibleWidth) / pixelsPerMinute + overscan) / chunk) * chunk;

		return { startMinute: Math.max(0, start), endMinute: Math.min(MINUTES_IN_A_DAY, end) };
	}

	private syncWindow(): void {
		const { scrollTop, scrollLeft } = this.scroller().nativeElement;

		if (!isSameRowWindow(this.rowWindowAt(scrollTop), this.rowWindow())) {
			this.windowTop.set(scrollTop);
		}
		if (!isSameMinuteWindow(this.minuteWindowAt(scrollLeft), this.minuteWindow())) {
			this.windowLeft.set(scrollLeft);
		}
	}

	private scrollToMinute(minute: number, offset = 0): void {
		this.hasScrolledInitially = true;
		this.scroller().nativeElement.scrollLeft = Math.max(0, minute * this.geometry().pixelsPerMinute + offset);
		this.syncWindow();
	}

	private watchViewport(): void {
		const element = this.scroller().nativeElement;
		const measure = () => this.viewport.set({ width: element.clientWidth, height: element.clientHeight });
		const observer = new ResizeObserver(measure);

		measure();
		observer.observe(element);
		this.destroyRef.onDestroy(() => observer.disconnect());
	}

	private watchScroll(): void {
		const element = this.scroller().nativeElement;
		let frame: number | null = null;

		const onScroll = () => {
			frame ??= requestAnimationFrame(() => {
				frame = null;
				this.syncWindow();
			});
		};

		element.addEventListener('scroll', onScroll, { passive: true });
		this.destroyRef.onDestroy(() => {
			element.removeEventListener('scroll', onScroll);
			if (frame !== null) {
				cancelAnimationFrame(frame);
			}
		});
	}

	private watchClock(): void {
		let timer: ReturnType<typeof setTimeout>;

		const scheduleNextMinute = () => {
			timer = setTimeout(
				() => {
					this.now.set(new Date());
					scheduleNextMinute();
				},
				MILLISECONDS_IN_A_MINUTE - (Date.now() % MILLISECONDS_IN_A_MINUTE),
			);
		};

		scheduleNextMinute();
		this.destroyRef.onDestroy(() => clearTimeout(timer));
	}
}

function isSameRowWindow(a: RowWindow, b: RowWindow): boolean {
	return a.first === b.first && a.last === b.last;
}

function isSameMinuteWindow(a: MinuteWindow, b: MinuteWindow): boolean {
	return a.startMinute === b.startMinute && a.endMinute === b.endMinute;
}

function toggled(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
	const next = new Set(ids);

	if (!next.delete(id)) {
		next.add(id);
	}

	return next;
}

function parseMinute(time: string): number {
	const [hour, minute] = time.split(':').map(Number);
	return hour * 60 + minute;
}

/** Remembers its results: every visible card needs two of at most 1440 possible texts. */
function createMinuteFormatter(locale: string): (minute: number) => string {
	const pipe = new FormatTimeSlotPipe();
	const texts = new Map<number, string>();

	return (minute) => {
		let text = texts.get(minute);

		if (text === undefined) {
			const hours = String(Math.floor(minute / 60) % 24).padStart(2, '0');
			const minutes = String(Math.floor(minute % 60)).padStart(2, '0');
			text = pipe.transform(`${hours}:${minutes}`, locale);
			texts.set(minute, text);
		}

		return text;
	};
}

/** Days without configured hours are not shaded. */
function findOffHours(settings: CalendarSettings, date: Date): MinuteWindow[] {
	const zoned = DateTime.fromJSDate(date).setZone(settings.timezone);
	const day = zoned.isValid ? zoned : DateTime.fromJSDate(date);
	const hours = settings.businessHours?.[day.setLocale('en').toFormat('ccc').toLowerCase()];

	if (!hours?.startTime || !hours.endTime) {
		return [];
	}

	const open = parseMinute(hours.startTime);
	const close = parseMinute(hours.endTime);

	// Closing after midnight leaves a single gap between closing and opening.
	const closed =
		close <= open
			? [{ startMinute: close, endMinute: open }]
			: [
					{ startMinute: 0, endMinute: open },
					{ startMinute: close, endMinute: MINUTES_IN_A_DAY },
				];

	return closed.filter(({ startMinute, endMinute }) => endMinute > startMinute);
}
