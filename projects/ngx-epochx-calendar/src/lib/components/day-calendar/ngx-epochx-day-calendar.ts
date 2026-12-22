/*
MIT License
Copyright (c) 2026 Grimfilerino 
*/

import { Component, OnInit, TemplateRef, ElementRef, computed, signal, AfterViewInit, OnDestroy, effect, input, output, viewChild, viewChildren, inject, ChangeDetectorRef, untracked, afterRenderEffect, resource, linkedSignal } from '@angular/core';
import { CalendarEvent, CalendarEventClicked, CalendarResource, CalendarResourceGroup, CalendarSettings, CalendarDragEvent } from '../../interfaces/calendar';
import { CommonModule } from '@angular/common';
import { FormatTimeSlotPipe } from '../../pipes/format';
import { TimeSlot } from '../../types';
import { addDurationToTimeslot, padTime } from '../../utils';
import { DateTime } from 'luxon';

export const MINUTES_IN_A_DAY = 1440;

interface ExtendedCalendarEvent extends CalendarEvent {
	lane: number,
	style: {},
}

@Component({
	selector: 'ngx-epochx-day-calendar',
	imports: [CommonModule, FormatTimeSlotPipe],
	standalone: true,
	templateUrl: './ngx-epochx-day-calendar.html',
	styleUrls: ['./ngx-epochx-day-calendar.css']
})
export class NgxEpochxDayCalendar implements OnInit, AfterViewInit, OnDestroy {
	// === Injects === //
	private cdr = inject(ChangeDetectorRef);

	// === Observers === //
	private resizeObserver!: ResizeObserver;

	// === Private signals === //
	private _timeLineHeight = computed(() => this._timeslotsHeight() - this._resourceLabelHeight());
	private _timeLineOffset = signal(0);
	private _timeslotsHeight = signal(0);
	private _timeslotAmount = signal(0);

	private _resourceLabelHeight = signal(0);
	private _resourceElementHeight = signal(0);
	private _resourceAmount = signal(0);
	private _resourceLabelText = signal("");

	private eventsAtCurrentDate = signal<ExtendedCalendarEvent[]>([]);

	private _times = signal<TimeSlot[]>([]);

	private _hasRendered = signal(false);

	private _hasBusinessHoursToday = signal(false);

	private visibleRows = signal<Set<string>>(new Set());

	private visibleRange = signal(
		{ start: 0, end: MINUTES_IN_A_DAY },
		{ equal: (a, b) => a.start === b.start && a.end === b.end }
	);

	private resourceLaneCount = computed<Map<string, number>>(() => {
		let lanes = new Map<string, number>();

		for (let event of this.eventsAtCurrentDate()) {
			let currentValue = lanes.get(event.resourceId) ?? 0;
			lanes.set(event.resourceId, Math.max(event.lane, currentValue));
		}

		return lanes;
	});

	private now = signal(DateTime.now());

	// === Public signals === //
	public readonly timeLineHeight = this._timeLineHeight;
	public readonly timeLineOffset = this._timeLineOffset.asReadonly();
	public readonly times = this._times.asReadonly();

	public readonly hasBusinessHoursToday = this._hasBusinessHoursToday.asReadonly();

	public readonly resourceElementHeight = this._resourceElementHeight.asReadonly();
	public readonly resourceLabelHeight = this._resourceLabelHeight.asReadonly();
	public readonly resourceLabelText = this._resourceLabelText.asReadonly();

	public collapsedResources = signal<Set<string>>(new Set());

	public currentTime = computed(() => this.now().toFormat("HH:mm"));

	// === Inputs === //
	date = input.required<Date>();
	calendarSettings = input.required<CalendarSettings>();
	resources = input.required<CalendarResource[]>();

	events = input<CalendarEvent[]>([]);
	resourceGroups = input<CalendarResourceGroup[]>([]);


	// === Templates === //
	eventTemplate = input<TemplateRef<any> | null>(null);
	resourceTemplate = input<TemplateRef<any> | null>(null);


	// === Outputs === //
	resourceGroupToggled = output<Record<string, boolean>>();
	eventClicked = output<CalendarEventClicked>();
	eventDragged = output<CalendarDragEvent>();


