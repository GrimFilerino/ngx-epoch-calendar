/*
MIT License
Copyright (c) 2026 Grimfilerino 
*/

import { NgTemplateOutlet } from '@angular/common';
import {
	afterNextRender,
	afterRenderEffect,
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	computed,
	DestroyRef,
	effect,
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
	LayoutRow,
	MinuteWindow,
	MINUTES_IN_A_DAY,
	PlacedEvent,
	ResourceRow,
} from '../../layout/contract';
import { buildDayLayout, eventsInWindow, minuteOfDay, rowsInWindow } from '../../layout/day-layout';
import { createTimeFormatter } from '../../pipes/format';
import { TimeSlot } from '../../types';

const DEFAULT_INTERVAL = 30;
const COLLAPSED_LANE_HEIGHT = 28;
const HEADER_HEIGHT = 30;
const MILLISECONDS_IN_A_MINUTE = 60_000;

const OVERSCAN_HEIGHT = 300;
const OVERSCAN_WIDTH = 240;
const MINIMUM_CHUNK_WIDTH = 240;
const LANE_CHUNK_HEIGHT = 96;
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

/** Rows [firstRow, endRow). The lane bounds cut the first and last of them, which can be very tall. */
interface VerticalWindow {
	firstRow: number;
	endRow: number;
	firstLane: number;
	endLane: number;
}

interface ScrollTarget {
	/** Read when it is applied, which can be long after the request. */
	minute: () => number;
	offset: number;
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
		'[style.--epochx-background]': 'settings().design?.backgroundColor',
		'[style.--epochx-text]': 'settings().design?.textColor',
		'[style.--epochx-grid]': 'settings().design?.gridColor',
		'[style.--epochx-off-hours]': 'settings().design?.businessHourColor',
		'[style.--epochx-icon]': 'settings().design?.iconColor',
	},
})
export class NgxEpochxDayCalendar {
	private readonly zone = inject(NgZone);
	private readonly destroyRef = inject(DestroyRef);
	private readonly changeDetector = inject(ChangeDetectorRef);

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

	private readonly refreshCount = signal(0);

	/** Copies, so that changes made in place reach everything derived from them after a refresh. */
	protected readonly settings = computed<CalendarSettings>(() => {
		this.refreshCount();
		return { ...this.calendarSettings() };
	});
	private readonly day = computed(() => {
		this.refreshCount();
		return new Date(this.date());
	});

	/** Keeps what the user toggled as long as a group's `expanded` flag stays the same. */
	private readonly collapsedGroups = linkedSignal<ReadonlyMap<string, boolean | undefined>, ReadonlySet<string>>({
		source: () => {
			this.refreshCount();
			return new Map(this.resourceGroups().map((group) => [group.id, group.expanded]));
		},
		computation: (expandedById, previous) => {
			const isCollapsed = ([id, expanded]: [string, boolean | undefined]): boolean =>
				previous?.source.has(id) && previous.source.get(id) === expanded
					? previous.value.has(id)
					: expanded === false;

			return new Set([...expandedById].filter(isCollapsed).map(([id]) => id));
		},
	});

	private readonly now = signal(new Date());
	private readonly viewport = signal(
		{ width: 0, height: 0 },
		{ equal: (a, b) => a.width === b.width && a.height === b.height },
	);

	/** Scroll offsets as of the last change of the visible window, not the live ones. */
	private readonly windowTop = signal(0);
	private readonly windowLeft = signal(0);
	/** Waits for the first moment the calendar has a size, starting with the jump to the current time. */
	private pendingScroll: ScrollTarget | null = { minute: () => this.currentMinute(), offset: 0 };

	private focusRoot: Document | ShadowRoot | null = null;
	private focusBeforeRender: HTMLElement | null = null;

	private readonly timeslotInterval = computed(() => validInterval(this.settings().timeslotInterval));
	private readonly labelInterval = computed(() => validInterval(this.settings().timeslotLabelInterval));

