import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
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
	untracked,
	viewChild,
	viewChildren,
} from '@angular/core';
import { CalendarEvent, CalendarEventClicked, CalendarResource, CalendarSettings } from '../../interfaces/calendar';
import { MINUTES_IN_A_DAY, ResourceRow } from '../../layout/contract';
import { buildDayLayout, minuteOfDay } from '../../layout/day-layout';
import { createTimeFormatter } from '../../pipes/format';
import { DisplayCard, assignDisplayColumns } from './display-columns';

const DEFAULT_TIMESLOT_INTERVAL = 30;
const DEFAULT_LABEL_INTERVAL = 60;
const MINIMUM_LABEL_SPACING = 20;
const GUTTER_WIDTH = 56;
const AVAILABILITY_WIDTH = 28;
const MINIMUM_COLUMN_WIDTH = 96;

/** Used until the scroller has been measured. */
const FALLBACK_VIEWPORT = { width: 320, height: 640 };

/** The rendered window only moves when scrolling crosses a multiple of this. */
const SCROLL_STEP = 200;
const VERTICAL_OVERSCAN = 300;
const HORIZONTAL_OVERSCAN = 100;
const SCROLL_LEAD = 12;
/** Where a day without bookings opens. */
const DEFAULT_START_MINUTE = 8 * 60;

const SWIPE_DISTANCE = 50;
const SWIPE_DOMINANCE = 1.5;
/** A touch that scrolled the day further than this was not a swipe. */
const SWIPE_SCROLL_TOLERANCE = 10;
/** Some browsers still send a click after a swipe. */
const SWIPE_CLICK_GRACE = 400;

const MILLISECONDS_IN_A_MINUTE = 60_000;

interface CardView {
	key: string;
	event: CalendarEvent;
	timeLabel: string;
	ariaLabel: string;
	context: object;
	left: number;
	top: number;
	width: number;
	height: number;
	/** Part of a cluster that needs sideways scrolling. */
	isWide: boolean;
}

interface SwipeStart {
	x: number;
	y: number;
	scrollTop: number;
	canGoToPrevious: boolean;
	canGoToNext: boolean;
}

@Component({
	selector: 'ngx-epochx-mobile-day-calendar',
	imports: [NgTemplateOutlet],
	templateUrl: './ngx-epochx-mobile-day-calendar.html',
	styleUrl: './ngx-epochx-mobile-day-calendar.css',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: {
		'[style.--epochx-background]': 'calendarSettings().design?.backgroundColor',
		'[style.--epochx-text]': 'calendarSettings().design?.textColor',
		'[style.--epochx-grid]': 'calendarSettings().design?.gridColor',
		'[style.--epochx-icon]': 'calendarSettings().design?.iconColor',
	},
})
export class NgxEpochxMobileDayCalendar {
	private readonly zone = inject(NgZone);
	private readonly destroyRef = inject(DestroyRef);
	private readonly changeDetector = inject(ChangeDetectorRef);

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

	private readonly isVisible = signal(false);
	private readonly viewportWidth = signal(FALLBACK_VIEWPORT.width);
	private readonly viewportHeight = signal(FALLBACK_VIEWPORT.height);
	private readonly verticalStep = signal(0);
	private readonly horizontalStep = signal(0);
	private readonly now = signal(new Date());
	/** Kept rendered outside the window, so keyboard scrolling does not lose its place. */
	protected readonly focusedCardKey = signal<string | null>(null);
	/** False hands horizontal touches to the swipe instead of the browser. */
	protected readonly pansSideways = signal(false);

	private frame = 0;
	private minuteTimer: ReturnType<typeof setTimeout> | undefined;
	private isHostScrolled = false;
	private pendingScroll: (() => void) | null = null;
	private positionedDate: Date | null = null;
	/** Where an empty day was opened; bookings that load later may still move it. */
	private provisionalTop: number | null = null;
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

	private readonly formatMinute = computed(() => createTimeFormatter(this.calendarSettings().locale));

	private readonly cards = computed(() => {
		const occurrences = new Map<string, number>();

		return this.displayCards().map((card): CardView => {
			const { id } = card.placed.event;
			const occurrence = occurrences.get(id) ?? 0;
			occurrences.set(id, occurrence + 1);

			return {
				...toCardView(card, this.formatMinute()),
				...placeCard(card, this.pixelsPerMinute(), this.laneViewportWidth()),
				key: `${id}#${occurrence}`,
			};
		});
	});

	private readonly firstBookingTop = computed(() => {
		const cards = this.displayCards();
		const first = cards.find((card) => !card.placed.continuesBefore) ?? cards[0];

		return first ? first.displayStart * this.pixelsPerMinute() : null;
	});

