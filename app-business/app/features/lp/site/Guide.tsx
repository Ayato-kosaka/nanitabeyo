import { Fragment } from "react";
import { CONNECTIONS, CONTACT, FAQ, FAQ_FIRST, FAQ_TITLE, FLOW, PRICE } from "./copy";
import { type FunctionGroup, type FunctionItem, FUNCTIONS } from "./functions";
import { Icon, type IconName } from "./icons";
import { CONNECTION_NAMES } from "./preparing";
import { type BlockProps, Button, Fold, linkTo, Pic, Rich, SoonTag, Wave, type Width } from "./ui";

const countOf = (groups: readonly FunctionGroup[]) => groups.reduce((sum, group) => sum + group.items.length, 0);

/** 名前の / は、パソコンでは改行、スマートフォンでは改行してもよい位置 */
function FunctionName({ name, d }: { name: string; d: Width }) {
	const [before = "", after] = name.split("/");
	return (
		<p>
			<Rich text={before} />
			{after !== undefined && (
				<>
					{d === "pc" ? <br /> : <wbr />}
					<Rich text={after} />
				</>
			)}
		</p>
	);
}
const FunctionList = ({ items, d, className }: { items: readonly FunctionItem[]; d: Width; className?: string }) => (
	<ul className={className}>
		{items.map(({ icon, name }) => (
			<li key={name}>
				<Icon name={icon} />
				<FunctionName name={name} d={d} />
			</li>
		))}
	</ul>
);

/** スマートフォンで最初に見せる機能。まとまりごとに代表の 1 件を、4 件まで */
const examplesOf = (groups: readonly FunctionGroup[]) =>
	groups.flatMap((group) => group.items.find((item) => item.isMain) ?? []).slice(0, 4);

export function Functions({ d, price }: BlockProps) {
	const connections = (
		<ul>
			{CONNECTIONS.items.map(({ id, body }) => (
				<li key={id}>
					<p>
						<b>{CONNECTION_NAMES[id]}</b>
						<SoonTag of={id} />
					</p>
					{d === "pc" && (
						<p>
							<Rich text={body} />
						</p>
					)}
				</li>
			))}
		</ul>
	);
	return (
		<div className="sec functions">
			<h2>機能一覧</h2>
			<div className="panels">
				{FUNCTIONS.map(({ id, name, fee, isMonthly, groups }) => (
					<div key={id} className={`panel is-${id}`}>
						<p className="panel-title">
							<b>{name}</b>
							{d === "pc" && (
								<>
									<em>{countOf(groups)}</em>機能
								</>
							)}
							{(price || !isMonthly) && (
								<span>{d === "sp" && isMonthly ? `${PRICE.perMonth}${price!.base}円` : fee}</span>
							)}
						</p>
						<FunctionList
							d={d}
							className="main-items"
							items={
								d === "pc" ? groups.flatMap((group) => group.items).filter((item) => item.isMain) : examplesOf(groups)
							}
						/>
						<details>
							<summary>
								<b>{countOf(groups)}機能をすべて表示する</b>
								<i />
							</summary>
							{groups.map((group) => (
								<Fragment key={group.name}>
									<h3>{group.name}</h3>
									<FunctionList items={group.items} d={d} />
								</Fragment>
							))}
							<button type="button" className="close-button">
								閉じる
								<i />
							</button>
						</details>
					</div>
				))}
			</div>
			<div className="connections">
				<h3>{CONNECTIONS.title}</h3>
				{connections}
			</div>
		</div>
	);
}

type Step = readonly [icon: IconName, title: string, body: string];
const Steps = ({ steps, price }: { steps: readonly Step[]; price: BlockProps["price"] }) => (
	<ol>
		{steps.map(([icon, title, body], index) => (
			<li key={title}>
				<div className="step-icon">
					<Icon name={icon} />
					<b>{index + 1}</b>
				</div>
				<div>
					<h3>{title}</h3>
					<p>
						<Rich text={body} price={price} />
					</p>
				</div>
			</li>
		))}
	</ol>
);

