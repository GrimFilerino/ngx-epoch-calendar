/*
 * Checks and times the built demo in headless Chrome. Build it first: npx ng build demo
 *
 *   node bench/bench.mjs                  checks, then every timing case
 *   node bench/bench.mjs --checks         correctness checks only
 *   node bench/bench.mjs --timings        timing cases only
 *   node bench/bench.mjs --json out.json  also write the results to a file
 *
 * CHROME_PATH overrides the browser. Exits with 1 when a check fails; timings never fail the run.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = fileURLToPath(new URL('../dist/demo/browser', import.meta.url));
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome-stable';
const DAY = '2026-12-22';
const CONTENT_TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon' };
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

const TIMING_CASES = [
	{ name: 'desktop, 30 min slots', interval: 30 },
	{ name: 'desktop, 5 min slots', interval: 5 },
	{ name: 'desktop, 30 min slots, 4x slower CPU', interval: 30, cpu: 4 },
	{ name: 'desktop, 5 min slots, 4x slower CPU', interval: 5, cpu: 4 },
	{ name: 'desktop, 5 min slots, availability', interval: 5, avail: 1 },
	{ name: 'desktop, 5 min slots, availability, 4x slower CPU', interval: 5, avail: 1, cpu: 4 },
	{ name: 'mobile, 30 min slots, 4x slower CPU', interval: 30, view: 'mobile', cpu: 4 },
];
const BOOKINGS = 4000;
const RESOURCES = 100;

function serveDemo() {
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, 'http://localhost');
		const file = join(ROOT, normalize(pathname === '/' ? '/index.html' : pathname));
		if (!file.startsWith(ROOT) || !existsSync(file)) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
		response.end(readFileSync(file));
	});
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function openDemo(browser, origin, viewport, params) {
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error)));
	await page.setViewport(viewport);
	await page.emulateTimezone('Europe/Stockholm');
	await page.goto(`${origin}/?${new URLSearchParams({ date: DAY, n: 0, ...params })}`, { waitUntil: 'load' });
	await page.waitForFunction(() => window.epochDemo);
	await nextPaint(page);
	return { page, errors };
}

const nextPaint = (page) =>
	page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50))));

/** Bookings on one lane, given as [title, start, end] in minutes of the day. */
async function setEvents(page, bookings, resourceId = 'resource-0') {
	await page.evaluate(
		(rows, day, resource) =>
			window.epochDemo.setEvents(
				rows.map(([title, start, end]) => ({
					id: title,
					title,
					resourceId: resource,
					slots: 1,
					startDate: new Date(new Date(`${day}T00:00:00`).getTime() + start * 60000),
					endDate: new Date(new Date(`${day}T00:00:00`).getTime() + end * 60000),
				})),
			),
		bookings,
		DAY,
		resourceId,
	);
	await nextPaint(page);
}

const readCards = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll('.epochx-event')].map((card) => {
			const { left, top, right, bottom, width, height } = card.getBoundingClientRect();
			return { id: card.dataset.eventId, left, top, right, bottom, width, height };
		}),
	);

function overlappingPairs(cards) {
	const pairs = [];
	cards.forEach((a, index) => {
		for (const b of cards.slice(index + 1)) {
			const apart = a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
			if (!apart) pairs.push(`${a.id}/${b.id}`);
		}
	});
	return pairs;
}

const OVERLAPPING_DAY = [
	['A', 600, 720],
	['B', 630, 690],
	['C', 660, 780],
	['D', 720, 840],
	['E', 840, 960],
];
const ORDERS = { sorted: [0, 1, 2, 3, 4], reversed: [4, 3, 2, 1, 0], shuffled: [3, 0, 4, 2, 1] };

