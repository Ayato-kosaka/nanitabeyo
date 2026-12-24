/**
 * #2194 配席の計算（正本）。
 *
 * 【設計】
 * - «入るか» の判定は 1 本だけ。電話・ネット・AI・提携サイト・飛び込み・オフラインの端末が
 *   すべてここを呼ぶ。入口ごとに判定を持つと、上限の効かない入口が必ずできる。
 * - まず空いている卓に入れ、入らなければ **動かしてよい予約を動かして** 入れる。
 *   動かす数が少ない案から順に探す（店が見る差分を小さくするため）。
 * - 画面でも動くように、外部の計算サービスに頼らない純粋な関数にしてある。
 *   切れている間の端末も同じ答えを出せる。
 * - 最後の砦は DB の除外制約。ここが間違えても二重予約は保存されない。
 */

export type SeatingTable = {
	id: string;
	seatTypeId: string;
	minParty: number;
	maxParty: number;
	/** 小さいほど先に使う */
	priority: number;
	/** カウンターのように、席数の範囲で複数の組が座る */
	isShared: boolean;
	/** 早い時期はこの人数以上にだけ売る（availability.ts が使う。配席の計算は見ない） */
	earlyMinParty?: number | null;
};

export type SeatingTableGroup = {
	id: string;
	tableIds: readonly string[];
	minParty: number;
	maxParty: number;
	priority: number;
};

export type SeatingBooking = {
	id: string;
	partySize: number;
	startMs: number;
	endMs: number;
	tableIds: readonly string[];
	/** 席の種類の希望。無ければ null */
	seatTypeId: string | null;
	/** 動かすときに使える卓が限られているとき（個室だけのコースなど） */
	allowedTableIds?: ReadonlySet<string>;
	/** 着席済み・店員が固定・締めの後などで、動かしてはいけない */
	isFixed: boolean;
	/**
	 * できれば動かさない（提携サイトから来た予約）。卓を変えると、サイト側では取消に見える作りがある。
	 * ほかを動かしても入らないときだけ動かす
	 */
	isReluctant?: boolean;
};

export type SeatingBlock = { tableId: string | null; startMs: number; endMs: number };

export type SeatingRequest = {
	partySize: number;
	startMs: number;
	endMs: number;
	seatTypeId: string | null;
	/** この入口に売ってよい卓だけに限るとき */
	allowedTableIds?: ReadonlySet<string>;
};

export type SeatOption = {
	key: string;
	tableIds: readonly string[];
	seatTypeIds: readonly string[];
	minParty: number;
	maxParty: number;
	priority: number;
	isShared: boolean;
};

export type SeatingMove = { bookingId: string; from: readonly string[]; to: readonly string[] };

export type PlacementResult =
	| { ok: true; tableIds: readonly string[]; moves: readonly SeatingMove[] }
	| { ok: false; reason: "no_table_for_party" | "full" | "search_limit" };

export type SeatingLimits = {
	/** 1 件入れるために動かしてよい予約の数 */
	maxMoves: number;
	/** 探す手数の上限。超えたら «入らない» ではなく «調べ切れなかった» を返す */
	maxSteps: number;
};

/**
 * 動かす数を 2 までにした根拠（同じ申込みの列で実測）: 30 卓 3 通りの受け入れは 267 / 258 / 253 名で、
 * 数理最適化ソルバー（1 件 2 秒まで）の 266 / 257 / 254 名と並ぶ。4 や 6 に増やしても受け入れは
 * 増えず、1 件あたり 5〜10ms が 25〜140ms になり、店が見る差分だけが増えた。
 */
export const DEFAULT_SEATING_LIMITS: SeatingLimits = { maxMoves: 2, maxSteps: 20_000 };

export function buildSeatOptions(
	tables: readonly SeatingTable[],
	groups: readonly SeatingTableGroup[] = [],
): SeatOption[] {
	const byId = new Map(tables.map((table) => [table.id, table]));
	const options: SeatOption[] = tables.map((table) => ({
		key: table.id,
		tableIds: [table.id],
		seatTypeIds: [table.seatTypeId],
		minParty: table.minParty,
		maxParty: table.maxParty,
		priority: table.priority,
		isShared: table.isShared,
	}));
	for (const group of groups) {
		const members = group.tableIds.map((id) => byId.get(id));
		// 使えなくなった卓を含む組は、組ごと使えない
		if (members.length < 2 || members.some((member) => !member || member.isShared)) continue;
		options.push({
			key: group.id,
			tableIds: [...group.tableIds],
			seatTypeIds: [...new Set(members.map((member) => member!.seatTypeId))],
			minParty: group.minParty,
			maxParty: group.maxParty,
			priority: group.priority,
			isShared: false,
		});
	}
	return options;
}