export function Flow({ d, price }: BlockProps) {
	const { listing, ledger } = FLOW;
	const which = price ? "priced" : "unpriced";
	const steps: Step[] = [...ledger.steps, ["calendar-days", ledger.start.title, ledger.start[which]]];
	const lead = (
		<p className="flow-lead">
			<Rich text={ledger.lead} />
		</p>
	);
	const note = (
		<p className="note">
			<Rich text={ledger.note[which]} price={price} />
		</p>
	);
	const apply = <Button to="apply">{FLOW.apply}</Button>;
	return (
		<div className="sec flow">
			<div className="flow-head">
				<Pic name="apron" />
				<h2>{FLOW.title}</h2>
			</div>
			{d === "pc" ? (
				<>
					<div className="flow-group">
						<div className="flow-side">
							<p className="tag is-free">{listing.tag}</p>
							<h3>{listing.title}</h3>
						</div>
						<div>
							<Steps steps={listing.steps} price={price} />
							<p className="note">{listing.note}</p>
						</div>
					</div>
					<div className="flow-group">
						<div className="flow-side">
							<p className="tag">{ledger.tag}</p>
							<h3>
								<Rich text={ledger.title.pc} />
							</h3>
							{lead}
							{apply}
						</div>
						<div>
							<Steps steps={steps} price={price} />
							{note}
						</div>
					</div>
				</>
			) : (
				<>
					<div className="flow-group">
						<p className="flow-title">
							<span className="tag is-free">{listing.tag}</span>
							{listing.title}
						</p>
						{/* メニューの登録の説明は、掲載の条件を含む文にする */}
						<Steps
							steps={listing.steps.map(([icon, title, body]) => [icon, title, icon === "camera" ? listing.need : body])}
							price={price}
						/>
					</div>
					<Fold title={ledger.title.sp}>
						<div className="flow-group">
							{lead}
							<Steps steps={steps} price={price} />
							<p className="note">{ledger.bookingNote}</p>
							{note}
							{apply}
						</div>
					</Fold>
				</>
			)}
		</div>
	);
}

export function Faq({ d, price }: BlockProps) {
	const items = FAQ.flatMap(({ answer, priced, ...item }) => {
		const text = (price && priced) ?? answer;
		return text ? [{ ...item, text }] : [];
	});
	return (
		<div className="sec faq">
			<div className="faq-head">
				{d === "pc" && (
					<div className="portrait">
						<Pic name="explain" />
					</div>
				)}
				<h2>
					<Rich text={FAQ_TITLE[d]} />
				</h2>
			</div>
			<div className="faq-list">
				{items.map(({ id, question, text, link }, index) => (
					<details key={id} data-lp-id={id} className={index < FAQ_FIRST ? undefined : "is-more"}>
						<summary>
							<b>Q</b>
							<span>{question}</span>
							<i />
						</summary>
						<p>
							<Rich text={text} price={price} />
							{link && (
								<a className="inline-link" {...linkTo("ask", { place: "faq" })}>
									{link}
								</a>
							)}
						</p>
					</details>
				))}
				{d === "sp" && (
					<button type="button" className="more-button">
						<b className="label-open">{items.length}件をすべて表示する</b>
						<b className="label-close">{FAQ_FIRST}件だけを表示する</b>
						<i />
					</button>
				)}
			</div>
		</div>
	);
}

export function Contact({ d, price }: BlockProps) {
	const cards = [
		{ copy: CONTACT.ask, image: "telOk", to: "ask" },
		{ copy: CONTACT.doc, image: "explain", to: "doc" },
		price
			? ({ copy: CONTACT.sim, image: "copyOk", to: "sim" } as const)
			: ({ copy: CONTACT.estimate, image: "copyOk", to: "estimate" } as const),
		{ copy: CONTACT.signup, image: "cook", to: "signup" },
	] as const;
	return (
		<div className="sec contact">
			<Wave at="top" color="white" />
			<h2>{CONTACT.title}</h2>
			<ul>
				{cards.map(({ copy: [reason, action], image, to }) => (
					<li key={to}>
						{(d === "pc" || to === "signup") && (
							<div className="portrait">
								<Pic name={image} />
							</div>
						)}
						<p>{reason}</p>
						<Button
							to={to}
							kind={to === "signup" ? "btn-main" : "btn-sub"}
							href={d === "sp" && to === "sim" ? "#price-sim" : undefined}>
							{action}
						</Button>
					</li>
				))}
			</ul>
			{/* スマートフォンでは、デモの操作は、説明文・デモの節・下部に固定するボタンにある */}
			{d === "pc" && (
				<a className="demo-link" {...linkTo("full-demo")}>
					{CONTACT.demo}
					<i />
				</a>
			)}
		</div>
	);
}
