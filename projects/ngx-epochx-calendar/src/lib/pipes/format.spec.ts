import { createTimeFormatter, FormatTimeSlotPipe } from './format';

describe('createTimeFormatter', () => {
	it.each([
		['sv', '00:00', '07:30', '13:00'],
		['en-GB', '00:00', '07:30', '13:00'],
		['en-US', '12:00am', '7:30am', '1:00pm'],
		['da', '00.00', '07.30', '13.00'],
	])('formats %s like FullCalendar', (locale, midnight, morning, afternoon) => {
		expect([0, 450, 780].map(createTimeFormatter(locale))).toEqual([midnight, morning, afternoon]);
		expect([0, 450, 780].map(createTimeFormatter(locale, 30))).toEqual([midnight, morning, afternoon]);
	});

	it.each([
		['sv', '07', '13'],
		['en-GB', '07', '13'],
		['en-US', '7am', '1pm'],
		['de', '07 Uhr', '13 Uhr'],
	])('leaves out zero minutes for whole-hour intervals in %s', (locale, morning, afternoon) => {
		expect([420, 780].map(createTimeFormatter(locale, 60))).toEqual([morning, afternoon]);
		expect(createTimeFormatter(locale, 90)(420)).not.toBe(morning);
	});

	it('accepts underscores and falls back to English for invalid locales', () => {
		expect(createTimeFormatter('sv_SE')(600)).toBe('10:00');
		expect(createTimeFormatter('not a locale')(600)).toBe('10:00am');
		expect(createTimeFormatter(undefined)(600)).toBe('10:00am');
	});
});

describe('FormatTimeSlotPipe', () => {
	it('formats timeslots and leaves other text alone', () => {
		const pipe = new FormatTimeSlotPipe();

		expect(pipe.transform('07:30', 'en-US')).toBe('7:30am');
		expect(pipe.transform('07:00', 'en-US', 60)).toBe('7am');
		expect(pipe.transform('soon', 'en-US')).toBe('soon');
	});
});
