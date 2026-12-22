import { TimeSlot } from "./../types/"
import { AvailabilitySegment } from "../layout/contract"

export interface CalendarResource {
    id:             string,
    title:          string,
    groupId?:       string,
    metadata?:      any,
	/** Ready-made strip cells. Takes precedence over `availability`. */
	availabilitySegments?: AvailabilitySegment[],
	availability?:	{
		enabled: boolean,
		maxSlots: number,
		fullClass?: string,
		freeClass?: string,
		removeSlots?: boolean,
	},
}

export interface CalendarResourceGroup {
    id:             string,
    title:          string,
    expanded?:      boolean,
    metadata?:      any,
}

export interface CalendarEvent {
    id:             string,
    title:          string,
    resourceId:     string,
    startDate:      Date,
    endDate:        Date,
	slots:			number,
    subTitle?:      string,
    class?:         string,
    color?:         string,
    metadata?:      any,
}

export interface CalendarDesign {
    backgroundColor:    string,
    textColor:          string,
    gridColor:          string,
    businessHourColor:  string,
    iconColor:          string,
}

interface CalendarBusinessHourDay {
    startTime:      TimeSlot,
    endTime:        TimeSlot,
}

export interface CalendarBusinessHours {
    [day:string]:       CalendarBusinessHourDay,
}

export interface CalendarSettings {
    timezone:				string,
    locale:					string,
    resourceLabelText?:		string,
    timeslotInterval?:		number,
    timeslotLabelInterval?: number,
    businessHours?:			CalendarBusinessHours,
    design?:				CalendarDesign,
	enableResourceCollapse?: boolean,
}


export interface CalendarEventClicked {
    resourceId:     string,
    eventId:        string,
    event:          CalendarEvent,
}


export interface CalendarDragEvent {
    resourceId:     string,
    eventId:        string,
    startDate:      Date,
    endDate:        Date,
    timezone:       string
}

