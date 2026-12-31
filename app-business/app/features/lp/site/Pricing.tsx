import { Fragment, type ReactNode } from "react";
import type { PriceText } from "../pricing";
import { BENEFIT, FLOW, POS, PRICE, PROVISIONAL_NOTE, SIM } from "./copy";
import { benefitNote, CONNECTION_NAMES, type ConnectionId, isPreparing } from "./preparing";
import { Button, Fold, Pic, Rich, SoonTag, TextLink, Wave, type Width } from "./ui";

/** この節は、料金の設定がある場合だけ表示する */
type Priced = { d: Width; price: PriceText };

/** mark は、金額が仮の値の間に付ける文字 */
const Amount = ({ value, isMonthly, mark }: { value: string; isMonthly?: boolean; mark?: string }) => (
	<div className="amount">
		{isMonthly !== undefined && <span>{isMonthly && PRICE.perMonth}</span>}
		{value}
		<u>円</u>
		{mark && <small className="provisional">{mark}</small>}
	</div>
);
const Mark = ({ value }: { value: string | boolean }): ReactNode => {
	if (typeof value === "string") return value === PRICE.rows[5][1] ? <small>{value}</small> : value;
	return value ? (
		<i className="yes" role="img" aria-label="利用できます" />
	) : (
		<i className="no" role="img" aria-label="対象外です" />
	);
};

/** POS との連携の案内。パソコンでは料金表の下、スマートフォンでは折りたたむ欄の中に置く */
const PosGuide = ({ d }: { d: Width }) => (
	<div className={d === "pc" ? "pos" : "pos-lead"}>
		{d === "pc" && <Pic name="copyOk" />}
		<div>
			<h3>{POS.title}</h3>
			<p>
				<Rich text={POS.body} />
			</p>
		</div>
		<Button to="pos">{POS.action}</Button>
	</div>
);

/** 料金表の下の注記 */
function PriceNotes({ price, from }: { price: PriceText; from?: number }) {
	const last = PRICE.notes.at(-1);
	return (
		<dl className="price-notes">
			{PRICE.notes.slice(from).map((note) => (
				<div key={note[0]}>
					<dt>{note[0]}</dt>
					<dd>
						<Rich text={note[1]} price={price} />
						{note === last && price.provisional && PROVISIONAL_NOTE}
					</dd>
				</div>
			))}
		</dl>
	);
}

/** 料金表の列のうち、サイトコントローラーありの列 */
const SITE_PLAN = 2;

