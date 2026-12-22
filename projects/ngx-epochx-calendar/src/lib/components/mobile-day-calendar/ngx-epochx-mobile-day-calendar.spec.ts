import { Component, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CalendarEvent, CalendarEventClicked, CalendarResource, CalendarSettings } from '../../interfaces/calendar';
import { NgxEpochxMobileDayCalendar } from './ngx-epochx-mobile-day-calendar';

const VIEWPORT = { width: 375, height: 600 };
const LANE_VIEWPORT_WIDTH = 375 - 48;

const observers = { active: 0 };

class ResizeObserverStub {
	observe(): void {
		observers.active++;
	}
	unobserve(): void {}
	disconnect(): void {
		observers.active--;
	}
}

function booking(id: string, start: string, end: string, resourceId = 'lane-1'): CalendarEvent {
	return {
		id,
		title: `Booking ${id}`,
		resourceId,
		startDate: new Date(`2026-03-10T${start}:00Z`),
		endDate: new Date(`2026-03-10T${end}:00Z`),
		slots: 1,
	};
}

@Component({
	imports: [NgxEpochxMobileDayCalendar],
	template: `
		<ng-template #eventTemplate let-event let-title="title" let-collapsed="collapsed">
			<button type="button" class="inner">{{ title }}|{{ event.id }}|{{ collapsed }}</button>
		</ng-template>
		<ng-template #resourceTemplate let-resource let-id="id"><i class="custom">{{ id }}:{{ resource.title }}</i></ng-template>
		<ng-template #availabilityTemplate let-segment let-resource="resource">{{ resource.id }}={{ segment.label }}</ng-template>
		<ngx-epochx-mobile-day-calendar
			[date]="date()"
			[calendarSettings]="settings()"
			[resources]="resources()"
			[events]="events()"
			[eventTemplate]="useTemplates() ? eventTemplate : null"
			[resourceTemplate]="useTemplates() ? resourceTemplate : null"
			[availabilityTemplate]="useTemplates() ? availabilityTemplate : null"
			[(selectedResourceId)]="selected"
			(eventClicked)="clicks.push($event)"
		/>
	`,
})
class Host {
	readonly calendar = viewChild.required(NgxEpochxMobileDayCalendar);
	readonly date = signal(new Date('2026-03-10T00:00:00Z'));
	readonly settings = signal<CalendarSettings>({ timezone: 'UTC', locale: 'en' });
	readonly resources = signal<CalendarResource[]>([
		{ id: 'lane-1', title: 'Lane 1' },
		{ id: 'lane-2', title: 'Lane 2' },
		{ id: 'lane-3', title: 'Lane 3' },
	]);
	readonly events = signal<CalendarEvent[]>([]);
	readonly selected = signal<string | null>(null);
	readonly useTemplates = signal(false);
	readonly clicks: CalendarEventClicked[] = [];
}

