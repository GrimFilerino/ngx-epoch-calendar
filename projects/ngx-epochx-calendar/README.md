# Ngx Epochx Calendar

> **This is a fork** of [GrimFilerino/ngx-epoch-calendar](https://github.com/GrimFilerino/ngx-epoch-calendar), package name `@yret1/ngx-epoch-calendar`.
>
> - Only the cards in view are drawn, so a day with 4,000 bookings stays fast. The layout is a pure function in `src/lib/layout`.
> - Overlapping bookings stack, bookings past midnight are clipped to the day, and `eventClicked` fires on click, Enter and Space.
> - New `NgxEpochxMobileDayCalendar` (`<ngx-epochx-mobile-day-calendar>`): a vertical day for phones, one resource at a time.
> - Removed: `eventDragged`, the `timeslotInterval` and `timeslotLabelInterval` setters, and the fonts and icons loaded from other hosts.
> - Colours are set with `--epochx-*` CSS properties or `calendarSettings.design`.
>
> `npm test` runs the tests and `npm run bench` runs the browser benchmark (needs Chrome). Where the text below differs, this list applies.

Welcome, this is an open source Angular event calendar component which was built to improve and replace FullCalendar in our booking-system. The goal is to improve both design flexibility but also improve performance when venues have a large amount of guests and events.

Contributions are very welcomed and usage is under an **MIT license**.

To contribute please read **CONTRIBUTING.md**.

Feel free to fork the code at any time if you would like to make it your own component.

![calendar-in-use](url-to-img-here)

<br>

## Installation

```bash
# Install with your favorite package manager for node
npm install ngx-epochx-calendar
```
```ts
// Then import it into your Angular component
import {
    NgxEpochxDayCalendar,
    NgxEpochxDateHeader
} from 'ngx-epochx-calendar';

@Component({
    ...
    imports: [
        NgxEpochxDayCalendar,
        NgxEpochxDateHeader
    ]
})
```

```html
<!-- And then use it in your HTML code like this -->
<ngx-epochx-date-header [(date)]="date"></ngx-epochx-date-header>

<ngx-epochx-day-calendar
    [calendarSettings]="..."
    [events]="..." <!-- signal input of an array of Events -->
    [resources]="..." <!-- signal input of an array of Resources -->
    [resourceGroups]="..." <!-- signal input of an array of Resource Groups -->
    [date]="date()">
</ngx-epochx-day-calendar>
```


The calendar shows the day that `date` falls on in the configured `timezone`, and the Tab key only reaches bookings that are currently rendered, meaning those in or near the visible area.

Check out the GIT repo for more details.
[GIT Repo](https://github.com/GrimFilerino/ngx-epochx-calendar)
