import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	NgZone,
	TemplateRef,
	afterNextRender,
	afterRenderEffect,
	computed,
	inject,
	input,
	model,
	output,
	signal,
	viewChild,
	viewChildren,
} from '@angular/core';
import { CalendarEvent, CalendarEventClicked, CalendarResource, CalendarSettings } from '../../interfaces/calendar';
import { MINUTES_IN_A_DAY, ResourceRow } from '../../layout/contract';
import { buildDayLayout, minuteOfDay } from '../../layout/day-layout';
import { DisplayCard, assignDisplayColumns } from './display-columns';

const DEFAULT_TIMESLOT_INTERVAL = 30;
const DEFAULT_LABEL_INTERVAL = 60;
const MINIMUM_LABEL_SPACING = 20;
const GUTTER_WIDTH = 48;
const AVAILABILITY_WIDTH = 28;
const MINIMUM_COLUMN_WIDTH = 96;

/** Used until the scroller has been measured. */
const FALLBACK_VIEWPORT = { width: 320, height: 640 };

/** The rendered window only moves when scrolling crosses a multiple of this. */
const SCROLL_STEP = 200;
const VERTICAL_OVERSCAN = 300;
const HORIZONTAL_OVERSCAN = 100;
const SCROLL_LEAD = 12;

const SWIPE_DISTANCE = 50;
const SWIPE_DOMINANCE = 1.5;
/** Some browsers still send a click after a swipe. */
const SWIPE_CLICK_GRACE = 400;

const MILLISECONDS_IN_A_MINUTE = 60_000;

interface CardView {
	event: CalendarEvent;
	timeLabel: string;
	ariaLabel: string;
	context: object;
	left: number;
	top: number;
	width: number;
	height: number;
}

interface SwipeStart {
	pointerId: number;
	x: number;
	y: number;
}

