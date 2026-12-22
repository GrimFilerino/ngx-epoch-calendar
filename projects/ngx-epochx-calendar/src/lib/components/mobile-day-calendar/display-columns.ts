import { MINUTES_IN_A_DAY, PlacedEvent } from '../../layout/contract';

export interface DisplayCard {
	placed: PlacedEvent;
	/** Where the card is drawn; at least the minimum duration long and always inside the day. */
	displayStart: number;
	displayEnd: number;
	column: number;
	/** Columns shared by the cards that overlap this one, directly or through each other. */
	columnCount: number;
}

/**
 * Columns are assigned on the padded times, so a short card never covers the one that follows it.
 * Expects `placed` sorted by start, as the layout engine returns it.
 */
export function assignDisplayColumns(placed: readonly PlacedEvent[], minimumMinutes: number): DisplayCard[] {
	const minimum = Math.min(MINUTES_IN_A_DAY, Math.max(1, minimumMinutes));
	const cards: DisplayCard[] = [];
	let cluster: DisplayCard[] = [];
	let clusterEnd = 0;
	let columnEnds: number[] = [];

	const closeCluster = (): void => {
		for (const card of cluster) {
			card.columnCount = columnEnds.length;
		}

		cluster = [];
		columnEnds = [];
	};

	for (const item of placed) {
		const displayStart = Math.min(item.startMinute, MINUTES_IN_A_DAY - minimum);
		const displayEnd = Math.max(item.endMinute, displayStart + minimum);

		if (displayStart >= clusterEnd) {
			closeCluster();
		}

		const freeColumn = columnEnds.findIndex((end) => end <= displayStart);
		const column = freeColumn === -1 ? columnEnds.length : freeColumn;
		const card: DisplayCard = { placed: item, displayStart, displayEnd, column, columnCount: 1 };

		columnEnds[column] = displayEnd;
		clusterEnd = Math.max(clusterEnd, displayEnd);
		cluster.push(card);
		cards.push(card);
	}

	closeCluster();

	return cards;
}