async function checkOverlaps(browser, origin, view) {
	const viewport = view === 'mobile' ? PHONE : DESKTOP;
	const { page, errors } = await openDemo(browser, origin, viewport, { res: 4, view });
	const results = [];
	for (const [order, indexes] of Object.entries(ORDERS)) {
		await setEvents(page, indexes.map((index) => OVERLAPPING_DAY[index]));
		await scrollTo(page, 600 / 1440);
		const cards = await readCards(page);
		const pairs = overlappingPairs(cards);
		results.push({
			name: `${view}: no overlapping cards, ${order} input`,
			passed: cards.length === OVERLAPPING_DAY.length && pairs.length === 0,
			detail: `${cards.length}/5 cards, overlapping: ${pairs.join(', ') || 'none'}`,
		});
	}
	await page.close();
	return [...results, noErrors(`${view} overlaps`, errors)];
}

/** Scrolls the time axis to a fraction of the day, whichever direction it runs in. */
async function scrollTo(page, fraction) {
	await page.evaluate((part) => {
		const mobile = document.querySelector('.epochx-mobile-scroller');
		const scroller = mobile ?? document.querySelector('.epochx-timeline');
		if (mobile) scroller.scrollTop = scroller.scrollHeight * part - 40;
		else scroller.scrollLeft = scroller.scrollWidth * part - 40;
	}, fraction);
	await nextPaint(page);
}

async function checkPastMidnight(browser, origin) {
	const { page, errors } = await openDemo(browser, origin, DESKTOP, { res: 4 });
	await setEvents(page, [['hour', 1200, 1260], ['night', 1380, 1500]]);
	await scrollTo(page, 1);
	const cards = await readCards(page);
	const hour = cards.find((card) => card.id === 'hour');
	const night = cards.find((card) => card.id === 'night');
	await page.close();
	return [
		{
			name: 'desktop: a 23:00-01:00 booking fills 23:00-24:00',
			passed: !!hour && !!night && Math.abs(hour.width - night.width) <= 2,
			detail: `${night?.width ?? 'missing'}px, a one-hour card is ${hour?.width ?? 'missing'}px`,
		},
		noErrors('past midnight', errors),
	];
}

async function checkClicks(browser, origin, view) {
	const { page, errors } = await openDemo(browser, origin, view === 'mobile' ? PHONE : DESKTOP, { res: 4, view });
	await setEvents(page, [['clicked', 600, 720]]);
	await scrollTo(page, 600 / 1440);
	const takeClicks = () => page.evaluate(() => window.epochDemo.clicks.splice(0).map((click) => click.eventId));
	await page.click('.epochx-event');
	await nextPaint(page);
	const mouse = await takeClicks();
	await page.focus('.epochx-event');
	await page.keyboard.press('Enter');
	await nextPaint(page);
	const keyboard = await takeClicks();
	await page.close();
	return [
		{ name: `${view}: a click emits once`, passed: mouse.join() === 'clicked', detail: JSON.stringify(mouse) },
		{ name: `${view}: Enter emits once`, passed: keyboard.join() === 'clicked', detail: JSON.stringify(keyboard) },
		noErrors(`${view} clicks`, errors),
	];
}

/** Windowing must not lose a booking: scrolling over the whole day has to show every one of them. */
async function checkEveryBookingAppears(browser, origin) {
	const count = 600;
	const { page, errors } = await openDemo(browser, origin, DESKTOP, { res: 40 });
	const seen = await page.evaluate(async (bookings) => {
		const pause = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
		window.epochDemo.load(bookings);
		await pause();
		const scroller = document.querySelector('.epochx-timeline');
		const ids = new Set();
		for (let top = 0; top < scroller.scrollHeight; top += scroller.clientHeight / 2) {
			for (let left = 0; left < scroller.scrollWidth; left += scroller.clientWidth / 2) {
				scroller.scrollTo(left, top);
				await pause();
				await pause();
				document.querySelectorAll('.epochx-event').forEach((card) => ids.add(card.dataset.eventId));
			}
		}
		return ids.size;
	}, count);
	await page.close();
	return [
		{ name: 'desktop: scrolling shows every booking', passed: seen === count, detail: `${seen}/${count}` },
		noErrors('windowing', errors),
	];
}

