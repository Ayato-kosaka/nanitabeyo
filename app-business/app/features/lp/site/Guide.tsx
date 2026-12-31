import { Fragment } from "react";
import { CONNECTIONS, CONTACT, FAQ, FAQ_FIRST, FAQ_TITLE, FLOW } from "./copy";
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
		{items.map(({ icon, name, nameSp = name }) => (
			<li key={name}>
				<Icon name={icon} />
				<FunctionName name={d === "pc" ? name : nameSp} d={d} />
			</li>
		))}
	</ul>
);

const itemsOf = (groups: readonly FunctionGroup[]) => groups.flatMap((group) => group.items);

/** スマートフォンの機能一覧。2 つのまとまりを面の色で分け、全機能と連携は、1 つの欄に折りたたむ */
const FunctionsSp = ({ price }: Pick<BlockProps, "price">) => (
	<div className="sec features">
		<h2>機能一覧</h2>
		{FUNCTIONS.map(({ id, name, fee, isMonthly, groups }) => (
			<div key={id} className={`feature is-${id}`}>
				<div>
					<h3>{name}</h3>
					<p className="feature-fee">
						{(price || !isMonthly) && <b>{fee}</b>}
						{countOf(groups)}機能
					</p>
					<FunctionList d="sp" items={itemsOf(groups).filter((item) => item.isTop)} />
				</div>
				<Pic name={id === "listing" ? "sushi" : "bookingPart"} />
			</div>
		))}
		<div className="all-functions">
			<Fold title={`${FUNCTIONS.reduce((sum, { groups }) => sum + countOf(groups), 0)}機能をすべて表示する`}>
				{FUNCTIONS.map(({ id, name, fee, isMonthly, groups }) => (
					<section key={id}>
						<h3>
							{name}
							{(price || !isMonthly) && <span>{fee}</span>}
						</h3>
						{groups.map((group) => (
							<Fragment key={group.name}>
								<h4>{group.name}</h4>
								<FunctionList items={group.items} d="sp" />
							</Fragment>
						))}
					</section>
				))}
				<section className="connections-sp">
					<h3>{CONNECTIONS.title}</h3>
					{CONNECTIONS.items.map(({ id, body }) => (
						<Fragment key={id}>
							<h4>
								{CONNECTION_NAMES[id]}
								<SoonTag of={id} />
							</h4>
							<p>
								<Rich text={body} />
							</p>
						</Fragment>
					))}
				</section>
				<button type="button" className="close-button">
					閉じる
					<i />
				</button>
			</Fold>
		</div>
	</div>
);

export function Functions({ d, price }: BlockProps) {
	if (d === "sp") return <FunctionsSp price={price} />;
	return (
		<div className="sec functions">
			<h2>機能一覧</h2>
			<div className="panels">
				{FUNCTIONS.map(({ id, name, fee, isMonthly, groups }) => (
					<div key={id} className={`panel is-${id}`}>
						<p className="panel-title">
							<b>{name}</b>
							<em>{countOf(groups)}</em>機能
							{(price || !isMonthly) && <span>{fee}</span>}
						</p>
						<FunctionList d="pc" className="main-items" items={itemsOf(groups).filter((item) => item.isMain)} />
						<details>
							<summary>
								<b>{countOf(groups)}機能をすべて表示する</b>
								<i />
							</summary>
							{groups.map((group) => (
								<Fragment key={group.name}>
									<h3>{group.name}</h3>
									<FunctionList items={group.items} d="pc" />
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
				<ul>
					{CONNECTIONS.items.map(({ id, body }) => (
						<li key={id}>
							<p>
								<b>{CONNECTION_NAMES[id]}</b>
								<SoonTag of={id} />
							</p>
							<p>
								<Rich text={body} />
							</p>
						</li>
					))}
				</ul>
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
	if (d === "sp")
		return (
			<div className="sec start">
				{/* 直前の節は、料金の設定がある場合は特典、無い場合は機能一覧 */}
				<Wave at="top" color={price ? "coral" : "white"} />
				<h2>{FLOW.title}</h2>
				<h3 className="start-name">
					<span className="tag is-free">{listing.tag}</span>
					{listing.title.sp}
					<Pic name="apron" />
				</h3>
				<ol>
					{listing.steps.map(([icon, title, body], index) => (
						<li key={title}>
							<b>{index + 1}</b>
							<div>
								<h4>{title}</h4>
								<p>{listing.bodies[icon] ?? body}</p>
							</div>
						</li>
					))}
				</ol>
				<h3 className="start-name">{ledger.title.sp}</h3>
				<p>
					<Rich text={ledger.start[which]} price={price} />
					{price && (
						<>
							<br />
							<Rich text={ledger.firstDay} price={price} />
						</>
					)}
				</p>
				<Fold title={ledger.open}>
					<div className="flow-group">
						{lead}
						<Steps steps={steps} price={price} />
						<p className="note">{ledger.bookingNote}</p>
						{note}
						{apply}
					</div>
				</Fold>
			</div>
		);
	return (
		<div className="sec flow">
			<div className="flow-head">
				<Pic name="apron" />
				<h2>{FLOW.title}</h2>
			</div>
			<div className="flow-group">
				<div className="flow-side">
					<p className="tag is-free">{listing.tag}</p>
					<h3>{listing.title.pc}</h3>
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
	const demo = (
		<a className="demo-link" {...linkTo("full-demo")}>
			{CONTACT.demo}
			<i />
		</a>
	);
	if (d === "sp")
		return (
			<div className="sec talk">
				<Wave at="top" color="white" />
				<h2>{CONTACT.title}</h2>
				<ul>
					{cards
						.filter(({ to }) => to !== "signup")
						.map(({ copy: [reason, action], to }) => (
							<li key={to}>
								<a {...linkTo(to)} {...(to === "sim" && { href: "#price-sim" })}>
									<small>{reason}</small>
									{action}
									<i />
								</a>
							</li>
						))}
				</ul>
				{demo}
				<div className="photo">
					<Pic name="nabe" />
					<div>
						<h3>{CONTACT.signup[0]}</h3>
						<Button to="signup" kind="btn-main">
							{CONTACT.signup[1]}
						</Button>
					</div>
				</div>
			</div>
		);
	return (
		<div className="sec contact">
			<Wave at="top" color="white" />
			<h2>{CONTACT.title}</h2>
			<ul>
				{cards.map(({ copy: [reason, action], image, to }) => (
					<li key={to}>
						<div className="portrait">
							<Pic name={image} />
						</div>
						<p>{reason}</p>
						<Button to={to} kind={to === "signup" ? "btn-main" : "btn-sub"}>
							{action}
						</Button>
					</li>
				))}
			</ul>
			{demo}
		</div>
	);
}
