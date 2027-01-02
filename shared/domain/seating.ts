/**
 * #2194 配席の計算（正本）。
 *
 * 【設計】
 * - «入るか» の判定は 1 本だけ。電話・ネット・AI・提携サイト・飛び込み・オフラインの端末が
 *   すべてここを呼ぶ。入口ごとに判定を持つと、上限の効かない入口が必ずできる。
 * - まず空いている卓に入れ、入らなければ **動かしてよい予約を動かして** 入れる。
 *   動かす数が少ない案から順に探す（店が見る差分を小さくするため）。
 * - 卓は «余る席数 → 連結数 → 優先順 → 前後の空き時間（短い順）→ 卓の ID» で選ぶ（#2298）。
 *   空き時間を先に見ると、大きい卓を少人数で使ってしまう。最後に ID で決めるのは、
 *   端末と API が必ず同じ卓を選ぶようにするため。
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
	/** 調べる席と、カウンターから退いてもらう組み合わせの数の上限。超えたら «入らない» ではなく «調べ切れなかった» を返す */
	maxSteps: number;
};

/**
 * 動かす数を 2 までにした根拠（同じ申込みの列で実測）: 30 卓 3 通りの受け入れは 267 / 258 / 253 名で、
 * 数理最適化ソルバー（1 件 2 秒まで）の 266 / 257 / 254 名と並ぶ。4 や 6 に増やしても受け入れは
 * 増えず、1 件あたり 5〜10ms が 25〜140ms になり、店が見る差分だけが増えた。
 *
 * #2298 【性能】手数の上限は、入る時刻を «調べ切れなかった» と答えないための値。混む日の模擬データ（4 名卓は
 * 2 卓ずつ連結）で、調べ終えるまでの手数は、150 卓で最大 600、300 卓とカウンター 30 席で 5,000 だった。
 * カウンターから退いてもらう組み合わせは、500 席・同時に 150 組でも 11,000 通りで、上限の中に収まる。
 *
 * 【対象の規模】応答時間を確かめているのは、200 卓とカウンター 30 席まで（ledger/__tests__/speed.test.ts）。
 * 300 卓でも答えは変わらないが、満席に近い日の 1 日ぶんの空席の一覧は 200 卓の約 2 倍の時間がかかる。
 */
export const DEFAULT_SEATING_LIMITS: SeatingLimits = { maxMoves: 2, maxSteps: 100_000 };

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

/** 余る席数・連結数・優先順が同じ席に、同じ順位を付けたもの */
type RankedOption = { option: SeatOption; rank: number };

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

/** ある予約から見た席 1 つ */
type Candidate = {
	option: SeatOption;
	/** 余る席数・連結数・優先順が同じ席は、同じ順位 */
	rank: number;
	/** 前後の空き時間。同じ順位の中では短い席から使う */
	gapMs: number;
	/** 同じ時間にその席を使っている予約 */
	occupants: readonly Item[];
	/** 席数で数える席だけ。だれかが座り始める時刻ごとの、座っている人数 */
	crowd: readonly Crowd[];
	/** 席数で数える席だけ。退いてもらう組み合わせを、動かせる数ごとに覚えておく（departuresFromShared） */
	departures?: Map<string, readonly Item[][]>;
};
type Crowd = { atMs: number; seats: number };
type Candidates = {
	/** 使う順 */
	all: readonly Candidate[];
	/** だれも使っていない席と、席数で数える席 */
	open: readonly Candidate[];
	/** 予約の ID → その予約が使っている席 */
	byOccupant: ReadonlyMap<string, readonly Candidate[]>;
};

/**
 * 1 組目の行き先。swap は、1 組目が居た卓のほかに行き先の無い 2 組目。その卓には入れる予約が座るので、
 * 2 組目の時間が入れる予約と重なれば、この席は使えない
 */
type Relay = { candidate: Candidate; swap?: Item };