	// === View Childs === //
	timeslots = viewChild.required<ElementRef<HTMLDivElement>>('timeslots');
	timeline = viewChild.required<ElementRef<HTMLDivElement>>('timeline');
	resourceTitle = viewChild.required<ElementRef<HTMLDivElement>>('resourceTitle');
	calendarInner = viewChild.required<ElementRef<HTMLDivElement>>('calendarInner');
	resourceList = viewChild.required<ElementRef<HTMLDivElement>>('resourceList');

	eventsUngrouped = viewChildren<ElementRef<HTMLDivElement>>('eventUngrouped');
	eventsGrouped = viewChildren<ElementRef<HTMLDivElement>>('eventGrouped');

	eventRows = viewChildren<ElementRef<HTMLDivElement>>('eventRow');

	// === Private varibles === //
	private todaysBusinessHours: { [time: string]: boolean } = {};
	private timeLineUpdate: any;

	// === Private linked signals === //
	private eventHeight = signal<Map<string, number>>(new Map());

	constructor() {
		afterRenderEffect({
			read: () => {
				if (!this._hasRendered()) {
					return;
				}

				const eventElements = [
					...this.eventsGrouped().map(el => el.nativeElement),
					...this.eventsUngrouped().map(el => el.nativeElement)
				];

				let heights = new Map(this.eventHeight());
				let changed = false

				for (let eventElement of eventElements) {
					let resourceId = eventElement.dataset['resourceId']!;

					let height = heights.get(resourceId) ?? 0;
					if (eventElement.clientHeight > height) {
						heights.set(resourceId, eventElement.clientHeight);
						changed = true;
					}
				}

				if (changed) {
					this.eventHeight.set(heights);
				}

			}
		});


		effect(() => {
			const date = this.date();
			const events = this.events();
			const rendered = this._hasRendered();

			if (date && events && rendered) {
				let filteredEvents = events.filter(
					(event: CalendarEvent) => {
						return DateTime.fromJSDate(event.startDate).hasSame(DateTime.fromJSDate(date), "day")
							|| DateTime.fromJSDate(event.endDate).hasSame(DateTime.fromJSDate(date), "day");
					})
					.map((event) => Object.assign({}, event, { lane: 0 }, { style: this.getEventStyle(event) }));

				let assignedEvents = this.assignLanes(filteredEvents);

				this.eventsAtCurrentDate.set(assignedEvents);

				this.calculateBusinessHours();
			}
		});

		effect(onCleanup => {
			if (this._hasRendered()) {
				const root = untracked(this.calendarInner)?.nativeElement;
				const observer = new IntersectionObserver((entries: IntersectionObserverEntry[]) => {
					this.visibleRows.update((old: Set<string>): Set<string> => {
						let newSet = new Set(old);

						for (let entry of entries) {
							const resourceId = entry.target.id;
							if (resourceId) {
								entry.isIntersecting ? newSet.add(resourceId) : newSet.delete(resourceId);
							}
						}
						return newSet;
					})

				}, { root, rootMargin: '200px 0px' });

				const onScroll = () => this.updateVisibleRange();

				root.addEventListener('scroll', onScroll, { passive: true })

				this.eventRows().forEach(row => observer.observe(row.nativeElement));
				onCleanup(() => {
					root.removeEventListener('scroll', onScroll);
					observer.disconnect()
				});
			}
		});
	}

	// === Angular Render Cycle === //

	ngOnInit(): void {
		if (this.calendarSettings()) {
			if (!this.calendarSettings().timeslotInterval) {
				this.calendarSettings().timeslotInterval = 30;
			}

			if (!this.calendarSettings().timeslotLabelInterval) {
				this.calendarSettings().timeslotLabelInterval = 30;
			}

			this._resourceLabelText.set(this.calendarSettings()?.resourceLabelText ?? "Resources");
			this._resourceAmount.set(this.resourceGroups().length);

			for (let group of this.resourceGroups()) {
				if (group.expanded == undefined) {
					group.expanded = true;
				}
			}

			this.generateTimeslots();
			this.timeLineUpdate = setInterval(() => {
				this.now.set(DateTime.now());
				this._timeLineOffset.set(this.currentTimeInPixels);
			}, 60_000);
		}
	}