async function checkMobileWidth(browser, origin, width) {
	const { page, errors } = await openDemo(browser, origin, { ...PHONE, width }, { res: 30, view: 'mobile' });
	await page.evaluate(() => window.epochDemo.load(600));
	await nextPaint(page);
	const { overflow, cards } = await page.evaluate(() => ({
		overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth,
		cards: document.querySelectorAll('.epochx-event').length,
	}));
	await page.close();
	return [
		{
			name: `mobile ${width}px: no sideways page scroll`,
			passed: overflow <= 0 && cards > 0,
			detail: `${overflow}px overflow, ${cards} cards`,
		},
		noErrors(`mobile ${width}px`, errors),
	];
}

const noErrors = (name, errors) => ({ name: `${name}: no page errors`, passed: errors.length === 0, detail: errors.join(' | ') });

async function runChecks(browser, origin) {
	const results = await Promise.all([
		checkOverlaps(browser, origin, 'desktop'),
		checkOverlaps(browser, origin, 'mobile'),
		checkPastMidnight(browser, origin),
		checkClicks(browser, origin, 'desktop'),
		checkClicks(browser, origin, 'mobile'),
		checkEveryBookingAppears(browser, origin),
		...[320, 390, 768].map((width) => checkMobileWidth(browser, origin, width)),
	]);
	return results.flat();
}

async function runTiming(browser, origin, { interval, avail = 0, view = 'desktop', cpu = 1 }) {
	const viewport = view === 'mobile' ? PHONE : DESKTOP;
	const { page } = await openDemo(browser, origin, viewport, { res: RESOURCES, interval, avail, view });
	await page.emulateCPUThrottling(cpu);
	const result = await page.evaluate(measure, BOOKINGS);
	await page.close();
	return result;
}

/** Runs in the page. */
async function measure(count) {
	const longTasks = [];
	new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((entry) => entry.duration))).observe({
		entryTypes: ['longtask'],
	});
	const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
	const painted = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
	const timed = async (action) => {
		const start = performance.now();
		action();
		await painted();
		await painted();
		return Math.round(performance.now() - start);
	};

	const load = await timed(() => window.epochDemo.load(count));
	await wait(300);
	const refetch = await timed(() => window.epochDemo.load(count, 'Refetched'));
	await wait(300);

	const scroller = document.querySelector('.epochx-mobile-scroller') ?? document.querySelector('.epochx-timeline');
	const frames = [];
	let most = document.querySelectorAll('.epochx-event').length;
	let last = performance.now();
	for (let step = 0; step < 60; step++) {
		scroller.scrollBy(20, 40);
		await new Promise((resolve) => requestAnimationFrame(resolve));
		const now = performance.now();
		frames.push(now - last);
		last = now;
		if (step % 10 === 0) most = Math.max(most, document.querySelectorAll('.epochx-event').length);
	}
	await wait(100);
	frames.sort((a, b) => a - b);
	return {
		load,
		refetch,
		scrollMedian: Math.round(frames[Math.floor(frames.length / 2)]),
		scrollP95: Math.round(frames[Math.floor(frames.length * 0.95)]),
		cardsInDom: most,
		longestTask: Math.round(Math.max(0, ...longTasks)),
	};
}

if (!existsSync(ROOT)) {
	console.error('dist/demo is missing. Build it first: npx ng build demo');
	process.exit(1);
}

const flags = process.argv.slice(2);
const server = await serveDemo();
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const report = { checks: [], timings: {} };

try {
	if (!flags.includes('--timings')) {
		report.checks = await runChecks(browser, origin);
		for (const { name, passed, detail } of report.checks) console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
	}
	if (!flags.includes('--checks')) {
		for (const { name, ...options } of TIMING_CASES) report.timings[name] = await runTiming(browser, origin, options);
		console.log(`\n${BOOKINGS} bookings, ${RESOURCES} resources; milliseconds`);
		console.table(report.timings);
	}
} finally {
	await browser.close();
	server.close();
}

const jsonFile = flags.includes('--json') ? flags[flags.indexOf('--json') + 1] : undefined;
if (jsonFile) writeFileSync(jsonFile, JSON.stringify(report, null, '\t'));
process.exitCode = report.checks.every((check) => check.passed) ? 0 : 1;