	protected readonly lanesWidth = computed(() =>
		this.displayCards().reduce(
			(widest, card) => Math.max(widest, card.columnCount * MINIMUM_COLUMN_WIDTH),
			this.laneViewportWidth(),
		),
	);
	private readonly scrollsSideways = computed(() => this.lanesWidth() > this.laneViewportWidth());

	protected readonly visibleCards = computed(() => {
		const top = this.verticalStep() * SCROLL_STEP - VERTICAL_OVERSCAN;
		const bottom = (this.verticalStep() + 1) * SCROLL_STEP + this.viewportHeight() + VERTICAL_OVERSCAN;
		const left = this.horizontalStep() * SCROLL_STEP - HORIZONTAL_OVERSCAN;
		const right = (this.horizontalStep() + 1) * SCROLL_STEP + this.laneViewportWidth() + HORIZONTAL_OVERSCAN;

		const focusedKey = this.focusedCardKey();

		return this.cards().filter(
			(card) =>
				card.key === focusedKey ||
				(card.top < bottom && card.top + card.height > top && card.left < right && card.left + card.width > left),
		);
	});

	protected readonly dayHeight = computed(() => MINUTES_IN_A_DAY * this.pixelsPerMinute());
	protected readonly timeslotHeight = computed(() => this.timeslotInterval() * this.pixelsPerMinute());