	ngAfterViewInit(): void {
		this._hasRendered.set(true);
		this._timeslotsHeight.set(this.timeslots().nativeElement.clientHeight);
		this._resourceLabelHeight.set(this.resourceTitle().nativeElement.clientHeight);


		this.resizeObserver = new ResizeObserver((entries: ResizeObserverEntry[]) => {
			for (let entry of entries) {
				if (entry.target.isSameNode(this.resourceTitle().nativeElement)) {
					this._resourceLabelHeight.set(this.resourceTitle().nativeElement.clientHeight);
				}

				if (entry.target.isSameNode(this.timeslots().nativeElement)) {
					this._timeslotsHeight.set(this.timeslots().nativeElement.clientHeight);
					this._timeLineOffset.set(this.currentTimeInPixels);
				}

				if (entry.target.isSameNode(this.calendarInner().nativeElement)) {
					this._resourceLabelHeight.set(this.resourceTitle().nativeElement.clientHeight);
					this._timeslotsHeight.set(this.timeslots().nativeElement.clientHeight);
					this._timeLineOffset.set(this.currentTimeInPixels);
					this.updateVisibleRange();
				}
			}

		});

		this.resizeObserver.observe(this.resourceTitle().nativeElement);
		this.resizeObserver.observe(this.timeslots().nativeElement);
		this.resizeObserver.observe(this.calendarInner().nativeElement);

		this._timeLineOffset.set(this.currentTimeInPixels);
		this.jumpToCurrentTime();
	}

	ngOnDestroy(): void {
		this.resizeObserver.disconnect();
		clearInterval(this.timeLineUpdate);
	}

	// === Private Functions === //

	private updateVisibleRange(): void {
		const calendar = this.calendarInner().nativeElement;
		const pixelsPerMinute = this.timeslots().nativeElement.scrollWidth / MINUTES_IN_A_DAY;

		if (!pixelsPerMinute) {
			return;
		}

		const width = calendar.clientWidth - this.resourceList().nativeElement.clientWidth;

		//makes events not pop in to exsistance so they smoothly is added to calendar
		const buffer = 60;
		const start = calendar.scrollLeft / pixelsPerMinute;
		const end = (calendar.scrollLeft + width) / pixelsPerMinute;

		this.visibleRange.set({
			start: Math.floor(start / 60) * 60 - buffer,
			end: Math.floor(end / 60) * 60 + buffer,
		});
	}

	private calculateBusinessHours(): void {
		let date = DateTime.fromJSDate(this.date());
		let todaysBusinessHours = this.calendarSettings()?.businessHours?.[date.weekdayShort?.toLowerCase() ?? ""];

		if (!todaysBusinessHours || !todaysBusinessHours.endTime || !todaysBusinessHours.startTime) {
			this._hasBusinessHoursToday.set(false);
			return;
		}

		this._hasBusinessHoursToday.set(true);

		let [startHour, startMinute] = todaysBusinessHours.startTime.split(":").map(Number);

		let startDate = date.set({
			hour: startHour,
			minute: startMinute,
			second: 0,
			millisecond: 0,
		});

		let [endHour, endMinute] = todaysBusinessHours.endTime.split(":").map(Number);

		let endDate = date.set({
			hour: endHour,
			minute: endMinute,
			second: 0,
			millisecond: 0,
		});

		for (let time of this.times()) {
			let [currentHour, currentMinute] = time.split(":").map(Number);

			let currentDate = date.set({
				hour: currentHour,
				minute: currentMinute,
				second: 0,
				millisecond: 0,
			});

			this.todaysBusinessHours[time] = (startDate <= currentDate && endDate >= currentDate);
		}
	}

	private assignLanes(events: ExtendedCalendarEvent[]): ExtendedCalendarEvent[] {
		let sortedEvents = events.sort((a, b) => a.startDate.getTime() - b.startDate.getTime());

		for (const resource of this.resources()) {
			let resourceEvents = sortedEvents.filter(e => e.resourceId == resource.id);
			let lanes: Date[] = [];

			for (const event of resourceEvents) {
				let lane = lanes.findIndex(endDate => endDate <= event.startDate);

				if (lane == -1) {
					lane = lanes.length;
				}

				lanes[lane] = event.endDate;
				event.lane = lane + 1 + (resource.availability?.enabled ? 1 : 0);
			}
		}

		return events;
	}