type Item = {
	id: string;
	partySize: number;
	startMs: number;
	endMs: number;
	seatTypeId: string | null;
	isFixed: boolean;
	isReluctant?: boolean;
	allowedTableIds?: ReadonlySet<string>;
};

/** 探索の残り手数と、«できれば動かさない» 予約まで動かしてよいか */
type Budget = { steps: number; movesReluctant: boolean };

const overlaps = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) =>
	a.startMs < b.endMs && b.startMs < a.endMs;

const REQUEST_ID = "\u0000request";
const NONE: ReadonlySet<string> = new Set();

/**
 * ある日の卓の状態。1 件ずつ入れて、次の判定に使える。
 */
export class SeatingPlan {
	private readonly options: readonly SeatOption[];
	private readonly tables: ReadonlyMap<string, SeatingTable>;
	private readonly blocks: readonly SeatingBlock[];
	private readonly occupants = new Map<string, Set<Item>>();
	private readonly placed = new Map<string, { item: Item; tableIds: readonly string[] }>();
	private readonly optionsByNeed = new Map<string, readonly SeatOption[]>();
	private readonly optionsByAllowed = new WeakMap<ReadonlySet<string>, Map<string, readonly SeatOption[]>>();

	constructor(input: {
		tables: readonly SeatingTable[];
		groups?: readonly SeatingTableGroup[];
		blocks?: readonly SeatingBlock[];
		bookings: readonly SeatingBooking[];
	}) {
		this.tables = new Map(input.tables.map((table) => [table.id, table]));
		this.options = buildSeatOptions(input.tables, input.groups);
		this.blocks = input.blocks ?? [];
		for (const booking of input.bookings) {
			if (booking.tableIds.length === 0) continue;
			this.put(booking, booking.tableIds);
		}
	}

	assignmentOf(bookingId: string): readonly string[] | undefined {
		return this.placed.get(bookingId)?.tableIds;
	}

	/** 条件に合う卓の ID。席の種類や早い時期の最低人数で «売ってよい卓» を絞るときに使う */
	tableIdsWhere(predicate: (table: SeatingTable) => boolean): string[] {
		return [...this.tables.values()].filter(predicate).map((table) => table.id);
	}

	/** 誰も動かさずにそのまま使える卓の数。«残りわずか» の表示と、店のための取り置きの判定に使う */
	countOpen(request: SeatingRequest): number {
		const item: Item = { id: REQUEST_ID, isFixed: false, ...request };
		const budget: Budget = { steps: 0, movesReluctant: false };
		return this.eligible(item).filter(
			(option) => option.tableIds.length === 1 && this.conflicts(item, option, 0, NONE, budget) !== null,
		).length;
	}

	/** 状態は変えずに、入るかどうかと、入れるために動かすものを返す */
	tryPlace(request: SeatingRequest, limits: SeatingLimits = DEFAULT_SEATING_LIMITS): PlacementResult {
		const item: Item = { id: REQUEST_ID, isFixed: false, ...request };
		if (this.eligible(item).length === 0) return { ok: false, reason: "no_table_for_party" };
		const budget: Budget = { steps: limits.maxSteps, movesReluctant: false };
		let hasReluctant = false;
		for (const { item: other } of this.placed.values()) {
			if (other.isReluctant && !other.isFixed) hasReluctant = true;
		}
		for (const movesReluctant of hasReluctant ? [false, true] : [false]) {
			budget.movesReluctant = movesReluctant;
			// 動かす数が少ない案から順に試す
			for (let allowed = movesReluctant ? 1 : 0; allowed <= limits.maxMoves; allowed++) {
				const before = new Map<string, readonly string[]>();
				const found = this.search([item], allowed, new Set([item.id]), before, budget);
				if (found) {
					const tableIds = this.placed.get(item.id)!.tableIds;
					const moves: SeatingMove[] = [];
					for (const [bookingId, from] of before) {
						const to = this.placed.get(bookingId)!.tableIds;
						if (!sameTables(from, to)) moves.push({ bookingId, from, to });
					}
					this.restore(item.id, before);
					return { ok: true, tableIds, moves };
				}
				if (budget.steps <= 0) return { ok: false, reason: "search_limit" };
				if (allowed === 0 && !movesReluctant && this.isPackedFor(request)) return { ok: false, reason: "full" };
			}
		}
		return { ok: false, reason: "full" };
	}