/** 1 回の探索の途中経過。卓の状態（occupants・placed）は書き換えず、差分だけをここに持つ */
type Trial = {
	steps: number;
	/** «できれば動かさない» 予約まで動かしてよいか */
	movesReluctant: boolean;
	/** 元の席を離れた予約と、これから入れる予約 */
	lifted: Set<string>;
	/** この探索で決めた席 */
	seated: Map<string, { item: Item; tableIds: readonly string[] }>;
};

const overlaps = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) =>
	a.startMs < b.endMs && b.startMs < a.endMs;

const REQUEST_ID = "\u0000request";
const NOBODY: ReadonlySet<string> = new Set();
const NONE: readonly never[] = [];
/** これより長い空き時間は、どれも «次の組がゆっくり入れる» ので同じとみなす */
const LONG_GAP_MS = 4 * 3_600_000;

/**
 * ある日の卓の状態。1 件ずつ入れて、次の判定に使える。
 */
export class SeatingPlan {
	private readonly options: readonly SeatOption[];
	private readonly tables: ReadonlyMap<string, SeatingTable>;
	private readonly blocks: readonly SeatingBlock[];
	private readonly occupants = new Map<string, Set<Item>>();
	private readonly placed = new Map<string, { item: Item; tableIds: readonly string[] }>();
	private readonly optionsByNeed = new Map<string, readonly RankedOption[]>();
	private readonly optionsByAllowed = new WeakMap<ReadonlySet<string>, Map<string, readonly RankedOption[]>>();
	/** 卓の ID → その卓を使う席（連結を含む） */
	private readonly optionsByTable = new Map<string, SeatOption[]>();
	/** 置いてある予約ごとの candidatesOf・relaysOf・hasRoom の答え。卓の状態を変えたら捨てる */
	private readonly candidatesById = new Map<string, Candidates>();
	private readonly relaysById = new Map<string, readonly Relay[]>();
	private readonly roomById = new Map<string, boolean>();

	constructor(input: {
		tables: readonly SeatingTable[];
		groups?: readonly SeatingTableGroup[];
		blocks?: readonly SeatingBlock[];
		bookings: readonly SeatingBooking[];
	}) {
		this.tables = new Map(input.tables.map((table) => [table.id, table]));
		this.options = buildSeatOptions(input.tables, input.groups);
		for (const option of this.options) {
			for (const id of option.tableIds) {
				const known = this.optionsByTable.get(id);
				if (known) known.push(option);
				else this.optionsByTable.set(id, [option]);
			}
		}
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
		const item: Item = { ...request, id: REQUEST_ID, isFixed: false };
		const trial = newTrial(0);
		return this.candidatesOf(item).open.filter(
			(candidate) => candidate.option.tableIds.length === 1 && this.departuresFor(item, candidate, 0, trial).length > 0,
		).length;
	}

