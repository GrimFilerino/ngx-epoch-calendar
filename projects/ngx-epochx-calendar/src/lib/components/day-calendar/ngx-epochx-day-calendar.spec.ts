import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CalendarEvent, CalendarEventClicked, CalendarResource, CalendarSettings } from '../../interfaces/calendar';
import { NgxEpochxDayCalendar } from './ngx-epochx-day-calendar';

const VIEWPORT = { width: 1000, height: 600 };
const NOW = new Date('2026-03-10T10:15:00Z');

@Component({
	imports: [NgxEpochxDayCalendar],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<ng-template #withButton let-title="title">
			<button type="button" class="inner">{{ title }}</button>
		</ng-template>
		<ngx-epochx-day-calendar
			[date]="date()"
			[calendarSettings]="settings()"
			[resources]="resources()"
			[resourceGroups]="groups()"
			[events]="events()"
			[eventTemplate]="useTemplate() ? withButton : null"
			[eventInteractive]="interactive()"
			(eventClicked)="clicks.push($event)"
			(resourceGroupToggled)="groupToggles.push($event)"
		/>
	`,
})
class Host {
	readonly date = signal(NOW);
	readonly settings = signal<CalendarSettings>(Object.freeze({ timezone: 'UTC', locale: 'sv' }));
	readonly resources = signal<CalendarResource[]>([{ id: 'a', title: 'Lane A' }, { id: 'b', title: 'Lane B' }]);
	readonly groups = signal<{ id: string; title: string; expanded?: boolean }[]>([]);
	readonly events = signal<CalendarEvent[]>([]);
	readonly useTemplate = signal(false);
	readonly interactive = signal(true);
	readonly clicks: CalendarEventClicked[] = [];
	readonly groupToggles: Record<string, boolean>[] = [];
	readonly calendar = viewChild.required(NgxEpochxDayCalendar);
}

function createEvent(id: string, start: string, end: string, resourceId = 'a'): CalendarEvent {
	return {
		id,
		title: `Event ${id}`,
		resourceId,
		startDate: new Date(`2026-03-10T${start}:00Z`),
		endDate: new Date(`2026-03-10T${end}:00Z`),
		slots: 1,
	};
}

describe('NgxEpochxDayCalendar', () => {
	let fixture: ComponentFixture<Host>;
	let host: Host;
	let disconnect: ReturnType<typeof vi.fn>;
	let clientWidth: number;
	let resize: () => void;

	const all = (selector: string): HTMLElement[] =>
		Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
	const one = (selector: string): HTMLElement => {
		const [element] = all(selector);
		if (!element) {
			throw new Error(`Nothing matches ${selector}`);
		}
		return element;
	};
	const card = (id: string): HTMLElement => one(`.epochx-event[data-event-id="${id}"]`);
	const cardIds = (): (string | null)[] => all('.epochx-event').map((element) => element.getAttribute('data-event-id'));
	const scrollTo = async (position: { left?: number; top?: number }): Promise<void> => {
		const scroller = one('.epochx-timeline');
		scroller.scrollLeft = position.left ?? scroller.scrollLeft;
		scroller.scrollTop = position.top ?? scroller.scrollTop;
		scroller.dispatchEvent(new Event('scroll'));
		vi.advanceTimersByTime(20);
		await fixture.whenStable();
	};

	beforeEach(async () => {
		vi.useFakeTimers({
			now: NOW,
			toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
		});
		disconnect = vi.fn();
		clientWidth = VIEWPORT.width;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: () => void) {
					resize = callback;
				}
				observe = vi.fn();
				unobserve = vi.fn();
				disconnect = disconnect;
			},
		);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => clientWidth);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEWPORT.height);

		TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
		fixture = TestBed.createComponent(Host);
		host = fixture.componentInstance;
		fixture.detectChanges();
	});

	afterEach(() => {
		fixture.destroy();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('stacks overlapping events and reuses the lane afterwards', () => {
		host.events.set([
			createEvent('1', '10:00', '11:00'),
			createEvent('2', '10:30', '11:30'),
			createEvent('3', '11:30', '12:00'),
		]);
		fixture.detectChanges();

		expect(card('1').style.top).toBe('0px');
		expect(card('2').style.top).toBe('48px');
		expect(card('3').style.top).toBe('0px');
		expect(one('.epochx-row[data-resource-id="a"]').style.height).toBe('96px');
	});

	it('places cards by minute', () => {
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();

		expect(card('1').style.left).toBe('1600px');
		expect(card('1').style.width).toBe('160px');
	});

	it('emits once per click and per activation key', () => {
		const event = createEvent('1', '10:00', '11:00');
		host.events.set([event]);
		fixture.detectChanges();

		card('1').click();
		card('1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		card('1').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
		card('1').dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));

		const expected = { resourceId: 'a', eventId: '1', event };
		expect(host.clicks).toEqual([expected, expected, expected]);
		expect(host.clicks[0].event).toBe(event);
	});

	it('emits once for a control inside the event template', () => {
		host.useTemplate.set(true);
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();

		const button = one('.inner');
		button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		expect(host.clicks).toHaveLength(0);

		button.click();
		expect(host.clicks).toHaveLength(1);
	});

	it('exposes cards as labelled buttons unless they are not interactive', () => {
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();

		expect(card('1').getAttribute('role')).toBe('button');
		expect(card('1').tabIndex).toBe(0);
		expect(card('1').getAttribute('aria-label')).toBe('Event 1, 10:00–11:00');

		host.interactive.set(false);
		fixture.detectChanges();
		card('1').click();

		expect(card('1').hasAttribute('role')).toBe(false);
		expect(card('1').hasAttribute('tabindex')).toBe(false);
		expect(host.clicks).toHaveLength(0);
	});

	it('does not emit for availability cells', () => {
		host.resources.set([{ id: 'a', title: 'A', availability: { enabled: true, maxSlots: 1 } }]);
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();

		all('.epochx-availability').forEach((cell) => cell.click());

		expect(all('.epochx-availability.full')).toHaveLength(2);
		expect(card('1').style.top).toBe('18px');
		expect(host.clicks).toHaveLength(0);
	});

	it('only renders cards inside the scrolled window', async () => {
		host.resources.set(Array.from({ length: 100 }, (_, index) => ({ id: `r${index}`, title: `R${index}` })));
		host.events.set(
			Array.from({ length: 4000 }, (_, index) => {
				const hour = String(Math.floor((index % 40) / 2)).padStart(2, '0');
				return createEvent(
					String(index),
					`${hour}:${index % 2 ? '30' : '00'}`,
					`${hour}:${index % 2 ? '59' : '29'}`,
					`r${Math.floor(index / 40)}`,
				);
			}),
		);
		fixture.detectChanges();

		expect(all('.epochx-row')).toHaveLength(19);
		expect(all('.epochx-event').length).toBeGreaterThan(0);
		expect(all('.epochx-event').length).toBeLessThan(600);

		await scrollTo({ left: 0, top: 48 * 50 });

		expect(cardIds()).toContain('2000');
		expect(cardIds()).not.toContain('0');
		expect(cardIds()).not.toContain('2039');
		expect(all('.epochx-row')).toHaveLength(26);
	});

	it('leaves the DOM alone while scrolling within a row and a time chunk', async () => {
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();
		await scrollTo({ left: 1600, top: 0 });
		const mutated = vi.fn();
		const observer = new MutationObserver(mutated);
		observer.observe(one('.epochx-content'), { subtree: true, childList: true, attributes: true, characterData: true });

		await scrollTo({ left: 1605, top: 3 });
		await Promise.resolve();
		observer.disconnect();

		expect(mutated).not.toHaveBeenCalled();
	});

	it('only renders the lanes of a tall row that are near the viewport', async () => {
		host.events.set(Array.from({ length: 400 }, (_, index) => createEvent(String(index), '10:00', '11:00')));
		fixture.detectChanges();
		expect(all('.epochx-event').length).toBeLessThan(40);
		expect(cardIds()).toContain('0');

		await scrollTo({ top: 48 * 200 });

		expect(all('.epochx-event').length).toBeLessThan(50);
		expect(cardIds()).toEqual(expect.arrayContaining(['200', '211']));
		expect(cardIds()).not.toContain('0');
	});

	it('renders in the animation frame of the scroll', () => {
		host.events.set(Array.from({ length: 400 }, (_, index) => createEvent(String(index), '10:00', '11:00')));
		fixture.detectChanges();
		const scroller = one('.epochx-timeline');

		scroller.scrollTop = 48 * 200;
		scroller.dispatchEvent(new Event('scroll'));
		requestAnimationFrame(() => expect(cardIds()).toContain('200'));
		vi.advanceTimersToNextFrame();

		expect(cardIds()).toContain('200');
		expect.assertions(2);
	});

	describe('focus', () => {
		beforeEach(() => {
			document.body.append(fixture.nativeElement);
			host.events.set(Array.from({ length: 400 }, (_, index) => createEvent(String(index), '10:00', '11:00')));
			fixture.detectChanges();
		});

		it('moves to the scroller when the focused card is scrolled out', async () => {
			card('0').focus();
			await scrollTo({ top: 48 * 200 });

			expect(document.activeElement).toBe(one('.epochx-timeline'));
		});

		it('moves to the scroller when the focused event is removed', () => {
			card('0').focus();
			host.events.set([createEvent('1', '10:00', '11:00')]);
			fixture.detectChanges();

			expect(document.activeElement).toBe(one('.epochx-timeline'));
		});

		it('stays on a card that is reordered', () => {
			host.events.set([
				createEvent('a', '10:00', '11:00'),
				createEvent('b', '10:30', '11:30'),
				createEvent('c', '10:40', '11:40'),
			]);
			fixture.detectChanges();
			card('b').focus();

			host.events.set([
				createEvent('a', '10:00', '11:00'),
				createEvent('b', '09:50', '11:30'),
				createEvent('c', '10:40', '11:40'),
			]);
			fixture.detectChanges();

			expect(cardIds()).toEqual(['b', 'a', 'c']);
			expect(document.activeElement).toBe(card('b'));
		});

		it('is not taken from elsewhere', async () => {
			const outside = document.createElement('input');
			document.body.append(outside);
			card('0').focus();
			outside.focus();

			await scrollTo({ top: 48 * 200 });
			expect(document.activeElement).toBe(outside);

			outside.blur();
			await scrollTo({ top: 0 });
			expect(document.activeElement).toBe(document.body);
			outside.remove();
		});
	});

	it('applies a scroll requested while hidden once it has a size', () => {
		clientWidth = 0;
		resize();
		fixture.detectChanges();
		const before = one('.epochx-timeline').scrollLeft;

		host.calendar().scrollToTime('12:00');
		fixture.detectChanges();
		expect(one('.epochx-timeline').scrollLeft).toBe(before);

		clientWidth = VIEWPORT.width;
		resize();
		fixture.detectChanges();
		expect(one('.epochx-timeline').scrollLeft).toBe(1920);
	});

	it.each([-30, 0, Number.NaN, Number.POSITIVE_INFINITY])('falls back to 30 minutes for the interval %s', (interval) => {
		host.settings.set({
			timezone: 'UTC',
			locale: 'sv',
			timeslotInterval: interval,
			timeslotLabelInterval: interval,
		});
		fixture.detectChanges();

		expect(one('.epochx-content').style.width).toBe('4040px');
	});

	it('refreshes everything derived from settings, date and groups changed in place', () => {
		const settings: CalendarSettings = { timezone: 'UTC', locale: 'sv' };
		const date = new Date(NOW);
		const group = { id: 'g', title: 'Group', expanded: true };
		host.settings.set(settings);
		host.date.set(date);
		host.groups.set([group]);
		host.resources.set([{ id: 'a', title: 'A', groupId: 'g' }]);
		fixture.detectChanges();

		settings.businessHours = { wed: { startTime: '08:00', endTime: '18:00' } };
		settings.resourceLabelText = 'Lanes';
		settings.timeslotLabelInterval = 60;
		date.setUTCDate(11);
		group.expanded = false;
		host.calendar().refreshCalendar();
		fixture.detectChanges();

		expect(all('.epochx-off-hours')).toHaveLength(2);
		expect(all('.epochx-now')).toHaveLength(0);
		expect(all('.epochx-row')).toHaveLength(0);
		expect(one('.epochx-corner').textContent?.trim()).toBe('Lanes');
		expect(all('.epochx-time-label')[0].textContent).toMatch(/^\d{2}$/);
	});

	it('labels the timeline in the configured locale', () => {
		const labels = () => all('.epochx-time-label').map((label) => label.textContent);
		host.settings.set({ timezone: 'UTC', locale: 'en-US' });
		fixture.detectChanges();
		expect(labels()).toContain('10:30am');

		host.settings.set({ timezone: 'UTC', locale: 'en-US', timeslotLabelInterval: 60 });
		fixture.detectChanges();
		expect(labels()).toContain('10am');
	});

	it('updates cards in place when the events change', () => {
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();
		const element = card('1');

		host.events.set([{ ...createEvent('1', '11:00', '12:00'), title: 'Moved' }, createEvent('2', '10:00', '11:00', 'b')]);
		fixture.detectChanges();

		expect(card('1')).toBe(element);
		expect(element.style.left).toBe('1760px');
		expect(element.textContent).toContain('Moved');
		expect(cardIds()).toEqual(['1', '2']);
	});

	it('picks up in-place changes through refreshCalendar', () => {
		const events = [createEvent('1', '10:00', '11:00')];
		host.events.set(events);
		fixture.detectChanges();

		events.push(createEvent('2', '10:00', '11:00'));
		host.calendar().refreshCalendar();
		fixture.detectChanges();

		expect(cardIds()).toEqual(['1', '2']);
	});

	it('accepts repeated ids in one row and across rows', () => {
		const warn = vi.spyOn(console, 'warn');
		const error = vi.spyOn(console, 'error');
		host.events.set([
			createEvent('1', '10:00', '11:00'),
			createEvent('1', '10:00', '11:00'),
			createEvent('1', '10:00', '11:00', 'b'),
		]);
		fixture.detectChanges();

		expect(cardIds()).toEqual(['1', '1', '1']);
		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});

	it('collapses and expands a resource', () => {
		host.events.set([createEvent('1', '10:00', '11:00')]);
		fixture.detectChanges();

		one('.epochx-resource-cell[data-resource-id="a"] button').click();
		fixture.detectChanges();
		expect(host.calendar().getResourceCollapsedStatus('a')).toBe(true);
		expect(card('1').style.height).toBe('28px');

		host.calendar().toggleResource('a');
		fixture.detectChanges();
		expect(card('1').style.height).toBe('48px');
	});

	it('toggles a group without touching the input and keeps the choice for new arrays', () => {
		const group = Object.freeze({ id: 'g', title: 'Group' });
		host.groups.set([group]);
		host.resources.set([{ id: 'a', title: 'A', groupId: 'g' }]);
		fixture.detectChanges();
		expect(all('.epochx-row')).toHaveLength(1);

		one('[data-group-id="g"] button').click();
		fixture.detectChanges();
		expect(all('.epochx-row')).toHaveLength(0);
		expect(host.groupToggles).toEqual([{ g: false }]);

		host.groups.set([{ ...group }]);
		fixture.detectChanges();
		expect(all('.epochx-row')).toHaveLength(0);

		host.groups.set([{ ...group, expanded: true }]);
		fixture.detectChanges();
		expect(all('.epochx-row')).toHaveLength(1);
	});

	it('starts groups collapsed when they are not expanded', () => {
		host.resources.set([{ id: 'a', title: 'A', groupId: 'g' }]);
		host.groups.set([{ id: 'g', title: 'Group', expanded: false }]);
		fixture.detectChanges();

		expect(all('.epochx-row')).toHaveLength(0);
	});

	it('moves the now line every minute and hides it on other days', () => {
		const left = () => parseFloat(one('.epochx-now').style.left);
		expect(left()).toBeCloseTo((615 * 3840) / 1440);

		vi.advanceTimersByTime(60_000);
		fixture.detectChanges();
		expect(left()).toBeCloseTo((616 * 3840) / 1440);

		host.date.set(new Date('2026-03-11T10:00:00Z'));
		fixture.detectChanges();
		expect(all('.epochx-now')).toHaveLength(0);
	});

	it('uses the configured timezone for the now line', () => {
		host.settings.set({ timezone: 'Europe/Stockholm', locale: 'sv' });
		fixture.detectChanges();

		expect(parseFloat(one('.epochx-now').style.left)).toBeCloseTo((675 * 3840) / 1440);
	});

	it('starts at the current time and scrolls to a requested time', () => {
		expect(one('.epochx-timeline').scrollLeft).toBeCloseTo((615 * 3840) / 1440);

		host.calendar().scrollToTime('12:00');
		expect(one('.epochx-timeline').scrollLeft).toBe(1920);

		host.calendar().jumpToCurrentTime(-100);
		expect(one('.epochx-timeline').scrollLeft).toBeCloseTo((615 * 3840) / 1440 - 100);
	});

	it('stretches to the container and shades the time outside business hours', () => {
		host.settings.set({
			timezone: 'UTC',
			locale: 'sv',
			timeslotLabelInterval: 240,
			businessHours: { tue: { startTime: '08:00', endTime: '18:00' } },
		});
		fixture.detectChanges();

		expect(one('.epochx-content').style.width).toBe('1000px');
		expect(all('.epochx-off-hours').map((area) => parseFloat(area.style.left))).toEqual([0, 600]);
		expect(all('.epochx-time-label').map((label) => label.textContent)).toEqual([
			'00', '04', '08', '12', '16', '20',
		]);
	});

	it('stops its observer, timer and listener on destroy', () => {
		const scroller = one('.epochx-timeline');
		expect(vi.getTimerCount()).toBe(1);

		fixture.destroy();
		scroller.dispatchEvent(new Event('scroll'));

		expect(disconnect).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});
});