@Component({
	selector: 'ngx-epochx-mobile-day-calendar',
	imports: [NgTemplateOutlet],
	templateUrl: './ngx-epochx-mobile-day-calendar.html',
	styleUrl: './ngx-epochx-mobile-day-calendar.css',
	changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NgxEpochxMobileDayCalendar {
	private readonly zone = inject(NgZone);
	private readonly destroyRef = inject(DestroyRef);

	readonly date = input.required<Date>();
	readonly calendarSettings = input.required<CalendarSettings>();
	readonly resources = input.required<CalendarResource[]>();
	readonly events = input<CalendarEvent[]>([]);
	readonly eventTemplate = input<TemplateRef<unknown> | null>(null);
	readonly resourceTemplate = input<TemplateRef<unknown> | null>(null);
	readonly availabilityTemplate = input<TemplateRef<unknown> | null>(null);
	/** Pixels per hour. */
	readonly hourHeight = input(96);
	readonly minCardHeight = input(40);
	readonly previousLabel = input('Previous');
	readonly nextLabel = input('Next');
	readonly emptyLabel = input('No bookings');

	readonly selectedResourceId = model<string | null>(null);

	readonly eventClicked = output<CalendarEventClicked>();

	private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
	private readonly chipStrip = viewChild.required<ElementRef<HTMLElement>>('chipStrip');
	private readonly chipButtons = viewChildren<ElementRef<HTMLElement>>('chipButton');

	private readonly viewportWidth = signal(FALLBACK_VIEWPORT.width);
	private readonly viewportHeight = signal(FALLBACK_VIEWPORT.height);
	private readonly verticalStep = signal(0);
	private readonly horizontalStep = signal(0);
	private readonly now = signal(new Date());

	private frame = 0;
	private minuteTimer: ReturnType<typeof setTimeout> | undefined;
	private hasScrollPosition = false;
	private swipeStart: SwipeStart | null = null;
	private swipedAt = -Infinity;

	private readonly dayTime = computed(() => this.date().getTime());
	private readonly timezone = computed(() => this.calendarSettings().timezone);
	private readonly timeslotInterval = computed(() =>
		positiveOr(this.calendarSettings().timeslotInterval, DEFAULT_TIMESLOT_INTERVAL),
	);
	private readonly pixelsPerMinute = computed(() => this.hourHeight() / 60);

	/** Every resource goes through the engine in one pass, which also gives the chip counts. */
	private readonly rowsByResource = computed(() => {
		const { rows } = buildDayLayout({
			events: this.events(),
			resources: this.resources(),
			groups: [],
			date: new Date(this.dayTime()),
			timezone: this.timezone(),
			laneHeight: () => 1,
			availabilityHeight: 1,
			groupHeight: 0,
			collapsedGroupIds: new Set(),
			timeslotInterval: this.timeslotInterval(),
		});

		return new Map(
			rows
				.filter((row): row is ResourceRow => row.kind === 'resource')
				.map((row) => [row.resource.id, row] as const),
		);
	});

	protected readonly chips = computed(() =>
		this.resources().map((resource) => ({
			resource,
			count: this.rowsByResource().get(resource.id)?.placed.length ?? 0,
			context: {
				$implicit: resource,
				id: resource.id,
				title: resource.title,
				metadata: resource.metadata,
				collapsed: false,
			},
		})),
	);

	private readonly activeIndex = computed(() => {
		const selectedId = this.selectedResourceId();

		return Math.max(0, this.resources().findIndex((resource) => resource.id === selectedId));
	});
	protected readonly activeResource = computed((): CalendarResource | undefined => this.resources()[this.activeIndex()]);
	protected readonly activeId = computed(() => this.activeResource()?.id);
	protected readonly hasPrevious = computed(() => this.activeIndex() > 0);
	protected readonly hasNext = computed(() => this.activeIndex() < this.resources().length - 1);

	private readonly activeRow = computed(() => this.rowsByResource().get(this.activeId() ?? ''));
	protected readonly isEmpty = computed(() => this.activeRow()?.placed.length === 0);

	protected readonly availability = computed(() => {
		const row = this.activeRow();

		return (row?.availability ?? []).map((segment) => ({
			segment,
			top: segment.startMinute * this.pixelsPerMinute(),
			height: (segment.endMinute - segment.startMinute) * this.pixelsPerMinute(),
			context: { $implicit: segment, resource: row?.resource },
		}));
	});

	protected readonly gutterWidth = GUTTER_WIDTH;
	protected readonly availabilityWidth = computed(() => (this.availability().length > 0 ? AVAILABILITY_WIDTH : 0));

	private readonly laneViewportWidth = computed(() =>
		Math.max(MINIMUM_COLUMN_WIDTH, this.viewportWidth() - GUTTER_WIDTH - this.availabilityWidth()),
	);

	private readonly displayCards = computed(() =>
		assignDisplayColumns(this.activeRow()?.placed ?? [], this.minCardHeight() / this.pixelsPerMinute()),
	);

	private readonly cards = computed(() =>
		this.displayCards().map((card) => toCardView(card, this.pixelsPerMinute(), this.laneViewportWidth())),
	);

	protected readonly lanesWidth = computed(() =>
		this.displayCards().reduce(
			(widest, card) => Math.max(widest, card.columnCount * MINIMUM_COLUMN_WIDTH),
			this.laneViewportWidth(),
		),
	);
	protected readonly scrollsSideways = computed(() => this.lanesWidth() > this.laneViewportWidth());

	protected readonly visibleCards = computed(() => {
		const top = this.verticalStep() * SCROLL_STEP - VERTICAL_OVERSCAN;
		const bottom = (this.verticalStep() + 1) * SCROLL_STEP + this.viewportHeight() + VERTICAL_OVERSCAN;
		const left = this.horizontalStep() * SCROLL_STEP - HORIZONTAL_OVERSCAN;
		const right = (this.horizontalStep() + 1) * SCROLL_STEP + this.laneViewportWidth() + HORIZONTAL_OVERSCAN;

		return this.cards().filter(
			(card) =>
				card.top < bottom && card.top + card.height > top && card.left < right && card.left + card.width > left,
		);
	});

	protected readonly dayHeight = computed(() => MINUTES_IN_A_DAY * this.pixelsPerMinute());
	protected readonly timeslotHeight = computed(() => this.timeslotInterval() * this.pixelsPerMinute());

	protected readonly timeLabels = computed(() => {
		const interval = positiveOr(this.calendarSettings().timeslotLabelInterval, DEFAULT_LABEL_INTERVAL);
		const intervalHeight = interval * this.pixelsPerMinute();
		const step = interval * Math.max(1, Math.ceil(MINIMUM_LABEL_SPACING / intervalHeight));

		return Array.from({ length: Math.ceil(MINUTES_IN_A_DAY / step) }, (_, index) => ({
			text: formatMinute(index * step),
			top: index * step * this.pixelsPerMinute(),
		}));
	});

	private readonly nowMinute = computed(() => minuteOfDay(this.now(), new Date(this.dayTime()), this.timezone()));
	protected readonly nowTop = computed(() => {
		const minute = this.nowMinute();

		return minute === null ? null : minute * this.pixelsPerMinute();
	});

	constructor() {
		afterNextRender(() => this.zone.runOutsideAngular(() => this.connect()));

		afterRenderEffect(() => {
			this.activeId();
			this.scroller().nativeElement.scrollLeft = 0;
		});

		afterRenderEffect(() => {
			const chip = this.chipButtons()[this.activeIndex()]?.nativeElement;

			if (chip) {
				const strip = this.chipStrip().nativeElement;
				strip.scrollLeft = chip.offsetLeft - (strip.clientWidth - chip.offsetWidth) / 2;
			}
		});
	}

	/** Puts a time ('HH:mm') at the top of the day area. */
	scrollToTime(time: string): void {
		const [hour, minute] = time.split(':').map(Number);
		const minutes = hour * 60 + minute;

		if (Number.isFinite(minutes)) {
			this.scrollTo(minutes * this.pixelsPerMinute() - SCROLL_LEAD);
		}
	}

	/** Does nothing when another day than today is shown. */
	jumpToCurrentTime(): void {
		const top = this.nowTop();

		if (top !== null) {
			this.scrollTo(top - this.viewportHeight() / 3);
		}
	}

	protected select(resourceId: string): void {
		this.selectedResourceId.set(resourceId);
	}

	protected step(offset: -1 | 1): void {
		const resource = this.resources()[this.activeIndex() + offset];

		if (resource) {
			this.select(resource.id);
		}
	}

	protected openEvent(event: CalendarEvent): void {
		this.eventClicked.emit({ resourceId: event.resourceId, eventId: event.id, event });
	}

	/** Keys pressed on a control inside a custom card belong to that control. */
	protected onCardKeydown(keyboardEvent: Event, event: CalendarEvent): void {
		if (keyboardEvent.target !== keyboardEvent.currentTarget) {
			return;
		}

		keyboardEvent.preventDefault();

		if (!(keyboardEvent instanceof KeyboardEvent && keyboardEvent.repeat)) {
			this.openEvent(event);
		}
	}

	private connect(): void {
		const element = this.scroller().nativeElement;
		const listeners = new AbortController();
		const options = { passive: true, signal: listeners.signal };
		const resizeObserver = new ResizeObserver(() => this.measure());

		element.addEventListener('scroll', () => this.scheduleScrollSync(), options);
		element.addEventListener('pointerdown', (event) => this.startSwipe(event), options);
		element.addEventListener('pointerup', (event) => this.endSwipe(event), options);
		element.addEventListener('pointercancel', () => (this.swipeStart = null), options);
		element.addEventListener('click', (event) => this.blockClickAfterSwipe(event), {
			capture: true,
			signal: listeners.signal,
		});
		resizeObserver.observe(element);
		this.measure();
		this.scheduleMinuteTick();

		this.destroyRef.onDestroy(() => {
			listeners.abort();
			resizeObserver.disconnect();
			cancelAnimationFrame(this.frame);
			clearTimeout(this.minuteTimer);
		});
	}

	private measure(): void {
		const { clientWidth, clientHeight } = this.scroller().nativeElement;

		// Zero while hidden, e.g. when the desktop calendar is shown instead.
		if (clientWidth === 0 || clientHeight === 0) {
			return;
		}

		this.viewportWidth.set(clientWidth);
		this.viewportHeight.set(clientHeight);

		if (!this.hasScrollPosition) {
			this.hasScrollPosition = true;
			this.jumpToCurrentTime();
		}

		this.syncScroll();
	}

	private scrollTo(top: number): void {
		this.hasScrollPosition = true;
		this.scroller().nativeElement.scrollTop = Math.max(0, top);
		this.syncScroll();
	}

	private scheduleScrollSync(): void {
		if (this.frame === 0) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.syncScroll();
			});
		}
	}

	private syncScroll(): void {
		const { scrollTop, scrollLeft } = this.scroller().nativeElement;
		this.verticalStep.set(Math.floor(scrollTop / SCROLL_STEP));
		this.horizontalStep.set(Math.floor(scrollLeft / SCROLL_STEP));
	}

	private scheduleMinuteTick(): void {
		const untilNextMinute = MILLISECONDS_IN_A_MINUTE - (Date.now() % MILLISECONDS_IN_A_MINUTE);

		this.minuteTimer = setTimeout(() => {
			this.now.set(new Date());
			this.scheduleMinuteTick();
		}, untilNextMinute);
	}

	private startSwipe(event: PointerEvent): void {
		this.swipedAt = -Infinity;
		// A second finger means pinching; a mouse drag is usually text selection.
		const canSwipe = event.isPrimary && event.pointerType !== 'mouse' && !this.scrollsSideways();
		this.swipeStart = canSwipe ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY } : null;
	}

	private endSwipe(event: PointerEvent): void {
		const start = this.swipeStart;
		this.swipeStart = null;

		if (!start || start.pointerId !== event.pointerId) {
			return;
		}

		const horizontal = event.clientX - start.x;
		const vertical = event.clientY - start.y;

		if (Math.abs(horizontal) > SWIPE_DISTANCE && Math.abs(horizontal) > Math.abs(vertical) * SWIPE_DOMINANCE) {
			this.swipedAt = event.timeStamp;
			this.zone.run(() => this.step(horizontal < 0 ? 1 : -1));
		}
	}

	private blockClickAfterSwipe(event: MouseEvent): void {
		if (event.timeStamp - this.swipedAt < SWIPE_CLICK_GRACE) {
			event.preventDefault();
			event.stopPropagation();
		}
	}
}

function toCardView(card: DisplayCard, pixelsPerMinute: number, viewportWidth: number): CardView {
	const { event, startMinute, endMinute } = card.placed;
	const width = Math.max(MINIMUM_COLUMN_WIDTH, viewportWidth / card.columnCount);
	const timeLabel = `${formatMinute(startMinute)}–${formatMinute(endMinute)}`;

	return {
		event,
		timeLabel,
		ariaLabel: `${event.title}, ${timeLabel}`,
		context: {
			$implicit: event,
			title: event.title,
			subTitle: event.subTitle,
			class: event.class,
			color: event.color,
			metadata: event.metadata,
			resourceId: event.resourceId,
			collapsed: false,
		},
		left: card.column * width,
		top: card.displayStart * pixelsPerMinute,
		width,
		height: (card.displayEnd - card.displayStart) * pixelsPerMinute,
	};
}

function formatMinute(minuteOfTheDay: number): string {
	const hour = Math.floor(minuteOfTheDay / 60) % 24;
	const minute = Math.floor(minuteOfTheDay % 60);

	return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function positiveOr(value: number | undefined, fallback: number): number {
	return value !== undefined && value > 0 ? value : fallback;
}