	/**
	 * 誰をどう動かしても入らないと、数えるだけで言い切れるか。
	 *
	 * 満席の時刻は、動かし方を全部試すと 1 つ 5ms かかり、混む日の空きの一覧だけで 0.1 秒を超える。
	 * ある瞬間に «s 名以上の組» を座らせられる席の数と、いま座っている s 名以上の組の数を比べる。
	 * 言い切れないときは false（ふつうに探す）。店の人が重ねて入れた組は、別の席が要るとは限らないので数えない。
	 */
	isPackedFor(request: Pick<SeatingRequest, "partySize" | "startMs" | "endMs">): boolean {
		const { partySize, startMs, endMs } = request;
		const tables = [...this.tables.values()];
		const near = [...this.placed.values()].filter(({ item }) => overlaps(item, request));
		const moments = new Set([
			startMs,
			...near.map(({ item }) => item.startMs).filter((ms) => ms > startMs && ms < endMs),
		]);
		const sizes = new Set([1, partySize, ...tables.map((t) => t.maxParty + 1).filter((size) => size <= partySize)]);
		for (const size of sizes) {
			// 小さい卓だけをつないで作る席。同時に全部は使えないこともあるが、多めに数えておく
			const joined = this.options.filter(
				(option) =>
					option.tableIds.length > 1 &&
					option.maxParty >= size &&
					option.tableIds.every((id) => this.tables.get(id)!.maxParty < size),
			).length;
			const rooms = new Map(
				tables.flatMap(({ id, maxParty, isShared }) =>
					maxParty < size ? [] : [[id, isShared ? Math.floor(maxParty / size) : 1] as const],
				),
			);
			const parties = near.flatMap(({ item, tableIds }) => {
				const seats = tableIds.filter((id) => rooms.has(id));
				return item.partySize < size || seats.length === 0 ? [] : [{ item, seats }];
			});
			for (const at of moments) {
				const left = new Map(rooms);
				for (const block of this.blocks) {
					if (at < block.startMs || block.endMs <= at) continue;
					if (block.tableId === null) return true;
					left.delete(block.tableId);
				}
				let room = joined;
				for (const count of left.values()) room += count;
				for (const { item, seats } of parties) {
					if (at < item.startMs || item.endMs <= at || !seats.every((id) => left.get(id))) continue;
					for (const id of seats) left.set(id, left.get(id)! - 1);
					room -= 1;
				}
				if (room < 1) return true;
			}
		}
		return false;
	}

	/** tryPlace の結果を反映する */
	apply(booking: Omit<SeatingBooking, "tableIds">, result: Extract<PlacementResult, { ok: true }>): void {
		const moving = result.moves.map((move) => ({ move, item: this.placed.get(move.bookingId)!.item }));
		for (const { move } of moving) this.take(move.bookingId);
		for (const { move, item } of moving) this.put(item, move.to);
		this.put(booking, result.tableIds);
	}

	remove(bookingId: string): void {
		if (this.placed.has(bookingId)) this.take(bookingId);
	}

	/**
	 * 待っている予約を順に入れて、探索の間だけ動かしたものを元へ戻せるようにする。
	 * 一度この探索で置いたものは動かさない（同じ 2 件が入れ替わり続けるのを防ぐ）。
	 */
	private search(
		pending: readonly Item[],
		movesLeft: number,
		settled: Set<string>,
		before: Map<string, readonly string[]>,
		budget: Budget,
	): boolean {
		if (pending.length === 0) return true;
		const [item, ...rest] = pending;
		for (const option of this.eligible(item)) {
			if (budget.steps-- <= 0) return false;
			const conflicts = this.conflicts(item, option, movesLeft, settled, budget);
			if (!conflicts) continue;
			const removed = conflicts.map((conflict) => {
				const tableIds = this.take(conflict.id);
				const isNew = !before.has(conflict.id);
				if (isNew) before.set(conflict.id, tableIds);
				settled.add(conflict.id);
				return { conflict, tableIds, isNew };
			});
			this.put(item, option.tableIds);
			if (this.search([...conflicts, ...rest], movesLeft - conflicts.length, settled, before, budget)) return true;
			this.take(item.id);
			for (const { conflict, tableIds, isNew } of removed) {
				this.put(conflict, tableIds);
				settled.delete(conflict.id);
				if (isNew) before.delete(conflict.id);
			}
		}
		return false;
	}

