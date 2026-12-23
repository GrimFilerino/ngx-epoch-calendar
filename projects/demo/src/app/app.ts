import { CalendarEvent, CalendarResource, CalendarSettings, NgxEpochxDateHeader, NgxEpochxDayCalendar } from 'ngx-epochx-calendar';
import { Component, signal, ViewChild, ChangeDetectionStrategy } from '@angular/core';

@Component({
	selector: 'app-root',
	imports: [NgxEpochxDayCalendar, NgxEpochxDateHeader],
	templateUrl: './app.html',
	styleUrl: './app.css'
})
export class App {
	protected readonly title = signal('demo');

	resourceGroups = signal([
		{
			id: "23",
			title: "Group #1"
		}
	]);

	resources = signal<CalendarResource[]>([
		{
			id: "1",
			title: "#1",
		},
		{
			id: "2",
			title: "#2",
		},
		{
			id: "3",
			title: "#3",
			groupId: "23",
			availability: {
				enabled: true,
				maxSlots: 1000,
				removeSlots: true
			},
		},
		{
			id: "6",
			title: "#1",
		},
		{
			id: "8",
			title: "#2",
		},
		{
			id: "9",
			title: "#3",
		},
		{
			id: "12",
			title: "#1",
		},
		{
			id: "19",
			title: "#2",
		},
		{
			id: "40",
			title: "#3",
		},
		{
			id: "18",
			title: "#3",
		},
		{
			id: "16",
			title: "#1",
		},
		{
			id: "62",
			title: "#2",
		},
		{
			id: "64",
			title: "#3",
		}
	]);

	events = signal<CalendarEvent[]>(this.generateEvents(40));

	date = signal(new Date());

	myCalendarSettings: CalendarSettings = {
		timezone: "Europe/Stockholm",
		locale: "en-US",
		businessHours: {
			"tue": {
				startTime: "08:00",
				endTime: "17:00",
			},
			"wed": {
				startTime: "08:00",
				endTime: "17:00",
			}
		},
		enableResourceCollapse: true,
		hideHoursOutsideBusinessHours: true
	}

	@ViewChild("calendar", { static: false }) calendar!: NgxEpochxDayCalendar;
	constructor() { }

	// Fills every resource with events spread over the current day
	private generateEvents(eventsPerResource: number): CalendarEvent[] {
		const minutesInADay = 1440;
		const colors = ["#f59e0b", "#ef4444", "#22c55e", "#3b82f6", "#a855f7"];

		return this.resources().flatMap((resource, resourceIndex) =>
			Array.from({ length: eventsPerResource }, (_, i): CalendarEvent => {
				const duration = 30 + ((i + resourceIndex) % 4) * 30;
				const start = Math.floor((i * (minutesInADay - 121)) / eventsPerResource);

				const startDate = new Date();
				startDate.setHours(0, start, 0, 0);
				const endDate = new Date();
				endDate.setHours(0, start + duration, 0, 0);

				return {
					id: `${resource.id}-${i}`,
					title: `Event ${resource.id}-${i}`,
					resourceId: resource.id,
					startDate,
					endDate,
					color: colors[i % colors.length],
					slots: 10,
				};
			})
		);
	}

}