	private readonly layout = computed(() => {
		this.refreshCount();
		const collapsed = this.collapsedResources();
		const laneHeight = this.laneHeight();

		return buildDayLayout({
			events: this.events(),
			resources: this.resources(),
			groups: this.resourceGroups(),
			date: this.day(),
			timezone: this.settings().timezone,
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

	private readonly verticalWindow = computed(() => this.verticalWindowAt(this.windowTop()), {
		equal: isSameVerticalWindow,
	});
	private readonly minuteWindow = computed(() => this.minuteWindowAt(this.windowLeft()), {
		equal: isSameMinuteWindow,
	});

	private readonly formatTime = computed(() => createTimeFormatter(this.settings().locale));
	private readonly formatLabel = computed(() => createTimeFormatter(this.settings().locale, this.labelInterval()));

	protected readonly headerHeight = HEADER_HEIGHT;
	protected readonly resourceLabelText = computed(() => this.settings().resourceLabelText ?? 'Resources');
	protected readonly canCollapse = computed(() => this.settings().enableResourceCollapse !== false);
	protected readonly timelineWidth = computed(() => this.geometry().width);
	protected readonly totalHeight = computed(() => this.layout().totalHeight);
	protected readonly slotWidth = computed(() => this.timeslotInterval() * this.geometry().pixelsPerMinute);
	protected readonly labelWidth = computed(() => this.labelInterval() * this.geometry().pixelsPerMinute);

	protected readonly timeLabels = computed(() => {
		const { startMinute, endMinute } = this.minuteWindow();
		const { pixelsPerMinute } = this.geometry();
		const interval = this.labelInterval();
		const format = this.formatLabel();
		const labels: { minute: number; text: string; left: number }[] = [];

		for (let minute = Math.floor(startMinute / interval) * interval; minute < endMinute; minute += interval) {
			labels.push({ minute, text: format(minute), left: minute * pixelsPerMinute });
		}

		return labels;
	});

	protected readonly offHours = computed(() => {
		const { pixelsPerMinute } = this.geometry();

		return findOffHours(this.settings(), this.day()).map(({ startMinute, endMinute }) => ({
			left: startMinute * pixelsPerMinute,
			width: (endMinute - startMinute) * pixelsPerMinute,
		}));
	});

	protected readonly nowOffset = computed(() => {
		const minute = minuteOfDay(this.now(), this.day(), this.settings().timezone);
		return minute === null ? null : minute * this.geometry().pixelsPerMinute;
	});

	protected readonly visibleRows = computed<VisibleRow[]>(() => {
		const { firstRow, endRow, firstLane, endLane } = this.verticalWindow();
		const collapsed = this.collapsedResources();

		return this.layout()
			.rows.slice(firstRow, endRow)
			.map((row, index, rows): VisibleRow => {
				if (row.kind === 'group') {
					return { kind: 'group', key: `group:${row.group.id}`, row };
				}

				return {
					kind: 'resource',
					key: `resource:${row.resource.id}`,
					row,
					collapsed: collapsed.has(row.resource.id),
					cards: this.visibleCards(
						row,
						index === 0 ? firstLane : 0,
						index === rows.length - 1 ? endLane : row.laneCount,
					),
					segments: this.visibleSegments(row),
				};
			});
	});

	constructor() {
		afterNextRender(() => {
			const root = this.scroller().nativeElement.getRootNode();
			this.focusRoot = root instanceof ShadowRoot ? root : document;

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
				if (isMeasured && this.pendingScroll) {
					this.scrollTo(this.pendingScroll);
				}
				this.syncWindow();
			});
		});

		// Effects run before the template updates, so this still sees what is about to be removed or moved.
		effect(() => {
			this.visibleRows();
			untracked(() => this.rememberFocus());
		});
		afterRenderEffect(() => {
			this.visibleRows();
			untracked(() => this.restoreFocus());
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
		this.now.set(new Date());
	}

	/** @param offset px to add; negative values leave room to the left of the current time. */
	jumpToCurrentTime(offset = 0): void {
		this.scrollTo({ minute: () => this.currentMinute(), offset });
	}

	scrollToTime(time: TimeSlot): void {
		const minute = parseMinute(time);
		this.scrollTo({ minute: () => minute, offset: 0 });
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

	private visibleCards(row: ResourceRow, firstLane: number, endLane: number): VisibleCard[] {
		const { pixelsPerMinute } = this.geometry();
		const keys = this.cardKeys();
		const format = this.formatTime();

		return eventsInWindow(row, this.minuteWindow())
			.filter(({ lane }) => lane >= firstLane && lane < endLane)
			.map((placed) => ({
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

	private verticalWindowAt(scrollTop: number): VerticalWindow {
		const { rows } = this.layout();
		const top = scrollTop - OVERSCAN_HEIGHT;
		const bottom = scrollTop + Math.max(0, this.viewport().height - HEADER_HEIGHT) + OVERSCAN_HEIGHT;
		const { first, last } = rowsInWindow(rows, top, bottom, 0);

		if (first === last) {
			return { firstRow: first, endRow: last, firstLane: 0, endLane: 0 };
		}

		return {
			firstRow: first,
			endRow: last,
			firstLane: lanesInWindow(rows[first], top, bottom).firstLane,
			endLane: lanesInWindow(rows[last - 1], top, bottom).endLane,
		};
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

	/** @returns whether other rows, lanes or times have to be rendered. */
	private syncWindow(): boolean {
		const { scrollTop, scrollLeft } = this.scroller().nativeElement;
		const isTopChanged = !isSameVerticalWindow(this.verticalWindowAt(scrollTop), this.verticalWindow());
		const isLeftChanged = !isSameMinuteWindow(this.minuteWindowAt(scrollLeft), this.minuteWindow());

		if (isTopChanged) {
			this.windowTop.set(scrollTop);
		}
		if (isLeftChanged) {
			this.windowLeft.set(scrollLeft);
		}

		return isTopChanged || isLeftChanged;
	}

	/**
	 * Angular's own render would come after this frame is painted, showing blank rows on fast scrolls.
	 * Only this component is checked; ticking the application would check the host's views as well.
	 */
	private renderInThisFrame(): void {
		this.rememberFocus();
		this.changeDetector.detectChanges();
		this.restoreFocus();
	}

	private rememberFocus(): void {
		const scroller = this.scroller().nativeElement;
		const active = this.focusRoot?.activeElement;

		this.focusBeforeRender =
			active instanceof HTMLElement && active !== scroller && scroller.contains(active) ? active : null;
	}

	/** Without focus inside the calendar the arrow keys would stop scrolling it. */
	private restoreFocus(): void {
		const element = this.focusBeforeRender;
		const active = this.focusRoot?.activeElement;
		this.focusBeforeRender = null;

		if (element && (!active || active === document.body)) {
			(element.isConnected ? element : this.scroller().nativeElement).focus({ preventScroll: true });
		}
	}

	private currentMinute(): number {
		const now = new Date();
		return minuteOfDay(now, now, this.settings().timezone) ?? 0;
	}

	private scrollTo(target: ScrollTarget): void {
		const element = this.scroller().nativeElement;

		// A hidden element cannot scroll, and before the first measurement the final width is unknown.
		if (this.viewport().width === 0 || element.clientWidth === 0) {
			this.pendingScroll = target;
			return;
		}

		this.pendingScroll = null;
		element.scrollLeft = Math.max(0, target.minute() * this.geometry().pixelsPerMinute + target.offset);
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
				if (this.syncWindow()) {
					this.renderInThisFrame();
				}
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

function validInterval(minutes: number | undefined): number {
	return minutes !== undefined && Number.isFinite(minutes) && minutes >= 1 ? minutes : DEFAULT_INTERVAL;
}

/** Snapped to chunks of lanes, so scrolling inside a tall row does not render on every lane. */
function lanesInWindow(row: LayoutRow, top: number, bottom: number): { firstLane: number; endLane: number } {
	if (row.kind === 'group') {
		return { firstLane: 0, endLane: 0 };
	}

	const lanesTop = row.top + row.availabilityHeight;
	const chunk = Math.max(1, Math.floor(LANE_CHUNK_HEIGHT / row.laneHeight));
	const chunkHeight = chunk * row.laneHeight;

	return {
		firstLane: Math.max(0, Math.floor((top - lanesTop) / chunkHeight) * chunk),
		endLane: Math.min(row.laneCount, Math.ceil((bottom - lanesTop) / chunkHeight) * chunk),
	};
}

function isSameVerticalWindow(a: VerticalWindow, b: VerticalWindow): boolean {
	return (
		a.firstRow === b.firstRow && a.endRow === b.endRow && a.firstLane === b.firstLane && a.endLane === b.endLane
	);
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