	/** この席に入れるために退いてもらう予約。退かせないものがあれば null */
	private conflicts(
		item: Item,
		option: SeatOption,
		movesLeft: number,
		settled: ReadonlySet<string>,
		budget: Budget,
	): Item[] | null {
		for (const block of this.blocks) {
			if (!overlaps(block, item)) continue;
			if (block.tableId === null || option.tableIds.includes(block.tableId)) return null;
		}
		const found: Item[] = [];
		for (const tableId of option.tableIds) {
			const occupants = [...(this.occupants.get(tableId) ?? [])].filter((other) => overlaps(other, item));
			if (occupants.length === 0) continue;
			const table = this.tables.get(tableId);
			if (table?.isShared) {
				// 席数で数える席は、動かして空けることまではしない（1 組ずつの影響が読めないため）
				if (peakSeats(occupants, item) + item.partySize > table.maxParty) return null;
				continue;
			}
			for (const occupant of occupants) {
				if (occupant.isFixed || settled.has(occupant.id)) return null;
				if (occupant.isReluctant && !budget.movesReluctant) return null;
				if (!found.includes(occupant)) found.push(occupant);
				if (found.length > movesLeft) return null;
			}
		}
		// 大きい組ほど行き先が少ないので、先に決める
		return found.sort((a, b) => b.partySize - a.partySize || a.startMs - b.startMs || compare(a.id, b.id));
	}

	/** 座れる席を «無駄が少ない順» に並べたもの */
	private eligible(item: Item): readonly SeatOption[] {
		let cache = this.optionsByNeed;
		if (item.allowedTableIds) {
			const found = this.optionsByAllowed.get(item.allowedTableIds);
			cache = found ?? new Map();
			if (!found) this.optionsByAllowed.set(item.allowedTableIds, cache as Map<string, readonly SeatOption[]>);
		}
		const key = `${item.partySize}|${item.seatTypeId ?? ""}`;
		const cached = cache.get(key);
		if (cached) return cached;
		const result = this.options
			.filter(
				(option) =>
					option.minParty <= item.partySize &&
					item.partySize <= option.maxParty &&
					(item.seatTypeId === null || option.seatTypeIds.every((id) => id === item.seatTypeId)) &&
					(!item.allowedTableIds || option.tableIds.every((id) => item.allowedTableIds!.has(id))),
			)
			.sort(
				(a, b) =>
					waste(a, item.partySize) - waste(b, item.partySize) ||
					a.tableIds.length - b.tableIds.length ||
					a.priority - b.priority ||
					compare(a.key, b.key),
			);
		cache.set(key, result);
		return result;
	}

	private put(item: Item, tableIds: readonly string[]): void {
		for (const tableId of tableIds) {
			let set = this.occupants.get(tableId);
			if (!set) this.occupants.set(tableId, (set = new Set()));
			set.add(item);
		}
		this.placed.set(item.id, { item, tableIds });
	}

	private take(id: string): readonly string[] {
		const { item, tableIds } = this.placed.get(id)!;
		for (const tableId of tableIds) this.occupants.get(tableId)!.delete(item);
		this.placed.delete(id);
		return tableIds;
	}

	private restore(requestId: string, before: ReadonlyMap<string, readonly string[]>): void {
		this.take(requestId);
		const items = [...before].map(([id, tableIds]) => {
			const { item } = this.placed.get(id)!;
			this.take(id);
			return { item, tableIds };
		});
		for (const { item, tableIds } of items) this.put(item, tableIds);
	}
}

/** 席数で数える席は、残りの席が無駄にならないので 0 とみなす */
const waste = (option: SeatOption, partySize: number) => (option.isShared ? 0 : option.maxParty - partySize);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sameTables = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && [...a].sort().every((id, i) => id === [...b].sort()[i]);

/** その時間帯の中で、同時に座っている人数の最大 */
function peakSeats(occupants: readonly Item[], within: { startMs: number; endMs: number }): number {
	const starts = [within.startMs, ...occupants.map((o) => o.startMs).filter((ms) => ms > within.startMs)];
	let peak = 0;
	for (const at of starts) {
		let seats = 0;
		for (const o of occupants) if (o.startMs <= at && at < o.endMs) seats += o.partySize;
		if (seats > peak) peak = seats;
	}
	return peak;
}
