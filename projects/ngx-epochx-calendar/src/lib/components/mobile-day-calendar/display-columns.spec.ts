import { PlacedEvent } from '../../layout/contract';
import { assignDisplayColumns } from './display-columns';

function placed(id: string, startMinute: number, endMinute: number): PlacedEvent {
	const event = { id, title: id, resourceId: 'r', startDate: new Date(0), endDate: new Date(0), slots: 1 };

	return { event, lane: 0, startMinute, endMinute, continuesBefore: false, continuesAfter: false };
}

describe('assignDisplayColumns', () => {
	it('keeps back-to-back cards in one column when they are long enough', () => {
		const cards = assignDisplayColumns([placed('a', 600, 630), placed('b', 630, 660)], 25);

		expect(cards.map((card) => [card.column, card.columnCount])).toEqual([[0, 1], [0, 1]]);
	});

	it('moves a card aside when the padded card before it would cover it', () => {
		const cards = assignDisplayColumns([placed('a', 600, 601), placed('b', 610, 615), placed('c', 625, 640)], 25);

		expect(cards.map((card) => card.column)).toEqual([0, 1, 0]);
		expect(cards.map((card) => card.columnCount)).toEqual([2, 2, 2]);
	});

	it('counts columns per overlapping cluster', () => {
		const cards = assignDisplayColumns(
			[placed('a', 60, 120), placed('b', 60, 120), placed('c', 90, 120), placed('d', 300, 360)],
			25,
		);

		expect(cards.map((card) => card.columnCount)).toEqual([3, 3, 3, 1]);
	});

	it('pads the last minutes of the day upwards so the card stays inside it', () => {
		const [card] = assignDisplayColumns([placed('a', 1439, 1440)], 25);

		expect([card.displayStart, card.displayEnd]).toEqual([1415, 1440]);
	});

	it('returns nothing for an empty day', () => {
		expect(assignDisplayColumns([], 25)).toEqual([]);
	});
});
