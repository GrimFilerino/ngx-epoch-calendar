import { Pipe, PipeTransform } from '@angular/core';

const FALLBACK_LOCALE = 'en';
const MERIDIEM = /\s*([ap])\.?m\.?/i;
const LEFT_TO_RIGHT_MARK = /\u200e/g;

export type TimeFormatter = (minuteOfDay: number) => string;

const formatters = new Map<string, TimeFormatter>();

/**
 * Formats minutes since midnight the way FullCalendar's timeline labels them: '10:00', '7:30am'.
 * With a label interval of whole hours zero minutes are left out: '10', '7am'.
 */
export function createTimeFormatter(locale: string | undefined, labelInterval?: number): TimeFormatter {
	const omitsZeroMinutes = labelInterval !== undefined && labelInterval > 0 && labelInterval % 60 === 0;
	const key = `${locale}|${omitsZeroMinutes}`;
	const cached = formatters.get(key);

	if (cached) {
		return cached;
	}

	const formatter = buildTimeFormatter(supportedLocale(locale), omitsZeroMinutes);
	formatters.set(key, formatter);

	return formatter;
}

function buildTimeFormatter(locale: string, omitsZeroMinutes: boolean): TimeFormatter {
	const withMinutes = new Intl.DateTimeFormat(locale, {
		hour: 'numeric',
		minute: omitsZeroMinutes ? '2-digit' : 'numeric',
		timeZone: 'UTC',
	});
	const hourOnly = new Intl.DateTimeFormat(locale, { hour: 'numeric', timeZone: 'UTC' });
	const texts = new Map<number, string>();

	return (minuteOfDay) => {
		let text = texts.get(minuteOfDay);

		if (text === undefined) {
			const isHourOnly = omitsZeroMinutes && minuteOfDay % 60 === 0;
			text = (isHourOnly ? hourOnly : withMinutes)
				.format(minuteOfDay * 60_000)
				.replace(LEFT_TO_RIGHT_MARK, '')
				.replace(isHourOnly ? ':00' : '', '')
				.replace(MERIDIEM, (_match, letter: string) => `${letter.toLowerCase()}m`)
				.replace(/\s+/g, ' ')
				.trim();
			texts.set(minuteOfDay, text);
		}

		return text;
	};
}

/** Accepts 'sv_SE' as well; anything Intl rejects becomes English instead of an exception. */
function supportedLocale(locale: string | undefined): string {
	const tag = (locale || FALLBACK_LOCALE).replace(/_/g, '-');

	try {
		Intl.DateTimeFormat.supportedLocalesOf(tag);
		return tag;
	} catch (error) {
		if (error instanceof RangeError) {
			return FALLBACK_LOCALE;
		}
		throw error;
	}
}

@Pipe({ name: 'formatTimeslot' })
export class FormatTimeSlotPipe implements PipeTransform {
	/**
	 * @param time 'HH:mm'; anything else is returned unchanged
	 * @param labelInterval minutes between labels; whole hours leave out zero minutes
	 */
	transform(time: string, locale: string, labelInterval?: number): string {
		const [hour, minute] = time.split(':').map(Number);
		const minuteOfDay = hour * 60 + minute;

		return Number.isFinite(minuteOfDay) ? createTimeFormatter(locale, labelInterval)(minuteOfDay) : time;
	}
}