describe('NgxEpochxMobileDayCalendar', () => {
	let fixture: ComponentFixture<Host>;
	let host: Host;

	const all = (selector: string): HTMLElement[] =>
		Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
	const one = (selector: string): HTMLElement => {
		const [element] = all(selector);

		if (!element) {
			throw new Error(`${selector} is not rendered`);
		}

		return element;
	};
	const card = (id: string): HTMLElement => one(`[data-event-id="${id}"]`);
	const box = (id: string) => {
		const { left, top, width, height } = card(id).style;

		return {
			left: parseFloat(left),
			top: parseFloat(top),
			right: parseFloat(left) + parseFloat(width),
			bottom: parseFloat(top) + parseFloat(height),
		};
	};
	const overlap = (first: string, second: string): boolean => {
		const [a, b] = [box(first), box(second)];

		return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
	};
	const pressedChip = (): string | undefined =>
		all('.epochx-mobile-chip[aria-pressed="true"] .epochx-mobile-chip-title')[0]?.textContent?.trim();
	const pointer = (type: string, target: HTMLElement, x: number, y: number, pointerType = 'touch'): void => {
		target.dispatchEvent(
			new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, pointerType, clientX: x, clientY: y }),
		);
	};
	const drag = (target: HTMLElement, x: number, y: number, pointerType = 'touch'): void => {
		pointer('pointerdown', target, 200, 200, pointerType);
		pointer('pointerup', target, 200 + x, 200 + y, pointerType);
		target.click();
	};
	const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
	const render = async (events: CalendarEvent[] = []): Promise<void> => {
		host.events.set(events);
		await fixture.whenStable();
	};

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T12:00:00Z') });
		vi.stubGlobal('ResizeObserver', ResizeObserverStub);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(VIEWPORT.width);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEWPORT.height);
		observers.active = 0;
		fixture = TestBed.createComponent(Host);
		host = fixture.componentInstance;
	});

	afterEach(() => {
		fixture.destroy();
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	describe('resource selection', () => {
		it('falls back to the first resource when nothing or an unknown id is selected', async () => {
			await render();
			expect(pressedChip()).toBe('Lane 1');

			host.selected.set('lane-2');
			await fixture.whenStable();
			expect(pressedChip()).toBe('Lane 2');

			host.resources.update((resources) => resources.filter((resource) => resource.id !== 'lane-2'));
			await fixture.whenStable();
			expect(pressedChip()).toBe('Lane 1');
		});

		it('shows the tapped resource and only its bookings', async () => {
			await render([booking('a', '08:00', '09:00'), booking('b', '08:00', '09:00', 'lane-2')]);
			expect(all('.epochx-event').map((element) => element.dataset['eventId'])).toEqual(['a']);

			all('.epochx-mobile-chip')[1].click();
			await fixture.whenStable();

			expect(host.selected()).toBe('lane-2');
			expect(all('.epochx-event').map((element) => element.dataset['eventId'])).toEqual(['b']);
		});

		it("counts only the shown day's bookings per chip", async () => {
			const otherDay = { ...booking('c', '08:00', '09:00'), startDate: new Date('2026-03-12T08:00:00Z'), endDate: new Date('2026-03-12T09:00:00Z') };
			await render([booking('a', '08:00', '09:00'), booking('b', '10:00', '11:00'), otherDay]);

			expect(all('.epochx-mobile-chip-count').map((element) => element.textContent)).toEqual(['2', '0', '0']);
		});

		it('steps with the previous and next buttons and stops at the ends', async () => {
			await render();
			expect(one('.epochx-mobile-previous').hasAttribute('disabled')).toBe(true);

			one('.epochx-mobile-next').click();
			one('.epochx-mobile-next').click();
			await fixture.whenStable();

			expect(host.selected()).toBe('lane-3');
			expect(one('.epochx-mobile-next').hasAttribute('disabled')).toBe(true);
		});

		it('renders without resources', async () => {
			host.resources.set([]);
			await render();

			expect(all('.epochx-mobile-chip')).toHaveLength(0);
			expect(all('.epochx-mobile-time')).toHaveLength(24);
		});
	});

	describe('cards', () => {
		it('places cards by time and splits the width between overlapping ones only', async () => {
			await render([booking('a', '01:00', '02:00'), booking('b', '01:30', '02:30'), booking('c', '03:00', '04:00')]);

			expect(box('a')).toEqual({ left: 0, top: 96, right: LANE_VIEWPORT_WIDTH / 2, bottom: 192 });
			expect(box('b').left).toBe(LANE_VIEWPORT_WIDTH / 2);
			expect(box('c')).toEqual({ left: 0, top: 288, right: LANE_VIEWPORT_WIDTH, bottom: 384 });
		});

		it('keeps short adjacent cards tappable without covering each other', async () => {
			await render([booking('a', '01:00', '01:01'), booking('b', '01:01', '01:10'), booking('c', '01:10', '01:20')]);

			expect(box('a').bottom - box('a').top).toBeCloseTo(40);
			expect([overlap('a', 'b'), overlap('b', 'c'), overlap('a', 'c')]).toEqual([false, false, false]);
		});

		it('scrolls sideways instead of drawing slivers, and leaves swipes to the browser', async () => {
			await render(['a', 'b', 'c', 'd'].map((id) => booking(id, '01:00', '02:00')));

			expect(box('b').right - box('b').left).toBe(96);
			expect(one('.epochx-mobile-lanes').style.width).toBe(`${4 * 96}px`);

			pointer('pointerdown', card('a'), 200, 200);
			pointer('pointerup', card('a'), 50, 200);
			expect(host.selected()).toBeNull();
		});

		it('emits once per tap', async () => {
			const event = booking('a', '01:00', '02:00');
			await render([event]);

			drag(card('a'), 2, 1);

			expect(host.clicks).toEqual([{ resourceId: 'lane-1', eventId: 'a', event }]);
		});

		it('opens with Enter and Space and ignores held keys', async () => {
			await render([booking('a', '01:00', '02:00')]);
			const press = (key: string, repeat = false) =>
				card('a').dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));

			press('Enter');
			press('Enter', true);
			press(' ');

			expect(host.clicks).toHaveLength(2);
			expect(card('a').getAttribute('aria-label')).toBe('Booking a, 01:00–02:00');
		});

		it('renders custom templates with their context', async () => {
			host.useTemplates.set(true);
			host.resources.set([
				{
					id: 'lane-1',
					title: 'Lane 1',
					availabilitySegments: [{ startMinute: 0, endMinute: 60, label: '4', cssClass: 'free' }],
				},
			]);
			await render([booking('a', '01:00', '02:00')]);

			expect(card('a').textContent?.trim()).toBe('Booking a|a|false');
			expect(one('.epochx-mobile-chip').textContent?.trim()).toBe('lane-1:Lane 1');
			expect(one('.epochx-availability').textContent?.trim()).toBe('lane-1=4');
			expect(one('.epochx-availability').classList).toContain('free');

			one('.inner').click();
			expect(host.clicks).toHaveLength(1);
		});
	});

	describe('swiping', () => {
		it('changes resource without opening the card under the finger', async () => {
			await render([booking('a', '01:00', '02:00')]);

			drag(card('a'), -80, 10);
			await fixture.whenStable();
			expect(host.selected()).toBe('lane-2');

			drag(one('.epochx-mobile-scroller'), 80, 10);
			await fixture.whenStable();
			expect(host.selected()).toBe('lane-1');
			expect(host.clicks).toEqual([]);
		});

		it.each([
			['short', -50, 0, 'touch'],
			['mostly vertical', -80, 90, 'touch'],
			['mouse', -120, 0, 'mouse'],
		])('ignores a %s drag', async (_, x, y, pointerType) => {
			await render();
			drag(one('.epochx-mobile-scroller'), x, y, pointerType);

			expect(host.selected()).toBeNull();
		});

		it('ignores a gesture the browser took over for scrolling', async () => {
			await render();
			const scroller = one('.epochx-mobile-scroller');
			pointer('pointerdown', scroller, 200, 200);
			pointer('pointercancel', scroller, 150, 200);
			pointer('pointerup', scroller, 50, 200);

			expect(host.selected()).toBeNull();
		});
	});

	describe('windowing', () => {
		const busyDay = (): CalendarEvent[] =>
			Array.from({ length: 4000 }, (_, index) => {
				const startDate = new Date(Date.UTC(2026, 2, 10, 0, index % 1410));

				return { ...booking(String(index), '00:00', '00:01'), startDate, endDate: new Date(startDate.getTime() + 1_800_000) };
			});

		it('renders a fraction of 4,000 bookings and follows the scroll position', async () => {
			await render(busyDay());
			const before = all('.epochx-event').map((element) => element.dataset['eventId']);
			expect(before.length).toBeGreaterThan(0);
			expect(before.length).toBeLessThan(400);

			const scroller = one('.epochx-mobile-scroller');
			scroller.scrollTop = 1500;
			scroller.dispatchEvent(new Event('scroll'));
			await nextFrame();
			await fixture.whenStable();

			const after = all('.epochx-event');
			expect(after.length).toBeLessThan(400);
			const bottoms = after.map((element) => parseFloat(element.style.top) + parseFloat(element.style.height));
			expect(Math.min(...bottoms)).toBeGreaterThan(1000);
		});

		it('scrolls to a time', async () => {
			await render([booking('late', '20:00', '21:00')]);
			expect(all('.epochx-event')).toHaveLength(0);

			host.calendar().scrollToTime('20:00');
			await fixture.whenStable();

			expect(one('.epochx-mobile-scroller').scrollTop).toBe(20 * 96 - 12);
			expect(all('.epochx-event')).toHaveLength(1);
		});
	});

	describe('time', () => {
		it('hides the now line on other days and keeps the grid on an empty day', async () => {
			await render();

			expect(all('.epochx-now')).toHaveLength(0);
			expect(one('.epochx-mobile-empty').textContent).toBe('No bookings');
			expect(all('.epochx-mobile-time').slice(0, 2).map((element) => element.textContent)).toEqual(['00:00', '01:00']);
		});

		it('uses the configured timezone and moves every minute', () => {
			fixture.destroy();
			vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-03-10T23:30:00Z') });
			fixture = TestBed.createComponent(Host);
			host = fixture.componentInstance;
			host.settings.set({ timezone: 'Europe/Stockholm', locale: 'sv' });
			host.date.set(new Date('2026-03-11T11:00:00Z'));
			fixture.detectChanges();
			expect(parseFloat(one('.epochx-now').style.top)).toBeCloseTo(30 * 1.6);

			vi.advanceTimersByTime(60_000);
			fixture.detectChanges();
			expect(parseFloat(one('.epochx-now').style.top)).toBeCloseTo(31 * 1.6);
		});

		it('skips time labels that would collide', async () => {
			host.settings.set({ timezone: 'UTC', locale: 'en', timeslotLabelInterval: 5 });
			await render();

			expect(all('.epochx-mobile-time').slice(0, 2).map((element) => element.textContent)).toEqual(['00:00', '00:15']);
		});
	});

	it('stops observing when destroyed', async () => {
		await render();
		expect(observers.active).toBe(1);

		fixture.destroy();
		expect(observers.active).toBe(0);
	});
});