	// === Public Functions === //

	public toggleResource(resourceId: string, skipChangeDetection: boolean = false) {
		this.collapsedResources.update(set => {
			const next = new Set(set);

			if (next.has(resourceId)) {
				next.delete(resourceId);
			} else {
				next.add(resourceId);
			}

			return next;
		});

		if (!skipChangeDetection) {
			this.cdr.detectChanges();
		}
	}

	public refreshCalendar() {
		this.cdr.detectChanges();
	}

	public getTimeslotBusinessHour(time: TimeSlot): any {
		return this.todaysBusinessHours[time];
	}

	public get currentTimeInPixels(): number {
		const width = this.timeslots().nativeElement.scrollWidth;
		const minutes = DateTime.now().diff(DateTime.now().startOf('day'), 'minutes').minutes;
		const pixelsPerMinute = width / MINUTES_IN_A_DAY;

		return Math.ceil(minutes * pixelsPerMinute + this.resourceTitle().nativeElement.clientWidth);
	}

	public getEventGridStyle(calendarWidth: number, resourceWidth: number) {
		var totalWidth = calendarWidth - resourceWidth;

		return {
			width: `${totalWidth}px`,
			gridTemplateColumns: `repeat(${MINUTES_IN_A_DAY},minmax(0, 1fr))`,
		}
	}

	public getResourceAvailabilityClass(time: TimeSlot, resourceId: string): string {
		let resource = this.resources().find(r => r.id === resourceId);

		if (!resource?.availability?.enabled) {
			return "";
		}

		let classes = "";
		let slots = this.getAvailabilitySlots(time, resourceId);

		if (resource.availability.removeSlots) {
			if (slots == 0) {
				classes += `${resource.availability.fullClass ?? ""} full`;
			} else {
				classes += `${resource.availability.freeClass ?? ""} free`;
			}
		} else {
			if (slots >= resource.availability.maxSlots) {
				classes += `${resource.availability.fullClass ?? ""} full`;
			} else {
				classes += `${resource.availability.freeClass ?? ""} free`;
			}
		}

		return classes;
	}

	public getResourceAvailabilityStyle(time: TimeSlot): {} {
		let endTime = addDurationToTimeslot(this.calendarSettings().timeslotInterval ?? 30, time);

		const offset = 1;
		const [startHour, startMinute] = time.split(':').map(Number);
		const [endHour, endMinute] = endTime.split(':').map(Number);

		const startMinutes = startHour * 60 + startMinute;
		const endMinutes = endHour * 60 + endMinute;

		return {
			gridColumnStart: `${(startMinutes + offset)}`,
			gridColumnEnd: `${(endMinutes + offset)}`,
			width: `100%`,
		};
	}

	public getAvailabilitySlots(time: TimeSlot, resourceId: string): number {
		let resource = this.resources().find(r => r.id == resourceId);

		if (!resource?.availability?.enabled) {
			return 0;
		}

		let slots = 0;

		if (resource?.availability?.maxSlots != 0 && resource.availability.removeSlots) {
			slots = resource?.availability?.maxSlots;
		}


		let events = this.events().filter(event => event.resourceId == resourceId);

		let [hour, min] = time.split(":").map(Number);
		let date = DateTime.fromJSDate(this.date()).set({
			hour,
			minute: min,
			second: 0,
			millisecond: 0
		});

		for (let event of events) {
			let startDate = DateTime.fromJSDate(event.startDate);
			let endDate = DateTime.fromJSDate(event.endDate);

			if (startDate <= date && date < endDate) {

				if (!resource.availability?.removeSlots) {
					slots += event.slots ?? 0;
				} else {
					slots -= event.slots ?? 0;

					if (slots < 0) {
						slots = 0;
					}
				}
			}
		}

		return slots;
	}

	public getEventStyle(event: CalendarEvent): {} {
		const offset = 1;
		const startMinutes = DateTime.fromJSDate(event.startDate).diff(DateTime.fromJSDate(event.startDate).startOf('day'), 'minutes').minutes;
		const endMinutes = DateTime.fromJSDate(event.endDate).diff(DateTime.fromJSDate(event.endDate).startOf('day'), 'minutes').minutes;

		return {
			gridColumnStart: `${(startMinutes + offset)}`,
			gridColumnEnd: `${(endMinutes + offset)}`,
			width: `100%`,
		};
	}