	protected readonly timeLabels = computed(() => {
		const interval = positiveOr(this.calendarSettings().timeslotLabelInterval, DEFAULT_LABEL_INTERVAL);
		const intervalHeight = interval * this.pixelsPerMinute();
		const step = interval * Math.max(1, Math.ceil(MINIMUM_LABEL_SPACING / intervalHeight));

		const formatLabel = createTimeFormatter(this.calendarSettings().locale, step);

		return Array.from({ length: Math.ceil(MINUTES_IN_A_DAY / step) }, (_, index) => ({
			minute: index * step,
			text: formatLabel(index * step),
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

		// Sizes and layouts can change what is in view without a scroll event.
		afterRenderEffect(() => {
			this.cards();
			this.viewportHeight();
			untracked(() => this.syncScroll());
		});

		afterRenderEffect(() => {
			const date = new Date(this.dayTime());
			const firstBookingTop = this.firstBookingTop();

			if (this.isVisible()) {
				untracked(() => this.scrollAutomatically(date, firstBookingTop));
			}
		});

		afterRenderEffect(() => {
			// A hidden strip cannot scroll, and a resized one has another centre.
			this.isVisible();
			this.viewportWidth();
			const chip = this.chipButtons()[this.activeIndex()]?.nativeElement;

			if (chip) {
				const strip = this.chipStrip().nativeElement;
				strip.scrollLeft = chip.offsetLeft - (strip.clientWidth - chip.offsetWidth) / 2;
			}
		});
	}

	/** Puts a time ('HH:mm') at the top of the day area, as soon as that is visible. */
	scrollToTime(time: string): void {
		const [hour, minute] = time.split(':').map(Number);
		const minutes = hour * 60 + minute;

		if (Number.isFinite(minutes)) {
			this.isHostScrolled = true;
			this.scrollWhenVisible(() => this.scrollTo(minutes * this.pixelsPerMinute() - SCROLL_LEAD));
		}
	}

	/** Does nothing when another day than today is shown. */
	jumpToCurrentTime(): void {
		if (this.nowTop() !== null) {
			this.isHostScrolled = true;
			this.scrollWhenVisible(() => this.scrollToNow());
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
		// Unlike pointer events, touch events keep coming when the browser also handles the gesture.
		element.addEventListener('touchstart', (event) => this.startSwipe(event), options);
		element.addEventListener('touchend', (event) => this.endSwipe(event), options);
		element.addEventListener('touchcancel', () => (this.swipeStart = null), options);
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
		const isVisible = clientWidth > 0 && clientHeight > 0;

		this.isVisible.set(isVisible);

		if (!isVisible) {
			return;
		}

		this.viewportWidth.set(clientWidth);
		this.viewportHeight.set(clientHeight);

		const pendingScroll = this.pendingScroll;
		this.pendingScroll = null;
		pendingScroll?.();
		this.syncScroll();
	}

	private scrollWhenVisible(scroll: () => void): void {
		if (this.scroller().nativeElement.clientHeight > 0) {
			scroll();
		} else {
			this.pendingScroll = scroll;
		}
	}

	/** Picks a useful position until the host asks for one. */
	private scrollAutomatically(date: Date, firstBookingTop: number | null): void {
		const isFirstTime = this.positionedDate === null;
		const isOtherDay =
			this.positionedDate === null || minuteOfDay(this.positionedDate, date, this.timezone()) === null;
		this.positionedDate = date;

		if (this.isHostScrolled) {
			return;
		}

		const element = this.scroller().nativeElement;
		const isUntouched = this.provisionalTop !== null && this.provisionalTop === element.scrollTop;

		if (isOtherDay && this.nowTop() !== null) {
			this.provisionalTop = null;
			this.scrollToNow();
		} else if (isFirstTime || isUntouched) {
			this.scrollTo((firstBookingTop ?? DEFAULT_START_MINUTE * this.pixelsPerMinute()) - SCROLL_LEAD);
			this.provisionalTop = firstBookingTop === null ? element.scrollTop : null;
		}
	}

	private scrollToNow(): void {
		const top = this.nowTop();

		if (top !== null) {
			this.scrollTo(top - this.viewportHeight() / 3);
		}
	}

	private scrollTo(top: number): void {
		this.scroller().nativeElement.scrollTop = Math.max(0, top);
		this.syncScroll();
	}

	private scheduleScrollSync(): void {
		if (this.frame === 0) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;

				// Angular's own render would come after this frame is painted, showing blank time on a fling.
				if (this.syncScroll()) {
					this.changeDetector.detectChanges();
				}
			});
		}
	}

	/** @returns whether other cards have to be rendered. */
	private syncScroll(): boolean {
		const { scrollTop, scrollLeft } = this.scroller().nativeElement;
		const verticalStep = Math.floor(scrollTop / SCROLL_STEP);
		const horizontalStep = Math.floor(scrollLeft / SCROLL_STEP);
		const isChanged = verticalStep !== this.verticalStep() || horizontalStep !== this.horizontalStep();

		this.verticalStep.set(verticalStep);
		this.horizontalStep.set(horizontalStep);
		this.pansSideways.set(this.scrollsSideways() && (scrollLeft > 0 || this.hasWideCardInView(scrollTop)));

		return isChanged;
	}

	private hasWideCardInView(top: number): boolean {
		const bottom = top + this.viewportHeight();

		return this.cards().some((card) => card.isWide && card.top < bottom && card.top + card.height > top);
	}

	private scheduleMinuteTick(): void {
		const untilNextMinute = MILLISECONDS_IN_A_MINUTE - (Date.now() % MILLISECONDS_IN_A_MINUTE);

		this.minuteTimer = setTimeout(() => {
			this.now.set(new Date());
			this.scheduleMinuteTick();
		}, untilNextMinute);
	}

	private startSwipe(event: TouchEvent): void {
		this.swipedAt = -Infinity;

		// A second finger means pinching.
		if (event.touches.length !== 1) {
			this.swipeStart = null;
			return;
		}

		const { clientX, clientY } = event.touches[0];
		const { scrollTop, scrollLeft, scrollWidth, clientWidth } = this.scroller().nativeElement;
		const pansSideways = this.pansSideways();

		this.swipeStart = {
			x: clientX,
			y: clientY,
			scrollTop,
			canGoToPrevious: !pansSideways || scrollLeft <= 0,
			canGoToNext: !pansSideways || scrollLeft >= scrollWidth - clientWidth - 1,
		};
	}

	private endSwipe(event: TouchEvent): void {
		const start = this.swipeStart;
		this.swipeStart = null;

		if (!start) {
			return;
		}

		const { clientX, clientY } = event.changedTouches[0];
		const horizontal = clientX - start.x;
		const isHorizontal =
			Math.abs(horizontal) > SWIPE_DISTANCE &&
			Math.abs(horizontal) > Math.abs(clientY - start.y) * SWIPE_DOMINANCE;
		const hasScrolled =
			Math.abs(this.scroller().nativeElement.scrollTop - start.scrollTop) > SWIPE_SCROLL_TOLERANCE;

		if (isHorizontal && !hasScrolled && (horizontal < 0 ? start.canGoToNext : start.canGoToPrevious)) {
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

function toCardView(
	card: DisplayCard,
	formatMinute: (minute: number) => string,
): Pick<CardView, 'event' | 'timeLabel' | 'ariaLabel' | 'context'> {
	const { event, startMinute, endMinute } = card.placed;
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
	};
}

function placeCard(
	card: DisplayCard,
	pixelsPerMinute: number,
	viewportWidth: number,
): Pick<CardView, 'left' | 'top' | 'width' | 'height' | 'isWide'> {
	const width = Math.max(MINIMUM_COLUMN_WIDTH, viewportWidth / card.columnCount);

	return {
		left: card.column * width,
		top: card.displayStart * pixelsPerMinute,
		width,
		height: (card.displayEnd - card.displayStart) * pixelsPerMinute,
		isWide: card.columnCount * MINIMUM_COLUMN_WIDTH > viewportWidth,
	};
}

function positiveOr(value: number | undefined, fallback: number): number {
	return value !== undefined && value > 0 ? value : fallback;
}