	/** 状態は変えずに、入るかどうかと、入れるために動かすものを返す */
	tryPlace(request: SeatingRequest, limits: SeatingLimits = DEFAULT_SEATING_LIMITS): PlacementResult {
		const item: Item = { ...request, id: REQUEST_ID, isFixed: false };
		if (this.eligible(item).length === 0) return { ok: false, reason: "no_table_for_party" };
		const trial = newTrial(limits.maxSteps);
		trial.lifted.add(item.id);
		const candidates = this.candidatesOf(item);
		let hasReluctant = false;
		for (const { item: other } of this.placed.values()) {
			if (other.isReluctant && !other.isFixed) hasReluctant = true;
		}
		for (const movesReluctant of hasReluctant ? [false, true] : [false]) {
			trial.movesReluctant = movesReluctant;
			// 動かす数が少ない案から順に試す
			for (let allowed = movesReluctant ? 1 : 0; allowed <= limits.maxMoves; allowed++) {
				if (this.search([item], allowed, trial, candidates)) {
					const { tableIds } = trial.seated.get(item.id)!;
					trial.seated.delete(item.id);
					const moves = [...trial.seated].map(([bookingId, { tableIds: to }]) => ({
						bookingId,
						from: this.placed.get(bookingId)!.tableIds,
						to,
					}));
					return { ok: true, tableIds, moves };
				}
				if (trial.steps <= 0) return { ok: false, reason: "search_limit" };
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
	 * 待っている予約を順に入れる。入ったら trial.seated に席が残る。
	 * 一度この探索で置いたものは動かさない（同じ 2 件が入れ替わり続けるのを防ぐ）。
	 */
	private search(
		pending: readonly Item[],
		movesLeft: number,
		trial: Trial,
		candidates = pending.length === 0 ? null : this.candidatesOf(pending[0]),
	): boolean {
		if (!candidates) return true;
		const [item, ...rest] = pending;
		for (const candidate of this.worthTrying(item, candidates, movesLeft, trial, rest.length === 0)) {
			if (trial.steps-- <= 0) return false;
			for (const leaving of this.departuresFor(item, candidate, movesLeft, trial)) {
				trial.seated.set(item.id, { item, tableIds: candidate.option.tableIds });
				for (const other of leaving) trial.lifted.add(other.id);
				const left = movesLeft - leaving.length;
				const canGoOn = left > 0 || leaving.every((other) => this.canSettle(other, trial.lifted, trial.seated));
				if (canGoOn && this.search([...leaving, ...rest], left, trial)) return true;
				for (const other of leaving) trial.lifted.delete(other.id);
				trial.seated.delete(item.id);
			}
		}
		return false;
	}

	/**
	 * これから調べる席。入らないと分かっている席は、探す前に外す（使う順は変えない）。
	 *
	 * #2298 【性能】«1 組目を移す → 移った先の 2 組目も移す» を卓の組み合わせの数だけ調べると、卓数の 2 乗の手数になり、
	 * 連結のある 150 卓の店舗では 1 日ぶんの空席の一覧に 0.4 秒を超えた。混む日は、2 組目の行き先がほとんど無い。
	 */
	private worthTrying(
		item: Item,
		candidates: Candidates,
		movesLeft: number,
		{ lifted, seated }: Trial,
		isLast: boolean,
	): readonly Candidate[] {
		if (movesLeft === 0) return vacatedOf(candidates, lifted);
		// 離れた予約がこの 1 組だけのとき（lifted は、入れる予約とこの組）に限り、前に調べた答えを使える
		if (movesLeft > 1 || !isLast || lifted.size !== 2 || !this.placed.has(item.id)) return candidates.all;
		const request = seated.get(REQUEST_ID)!.item;
		return this.relaysOf(item, candidates).flatMap(({ candidate, swap }) =>
			swap && overlaps(swap, request) ? [] : [candidate],
		);
	}

	/** 1 組目の行き先のうち、そこにいる 2 組目にも行き先がある席。同じ日のほかの時刻でも使い回す */
	private relaysOf(item: Item, { all }: Candidates): readonly Relay[] {
		const known = this.relaysById.get(item.id);
		if (known) return known;
		const own = this.placed.get(item.id)!.tableIds;
		const isOnOneTable = own.length === 1 && !this.tables.get(own[0])?.isShared;
		const seat = { item, tableIds: NONE as readonly string[] };
		const seated = new Map([[item.id, seat]]);
		const found: Relay[] = [];
		for (const candidate of all) {
			const { option, occupants } = candidate;
			if (option.isShared || occupants.length === 0) found.push({ candidate });
			if (option.isShared || occupants.length !== 1) continue;
			const [next] = occupants;
			seat.tableIds = option.tableIds;
			if (this.canSettle(next, new Set([next.id]), seated)) found.push({ candidate });
			else if (this.canSettle(next, new Set([next.id, item.id]), seated)) {
				found.push({ candidate, swap: isOnOneTable ? next : undefined });
			}
		}
		this.relaysById.set(item.id, found);
		return found;
	}

	/**
	 * この予約が、これ以上だれも移さずに座れる席があるか。離れた予約（lifted）の席も、空いた席として見る。
	 * 無いと言い切れるときだけ false を返す（席数で数える席は、この探索で座った組を数えない）。
	 */
	canSettle(item: Item, lifted: ReadonlySet<string>, seated: Trial["seated"]): boolean {
		if (this.hasRoom(item)) return true;
		for (const id of lifted) {
			for (const tableId of this.placed.get(id)?.tableIds ?? NONE) {
				// 使えなくなった卓に残っている予約もある
				for (const option of this.optionsByTable.get(tableId) ?? NONE) {
					if (!option.isShared && isTaken(option, item, seated)) continue;
					if (this.isUsable(option, item) && this.isFree(option, item, lifted)) return true;
				}
			}
		}
		return false;
	}

	/** だれも移さなくても、いまの席のほかに空いている席があるか */
	private hasRoom(item: Item): boolean {
		const known = this.roomById.get(item.id);
		if (known !== undefined) return known;
		const own = this.placed.get(item.id)?.tableIds ?? NONE;
		const found = this.eligible(item).some(
			({ option }) =>
				!own.some((id) => option.tableIds.includes(id)) &&
				this.isUsable(option, item) &&
				this.isFree(option, item, NOBODY),
		);
		this.roomById.set(item.id, found);
		return found;
	}

	/** 席の条件に合い、止めた時間と重ならず、いまと同じカウンターではない席か */
	private isUsable(option: SeatOption, item: Item): boolean {
		return (
			fitsParty(option, item) &&
			!(option.isShared && this.placed.get(item.id)?.tableIds.includes(option.tableIds[0])) &&
			!this.blocks.some(
				(block) => overlaps(block, item) && (block.tableId === null || option.tableIds.includes(block.tableId)),
			)
		);
	}

	/** 離れた予約（lifted）を除くと、その時間に空いている席か。席数で数える席は、残りの席数で見る */
	private isFree(option: SeatOption, item: Item, lifted: ReadonlySet<string>): boolean {
		const stays = (other: Item) => overlaps(other, item) && other.id !== item.id && !lifted.has(other.id);
		if (option.isShared) {
			const staying = [...(this.occupants.get(option.tableIds[0]) ?? [])].filter(stays);
			return crowdOf(staying, item).every(({ seats }) => seats + item.partySize <= option.maxParty);
		}
		for (const tableId of option.tableIds) {
			for (const other of this.occupants.get(tableId) ?? NONE) if (stays(other)) return false;
		}
		return true;
	}

	/**
	 * この席に入れるために退いてもらう予約の組み合わせ。退いてもらう必要が無ければ空の組が 1 つ、
	 * 入れられなければ 1 つも無い。
	 */
	private departuresFor(item: Item, candidate: Candidate, movesLeft: number, trial: Trial): readonly Item[][] {
		const { option } = candidate;
		const canMove = (other: Item) => !other.isFixed && (!other.isReluctant || trial.movesReluctant);
		if (option.isShared) return this.departuresFromShared(item, candidate, movesLeft, trial, canMove);
		const leaving: Item[] = [];
		for (const other of candidate.occupants) {
			if (trial.lifted.has(other.id)) continue;
			if (leaving.length === movesLeft || !canMove(other)) return [];
			leaving.push(other);
		}
		return isTaken(option, item, trial.seated) ? [] : [leaving.sort(byFewestOptions)];
	}

	/**
	 * #2298 【設計】カウンターは席数で数えるので、足りない席数が空く «最も少ない組» を選ぶ。退いた組は
	 * テーブル席と、別のカウンターを探す。同じカウンターの中の移動は、空く席数が変わらないため行わない（isUsable）。
	 *
	 * 【性能】座っている人数は席ごとに 1 度だけ数え（crowd）、組み合わせは席が足りない時刻だけで判定する。
	 * 席数の多いカウンターには同じ時間に数十組が座るので、組み合わせごとに全員を数え直すと、1 日ぶんの空席の
	 * 一覧に 1 秒を超える。調べた組み合わせも手数に数え、探索の上限で止まるようにする。
	 */
	departuresFromShared(
		item: Item,
		candidate: Candidate,
		movesLeft: number,
		trial: Trial,
		canMove: (other: Item) => boolean,
	): readonly Item[][] {
		const { option } = candidate;
		const departures = (candidate.departures ??= new Map<string, readonly Item[][]>());
		const isHere = ({ item: other, tableIds }: { item: Item; tableIds: readonly string[] }) =>
			tableIds.includes(option.tableIds[0]) && overlaps(other, item);
		const settled = [...trial.seated.values()].filter(isHere).map(({ item: other }) => other);
		const lifted = [...trial.lifted].flatMap((id) => {
			const from = id === item.id ? undefined : this.placed.get(id);
			return from && isHere(from) ? [from.item] : [];
		});
		// この探索でだれもこの席を出入りしていなければ、答えは前に調べたときと同じ
		const isUntouched = settled.length === 0 && lifted.length === 0;
		const key = `${movesLeft}|${trial.movesReluctant}`;
		const known = isUntouched ? departures.get(key) : undefined;
		if (known) return known;
		const shortages = shortagesOf(candidate, option.maxParty - item.partySize, item, { settled, lifted });
		const movable =
			movesLeft === 0 ? [] : candidate.occupants.filter((other) => !lifted.includes(other) && canMove(other));
		const found = shortages.length === 0 ? [[]] : leastDepartures(movable, shortages, movesLeft, trial);
		if (isUntouched && trial.steps > 0) departures.set(key, found);
		return found;
	}

	/**
	 * ある予約が使える席を、使う順に並べる。動かせない予約・止めた時間と重なる席は、探す前に外す。
	 *
	 * 【性能】席ごとに «だれが使っているか» を 1 度だけ調べ、同じ予約の 2 回目からは使い回す。
	 * 1 日分の空き時刻の一覧は、同じ予約の行き先を何百回も調べる。
	 */
	private candidatesOf(item: Item): Candidates {
		const cached = this.candidatesById.get(item.id);
		if (cached) return cached;
		const all: Candidate[] = [];
		for (const { option, rank } of this.eligible(item)) {
			if (!this.isUsable(option, item)) continue;
			const occupants = this.occupantsOf(option, item);
			if (!option.isShared && occupants.some((other) => other.isFixed)) continue;
			const crowd = option.isShared ? crowdOf(occupants, item) : NONE;
			all.push({ option, rank, gapMs: this.gapOf(option, item), occupants, crowd });
		}
		all.sort(inOrder);
		const byOccupant = new Map<string, Candidate[]>();
		for (const candidate of all) {
			if (candidate.option.isShared) continue;
			for (const { id } of candidate.occupants) {
				const known = byOccupant.get(id);
				if (known) known.push(candidate);
				else byOccupant.set(id, [candidate]);
			}
		}
		const open = all.filter(({ option, occupants }) => option.isShared || occupants.length === 0);
		const candidates = { all, open, byOccupant };
		if (item.id !== REQUEST_ID) this.candidatesById.set(item.id, candidates);
		return candidates;
	}

	/** 同じ時間にその席を使っている予約（自分を除く） */
	private occupantsOf(option: SeatOption, item: Item): readonly Item[] {
		let found: Item[] | null = null;
		for (const tableId of option.tableIds) {
			for (const other of this.occupants.get(tableId) ?? NONE) {
				if (!overlaps(other, item) || other.id === item.id) continue;
				if (!found) found = [other];
				else if (!found.includes(other)) found.push(other);
			}
		}
		return found ?? NONE;
	}

	/**
	 * #2298 その席の «直前の予約が終わってから» と «直後の予約が始まるまで» の短いほう。
	 * 短い席から使うと、次の組が入れない半端な時間が残りにくい。席数で数える席は空き時間が残らないので 0。
	 */
	gapOf(option: SeatOption, item: Item): number {
		if (option.isShared) return 0;
		let total = 0;
		for (const tableId of option.tableIds) {
			let gap = LONG_GAP_MS;
			for (const other of this.occupants.get(tableId) ?? NONE) {
				if (other.id === item.id) continue;
				if (other.endMs <= item.startMs) gap = Math.min(gap, item.startMs - other.endMs);
				else if (item.endMs <= other.startMs) gap = Math.min(gap, other.startMs - item.endMs);
			}
			total += gap;
		}
		return total;
	}

	/** 座れる席を «無駄が少ない順» に並べたもの */
	private eligible(item: Item): readonly RankedOption[] {
		let cache = this.optionsByNeed;
		if (item.allowedTableIds) {
			const found = this.optionsByAllowed.get(item.allowedTableIds);
			cache = found ?? new Map();
			if (!found) this.optionsByAllowed.set(item.allowedTableIds, cache as Map<string, readonly RankedOption[]>);
		}
		const key = `${item.partySize}|${item.seatTypeId ?? ""}`;
		const cached = cache.get(key);
		if (cached) return cached;
		const byWaste = (a: SeatOption, b: SeatOption) =>
			waste(a, item.partySize) - waste(b, item.partySize) ||
			a.tableIds.length - b.tableIds.length ||
			a.priority - b.priority;
		let rank = 0;
		const result = this.options
			.filter((option) => fitsParty(option, item))
			.sort(byWaste)
			.map((option, i, sorted) => {
				if (i > 0 && byWaste(sorted[i - 1], option) !== 0) rank += 1;
				return { option, rank };
			});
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
		this.forget();
	}

	private forget(): void {
		this.candidatesById.clear();
		this.relaysById.clear();
		this.roomById.clear();
	}

	private take(id: string): void {
		const { item, tableIds } = this.placed.get(id)!;
		for (const tableId of tableIds) this.occupants.get(tableId)!.delete(item);
		this.placed.delete(id);
		this.forget();
	}
}

/** この探索で先に決めた組が、同じ時間にその卓を使うか */
function isTaken({ tableIds }: SeatOption, item: Item, seated: Trial["seated"]): boolean {
	for (const other of seated.values()) {
		if (overlaps(other.item, item) && other.tableIds.some((id) => tableIds.includes(id))) return true;
	}
	return false;
}

/** 人数・席種・使ってよい卓の条件に合う席か */
const fitsParty = (option: SeatOption, { partySize, seatTypeId, allowedTableIds }: Item) =>
	option.minParty <= partySize &&
	partySize <= option.maxParty &&
	(seatTypeId === null || option.seatTypeIds.every((id) => id === seatTypeId)) &&
	(!allowedTableIds || option.tableIds.every((id) => allowedTableIds.has(id)));

const inOrder = (a: Candidate, b: Candidate) =>
	a.rank - b.rank || a.gapMs - b.gapMs || compare(a.option.key, b.option.key);

/**
 * これ以上は動かせないときに使える席。空いている席と、離れた予約だけが使っていた席に限る。
 *
 * 【性能】ここで全部の席を 1 つずつ調べると、卓数の 3 乗の手数になる。100 卓の店舗で上限に達し、
 * 入る時刻を満席と答えていた（#2298）。
 */
function vacatedOf({ open, byOccupant }: Candidates, lifted: ReadonlySet<string>): readonly Candidate[] {
	const vacated = new Set<Candidate>();
	for (const id of lifted) {
		for (const candidate of byOccupant.get(id) ?? []) {
			if (candidate.occupants.every((other) => lifted.has(other.id))) vacated.add(candidate);
		}
	}
	return vacated.size === 0 ? open : [...open, ...vacated].sort(inOrder);
}

const newTrial = (steps: number): Trial => ({
	steps,
	movesReluctant: false,
	lifted: new Set(),
	seated: new Map(),
});

/** 席数で数える席は、残りの席が無駄にならないので 0 とみなす */
const waste = (option: SeatOption, partySize: number) => (option.isShared ? 0 : option.maxParty - partySize);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** 大きい組ほど行き先が少ないので、先に決める */
const byFewestOptions = (a: Item, b: Item) => b.partySize - a.partySize || a.startMs - b.startMs || compare(a.id, b.id);

/** その時間帯の中で、だれかが座り始める時刻ごとの人数。人数が増えるのはその時刻だけなので、間の時刻は見ない */
function crowdOf(occupants: readonly Item[], within: { startMs: number; endMs: number }): Crowd[] {
	const starts = new Set([within.startMs, ...occupants.map((o) => o.startMs).filter((ms) => ms > within.startMs)]);
	return [...starts].map((atMs) => ({ atMs, seats: seatsAt(occupants, atMs) }));
}

/** この探索で出入りした組も数えて、座っている人数が room を超える時刻と、超える人数 */
function shortagesOf(
	{ crowd, occupants }: Candidate,
	room: number,
	within: { startMs: number },
	{ settled, lifted }: { settled: readonly Item[]; lifted: readonly Item[] },
): Crowd[] {
	const added = settled
		.map(({ startMs }) => startMs)
		.filter((ms) => ms > within.startMs && !crowd.some(({ atMs }) => atMs === ms))
		.map((atMs) => ({ atMs, seats: seatsAt(occupants, atMs) }));
	return [...crowd, ...added]
		.map(({ atMs, seats }) => ({ atMs, seats: seats + seatsAt(settled, atMs) - seatsAt(lifted, atMs) - room }))
		.filter(({ seats }) => seats > 0);
}

/** 席数で数える席から «退けば足りる最も少ない組» を、少ない順に並べたもの */
function leastDepartures(
	occupants: readonly Item[],
	shortages: readonly Crowd[],
	movesLeft: number,
	trial: Trial,
): readonly Item[][] {
	// 席が足りない時刻に座っていない組は、退いても席が増えない
	const movable = occupants
		.map((other) => ({ other, frees: shortages.map(({ atMs }) => seatsAt([other], atMs)) }))
		.filter(({ frees }) => frees.some((seats) => seats > 0))
		.sort(({ other: a }, { other: b }) => a.partySize - b.partySize || a.startMs - b.startMs || compare(a.id, b.id));
	const most = shortages.map((_, at) => movable.reduce((max, { frees }) => Math.max(max, frees[at]), 0));
	const found: Item[][] = [];
	type Mover = (typeof movable)[number];
	const missing = (leaving: readonly Mover[], at: number) =>
		leaving.reduce((seats, { frees }) => seats - frees[at], shortages[at].seats);
	const fits = (leaving: readonly Mover[]) => shortages.every((_, at) => missing(leaving, at) <= 0);
	const choose = (from: number, chosen: readonly Mover[]) => {
		// 残りの組数だけ «最も多く空く組» が退いても足りない時刻があれば、どの組み合わせでも入らない
		const rest = movesLeft - chosen.length;
		if (shortages.some((_, at) => missing(chosen, at) > most[at] * rest)) return;
		for (let i = from; i < movable.length; i++) {
			if (trial.steps-- <= 0) return;
			const leaving = [...chosen, movable[i]];
			if (fits(leaving)) {
				// 1 組少なくても足りる組み合わせは、少ないほうだけを調べる
				const isMinimal = leaving.every((mover) => !fits(leaving.filter((one) => one !== mover)));
				if (isMinimal) found.push(leaving.map(({ other }) => other).sort(byFewestOptions));
			} else if (leaving.length < movesLeft) choose(i + 1, leaving);
		}
	};
	choose(0, []);
	return found.sort((a, b) => a.length - b.length);
}

function seatsAt(occupants: readonly Item[], ms: number): number {
	let seats = 0;
	for (const o of occupants) if (o.startMs <= ms && ms < o.endMs) seats += o.partySize;
	return seats;
}