	public groupVisilityChanged(group: CalendarResourceGroup): void {
		group.expanded = !group.expanded;
	}


	public getCalendarEvents(resourceId: string) {
		if (!this.visibleRows().has(resourceId)) {
			return [];
		}

		const { start, end } = this.visibleRange();
		const toMinutes = (d: Date) => d.getHours() * 60 + d.getMinutes();

		let events: ExtendedCalendarEvent[] = this.eventsAtCurrentDate().filter((_event: ExtendedCalendarEvent) => {
			return toMinutes(_event.startDate) < end && toMinutes(_event.endDate) > start && _event.resourceId == resourceId;
		});

		return events;
	}

	public getCalendarWidth() {
		return `${this.timeslots().nativeElement.clientWidth}px`;
	}


	public getResourceHeight(resourceId: string) {
		const resource = this.resources().find(r => r.id == resourceId);
		const lanes = (this.resourceLaneCount().get(resourceId) ?? 1) - (resource?.availability?.enabled ? 1 : 0);
		const laneHeight = this.eventHeight().get(resourceId) ?? 48;

		return lanes * laneHeight + (resource?.availability?.enabled ? 18 : 0);
	}

	private generateTimeslots() {
		let start = DateTime.fromJSDate(this.date()).startOf('day');
		let interval = this.calendarSettings().timeslotInterval ?? 30;

		let timeslots: TimeSlot[] = [];

		for (let index = 0; index < (MINUTES_IN_A_DAY / interval); index++) {
			let timeDate = start.plus(
				{ minutes: (interval * index) }
			);

			timeslots.push(timeDate.toFormat("HH:mm") as TimeSlot);
		}

		this._times.set(timeslots);
		this._timeslotAmount.set(timeslots.length);
	}

	public getResourcesWithNoGroup(): CalendarResource[] {
		return this.resources().filter((resource: CalendarResource) => {
			return !resource.groupId
				|| !this.resourceGroups
				|| !this.resourceGroups().find((group: CalendarResourceGroup) => {
					return group.id == resource.groupId
				})
		});
	}

	public getResourcesInGroup(groupId: string): CalendarResource[] {
		return this.resources().filter((resource: CalendarResource) => {
			return resource.groupId == groupId
		});
	}

	public shouldTimeLabelBeVisible(time: string) {
		let [hour, minutes] = time.split(":");
		let interval = this.calendarSettings().timeslotLabelInterval ?? 30;
		let totalMinutes = Number(hour) * 60 + Number(minutes);

		return totalMinutes % interval == 0;
	}

	/**
	 *  @summary Set the timeslotInterval after the calendar has been initialized
	 *
	 *  @param timeslotInterval - should be a number between (1 - 1440)
	 *
	 *  @author Grimfilerino
	 *
	 * */
	public set timeslotInterval(timeslotInterval: number) {
		if (!this._hasRendered()) {
			return;
		}

		if (this.calendarSettings()) {
			this.calendarSettings().timeslotInterval = timeslotInterval;
			this.generateTimeslots();
		}
	}

	/**
	 *  @summary Set the timeslotInterval after the calendar has been initialized
	 *
	 *  @param timeslotInterval - should be a number between (1 - 1440)
	 *
	 *  @author Grimfilerino
	 *
	 * */
	public set timeslotLabelInterval(timeslotLabelInterval: number) {
		if (!this._hasRendered()) {
			return;
		}

		if (this.calendarSettings()) {
			this.calendarSettings().timeslotLabelInterval = timeslotLabelInterval;
			this.generateTimeslots();
		}
	}

	/**
	 *	Jump to the current time in the calendar and update z-index of resourceList for timeline style
	 *
	 *	@param [offset=0] optional to offset it, positive numbers is right and negative numbers is left 
	 */
	public jumpToCurrentTime(offset: number = 0): void {
		this.calendarInner().nativeElement.scrollTo({ left: this.timeLineOffset() + offset });
	}

	public getResourceCollapsedStatus(resourceId: string): boolean {
		return this.collapsedResources().has(resourceId);
	}

	public get isToday() {
		return DateTime.fromJSDate(this.date()).hasSame(DateTime.now(), 'day');
	}
}