function PriceTable({ price }: { price: PriceText }) {
	const without = ["0", price.base, price.baseWithSite];
	const withPos = [null, price.pos, price.posWithSite];
	return (
		<table>
			<thead>
				<tr>
					<td>
						<p className="row-caption">{PRICE.withoutPos}</p>
					</td>
					{PRICE.plans.map((plan, index) => (
						<th key={plan} scope="col" className={`plan-${index}`}>
							<p>
								<Rich text={plan} />
							</p>
							{index === SITE_PLAN && <SoonTag of="gourmet-sites" />}
							<Amount
								value={without[index]!}
								isMonthly={index > 0}
								mark={index === SITE_PLAN ? price.provisional : undefined}
							/>
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				<tr className="pos-row">
					<td className="row-head">
						{PRICE.withPos}
						<SoonTag of="pos" />
					</td>
					{withPos.map((value, index) => (
						<td key={index} className={`plan-${index}`}>
							{value ? (
								<Amount value={value} isMonthly mark={index === SITE_PLAN ? price.provisional : undefined} />
							) : (
								<Mark value={false} />
							)}
						</td>
					))}
				</tr>
				{PRICE.rows.map(([name, ...values]) => (
					<tr key={name}>
						<td className="row-head">{name}</td>
						{values.map((value, index) => (
							<td key={index} className={`plan-${index}`}>
								{name === PRICE.siteRow && value && isPreparing("gourmet-sites") ? (
									<SoonTag of="gourmet-sites" />
								) : (
									<Mark value={value} />
								)}
							</td>
						))}
					</tr>
				))}
			</tbody>
		</table>
	);
}

/** 項目と値を左右に並べる一覧 */
const Terms = ({ rows, price }: { rows: readonly (readonly [string, ...string[]])[]; price: PriceText }) => (
	<dl className="terms">
		{rows.map(([name, ...values]) => (
			<div key={name}>
				<dt>{name}</dt>
				{values.map((value) => (
					<dd key={value}>
						<Rich text={value} price={price} />
					</dd>
				))}
			</div>
		))}
	</dl>
);

/**
 * スマートフォンの料金。すぐに利用できる 2 つの料金だけを大きく表示する。
 * 計算の欄（パソコンでは #sim の節）と、連携を追加する場合の料金・案内は、別の折りたたむ欄に置く
 */
function PriceSp({ price }: { price: PriceText }) {
	const { listingName, listing, listingTerms, unit, terms, more, pos, included } = PRICE.compact;
	const [base, site] = included;
	const options = [
		{ name: base[0], amounts: [price.base, price.pos] },
		{ name: site[0], about: site[1], amounts: [price.baseWithSite, price.posWithSite], mark: price.provisional },
	];
	return (
		<div className="sec fee">
			<div className="photo">
				<Pic name="dashimaki" />
				<h2>{PRICE.title}</h2>
				<div>
					<h3>{listingName}</h3>
					<Amount value="0" />
				</div>
			</div>
			<div className="fee-listing">
				<p>{listing}</p>
				<Terms rows={listingTerms} price={price} />
				<Button to="signup" kind="btn-main">
					無料で掲載する
				</Button>
			</div>
			<div className="fee-ledger">
				<h3>
					{base[0]}
					<small>{unit}</small>
				</h3>
				<Amount value={price.base} />
				<p className="tax">
					{SIM.taxIncluded} {price.baseTaxIncluded}円
				</p>
				<p>{base[1]}</p>
				<Terms rows={terms} price={price} />
				<Button to="apply">{FLOW.apply}</Button>
				<div className="more-fees">
					<Fold
						id="price-sim"
						title={
							<>
								<h3>
									<Rich text={SIM.title} />
								</h3>
								<small>{SIM.open}</small>
							</>
						}>
						<Calculator price={price} />
					</Fold>
					<Fold
						title={
							<h3>
								<Rich text={more} />
								<SoonTag of="pos" />
							</h3>
						}>
						<div className="options">
							{options.map(({ name, about, amounts, mark }) => (
								<section key={name}>
									<h3>
										{name}
										{about && <SoonTag of="gourmet-sites" />}
									</h3>
									{about && <p>{about}</p>}
									<dl>
										{amounts.map((amount, index) => (
											<div key={pos[index]}>
												<dt>
													{pos[index]}
													{index === 1 && <SoonTag of="pos" />}
												</dt>
												<dd>
													<Amount value={amount} mark={mark} />
												</dd>
											</div>
										))}
									</dl>
								</section>
							))}
						</div>
						<p className="unit">金額は、{unit}です。</p>
						<PriceNotes price={price} from={-1} />
						<PosGuide d="sp" />
					</Fold>
				</div>
			</div>
		</div>
	);
}

export function Price({ d, price }: Priced) {
	if (d === "sp") return <PriceSp price={price} />;
	return (
		<div className="sec price">
			<div className="title-row">
				<Pic name="staff" className="title-person" />
				<div>
					<h2>{PRICE.title}</h2>
					<p className="lead is-center">
						<Rich text={PRICE.lead} price={price} />
					</p>
				</div>
			</div>
			<PriceTable price={price} />
			<PriceNotes price={price} />
			<PosGuide d="pc" />
		</div>
	);
}

/** スマートフォンの特典。2 つの特典を 1 つの枠にまとめ、金額が目立つ並びにする */
const BenefitSp = ({ price }: { price: PriceText }) => (
	<div className="sec perks">
		<Wave at="top" color="peach" />
		<h2>
			<Rich text={BENEFIT.title} />
		</h2>
		<p className="lead">
			<Rich text={BENEFIT.lead.sp} />
			{benefitNote() && (
				<>
					<br />
					{BENEFIT.lead.start}
				</>
			)}
		</p>
		<div className="perk-list">
			{[BENEFIT.support, BENEFIT.coupon].map(({ id, label, title, amount, unit, term, soonTerm, sp }) => (
				<article key={id}>
					<p className="perk-label">
						<b>{label}</b>
						<SoonTag of={id} />
					</p>
					<h3>{title}</h3>
					<p className="perk-amount">
						<small>
							<Rich text={BENEFIT.paidMonthly} />
						</small>
						<b>
							<Rich text={amount} price={price} />
						</b>
						<span>{unit}</span>
					</p>
					<p>
						<Rich text={sp.about} price={price} />
					</p>
					<Terms
						rows={[[BENEFIT.termLabel, ...(isPreparing(id) ? ("soonTerm" in sp ? sp.soonTerm : soonTerm) : [term])]]}
						price={price}
					/>
				</article>
			))}
			<Fold title={BENEFIT.conditionsTitle}>
				<div className="conditions">
					{BENEFIT.conditions.map(({ title, body }) => (
						<Fragment key={title}>
							<h3>{title}</h3>
							{body.map((text) => (
								<p key={text}>
									<Rich text={text} price={price} />
								</p>
							))}
						</Fragment>
					))}
				</div>
			</Fold>
		</div>
	</div>
);

export function Benefit({ d, price }: Priced) {
	if (d === "sp") return <BenefitSp price={price} />;
	const benefits = [
		{ ...BENEFIT.support, rows: BENEFIT.supportRows },
		{ ...BENEFIT.coupon, rows: BENEFIT.couponRows },
	].map((benefit) => ({ ...benefit, periods: isPreparing(benefit.id) ? benefit.soonTerm : [benefit.term] }));
	const note = benefitNote();
	return (
		<div className="sec benefit">
			<Wave at="top" color="peach" />
			<h2>
				<Rich text={BENEFIT.title} />
			</h2>
			<p className="lead is-center">
				<Rich text={BENEFIT.lead.pc} />
			</p>
			{note && <p className="note soon-note">{note}</p>}
			<div className="benefits">
				<Pic name="guest" className="person-left" />
				<Pic name="cook" className="person-right" />
				{benefits.map(({ id, label, title, amount, unit, about, periods, rows }) => (
					<article key={label}>
						<div className="benefit-label">
							<p className="ribbon">{label}</p>
							<SoonTag of={id} />
						</div>
						<h3>{title}</h3>
						<p className="benefit-amount">
							<small>
								<Rich text={BENEFIT.monthly} />
							</small>
							<b>
								<Rich text={amount} price={price} />
							</b>
							<u>{unit}</u>
							<span>{BENEFIT.paidBy}</span>
						</p>
						<p className="about">{about}</p>
						<dl>
							{([[BENEFIT.termLabel, periods.map((text) => text.replace("|", "")).join("|")], ...rows] as const).map(
								([name, body]) => (
									<div key={name}>
										<dt>
											<Rich text={name} />
										</dt>
										<dd>
											<Rich text={body} price={price} />
										</dd>
									</div>
								),
							)}
						</dl>
					</article>
				))}
			</div>
			<Wave at="bottom" color="white" />
		</div>
	);
}

type ChoiceProps = { name: string; label: string; choices: readonly string[]; feature: ConnectionId };
const Choice = ({ name, label, choices, feature }: ChoiceProps) => (
	<div className="sim-row">
		<b>
			{label}
			<SoonTag of={feature} />
		</b>
		<div
			className="switch"
			role="group"
			aria-label={label}
			data-sim={name}
			data-soon={isPreparing(feature) ? CONNECTION_NAMES[feature] : undefined}>
			{choices.map((choice, index) => (
				<button key={choice} type="button" className={index === 0 ? "is-on" : undefined} aria-pressed={index === 0}>
					{choice}
				</button>
			))}
		</div>
	</div>
);

/** data-price は、計算（public/lp.js）に使う数値。連携なし、サイトコントローラーあり、POS 連携あり、両方ありの順 */
const priceData = (price: PriceText) => ({
	"data-price": [price.base, price.baseWithSite, price.pos, price.posWithSite].join(" "),
	"data-provisional": price.provisional,
});

/** 計算は public/lp.js */
function SimPanel({ price }: { price: PriceText }) {
	return (
		<div className="sim-panel">
			<div className="sim-form">
				<div className="sim-row">
					<b>{SIM.stores}</b>
					<div className="counter" role="group" aria-label={SIM.stores}>
						<button type="button" data-step="-1" aria-label="減らす">
							−
						</button>
						<p>
							<output>1</output>
							{SIM.unit}
						</p>
						<button type="button" data-step="1" aria-label="増やす">
							＋
						</button>
					</div>
				</div>
				<Choice name="pos" feature="pos" {...SIM.pos} />
				<Choice name="site" feature="gourmet-sites" {...SIM.site} />
			</div>
			<div className="sim-result">
				<p className="label">{SIM.result}</p>
				<p className="sim-amount" role="status">
					<b data-sim-out="total">{price.base}</b>円<small className="provisional" data-sim-mark="" />
				</p>
				<p className="tax">
					{SIM.taxIncluded} <span data-sim-out="tax">{price.baseTaxIncluded}</span>円<span data-sim-mark="" />
					{"　／　"}
					{SIM.noInitialFee}
				</p>
				<p className="formula" data-sim-out="formula">
					{price.base}円 × 1{SIM.unit}
				</p>
				<p className="sim-check" data-sim-out="check" hidden />
				<Button to="apply">{FLOW.apply}</Button>
				<p className="sim-start" data-sim-out="start">
					<Rich text={`${FLOW.ledger.start.priced}|${SIM.firstDay}`} price={price} />
				</p>
				{(isPreparing("pos") || isPreparing("gourmet-sites")) && (
					<p className="sim-start" data-sim-out="soon" hidden>
						<span />
						{SIM.soon}
					</p>
				)}
				<TextLink to="estimate">{SIM.estimate}</TextLink>
			</div>
		</div>
	);
}
/** スマートフォンの料金の節に入れる、計算の欄 */
const Calculator = ({ price }: { price: PriceText }) => (
	<div className="sim" {...priceData(price)}>
		<SimPanel price={price} />
	</div>
);

/** パソコンだけの節。スマートフォンでは、料金の節の中（Calculator）に置く */
export const Simulation = ({ d, price }: Priced) =>
	d === "pc" && (
		<div className="sec sim" {...priceData(price)}>
			<h2>
				<Rich text={SIM.title} />
			</h2>
			<p className="lead is-center">{SIM.lead}</p>
			<SimPanel price={price} />
		</div>
	);
