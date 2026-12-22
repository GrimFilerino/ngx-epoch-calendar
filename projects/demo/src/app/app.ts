import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import {
	CalendarEvent,
	CalendarEventClicked,
	CalendarSettings,
	NgxEpochxDayCalendar,
	NgxEpochxMobileDayCalendar,
} from '@yret1/ngx-epoch-calendar';
import { createEvents, createResources } from './demo-data';

const MOBILE_QUERY = '(max-width: 767px)';
const query = new URLSearchParams(location.search);

function numberParam(name: string, fallback: number): number {
	const value = Number(query.get(name) ?? fallback);
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

function initialDate(): Date {
	const date = query.get('date');
	return date ? new Date(`${date}T12:00:00`) : new Date();
}

/** What bench/bench.mjs drives. */
interface DemoHandle {
	load(count: number, titlePrefix?: string): void;
	setEvents(events: CalendarEvent[]): void;
	clicks: CalendarEventClicked[];
}

declare global {
	interface Window {
		epochDemo: DemoHandle;
	}
}

/**
 * Query parameters: n (bookings), res (resources), interval (minutes per slot), avail=1,
 * view=desktop|mobile (default: by screen width), date=YYYY-MM-DD.
 */
@Component({
	selector: 'app-root',
	imports: [NgxEpochxDayCalendar, NgxEpochxMobileDayCalendar],
	templateUrl: './app.html',
	styleUrl: './app.css',
	changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
	private readonly resourceCount = numberParam('res', 12);

	protected readonly view = signal(query.get('view') ?? (matchMedia(MOBILE_QUERY).matches ? 'mobile' : 'desktop'));
	protected readonly date = signal(initialDate());
	protected readonly dateLabel = computed(() =>
		this.date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
	);
	protected readonly lastClicked = signal('');
	protected readonly resources = signal(createResources(this.resourceCount, query.get('avail') === '1'));
	protected readonly events = signal(
		query.get('n') === '0' ? [] : createEvents(numberParam('n', 80), this.resourceCount, this.date()),
	);

	protected readonly settings: CalendarSettings = {
		timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		locale: 'en-GB',
		timeslotInterval: numberParam('interval', 30),
		timeslotLabelInterval: 60,
		resourceLabelText: 'Lanes',
		enableResourceCollapse: true,
	};

	private readonly handle: DemoHandle = {
		load: (count, titlePrefix) =>
			this.events.set(createEvents(count, this.resourceCount, this.date(), titlePrefix)),
		setEvents: (events) => this.events.set(events),
		clicks: [],
	};

	constructor() {
		window.epochDemo = this.handle;
	}

	protected moveDate(days: number): void {
		const next = new Date(this.date());
		next.setDate(next.getDate() + days);
		this.date.set(next);
		this.events.set(createEvents(this.events().length, this.resourceCount, next));
	}

	protected eventClicked(click: CalendarEventClicked): void {
		this.handle.clicks.push(click);
		this.lastClicked.set(click.event.title);
	}
}
