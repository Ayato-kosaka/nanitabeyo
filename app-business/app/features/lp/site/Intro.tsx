import { APP, CONTACT, DEMO, HERO, OFFLINE, PAIN, SOLVE } from "./copy";
import { Icon } from "./icons";
import type { ImageName } from "./images";
import { isPreparing } from "./preparing";
import { type BlockProps, Button, Fold, Phone, Pic, Rich, SoonTag, Tablet, TextLink, Wave, type Width } from "./ui";

/**
 * スマートフォンの最初の画面。傾けた端末から、アプリの店舗の表示（料理の写真・店舗名・価格帯）が大きくはみ出す。
 * 視線の順（見出し → 写真 → 掲載料 → 操作）に、上から並べる。操作は、写真の下端に重ねる。
 */
const HeroSp = () => (
	<div className="sec first">
		<p className="kicker">{HERO.kick}</p>
		<h1>
			<Rich text={HERO.title} />
		</h1>
		<div className="first-stage">
			<Pic name="hero" className="visual" firstAt="sp" />
			<Pic name="cook" className="staff" firstAt="sp" />
			<p className="badge">
				<span>
					<Rich text={HERO.badge} />
				</span>
			</p>
		</div>
		<div className="first-action">
			<Wave at="bottom" color="sand" />
			<Button to="signup" kind="btn-main">
				無料で掲載する
			</Button>
		</div>
	</div>
);

export function Hero({ d, price }: BlockProps) {
	if (d === "sp") return <HeroSp />;
	return (
		<div className="sec hero">
			<div className="hero-inner">
				<div className="words">
					<p className="kicker">{HERO.kick}</p>
					<h1>
						<Rich text={HERO.title} />
					</h1>
					<p className="lead">
						{HERO.lead}
						<Rich text={(price ? HERO.leadPriced : HERO.leadUnpriced).replace("|", "")} price={price} />
					</p>
					<div className="fees">
						<div>
							<small>{HERO.listingFee}</small>
							<b>
								0<u>円</u>
							</b>
						</div>
						{price && (
							<div>
								<small>{HERO.ledgerFee}</small>
								<b>
									{price.base}
									<u>円</u>
								</b>
							</div>
						)}
					</div>
					<div className="actions">
						<Button to="signup" kind="btn-main">
							無料で掲載する
						</Button>
						<div className="text-links">
							<TextLink to="full-demo">{DEMO.action}</TextLink>
							<TextLink to="doc">{CONTACT.doc[1]}</TextLink>
						</div>
					</div>
				</div>
				<div className="stage">
					<Tablet name="ledger" firstAt="pc" />
					<Pic name="dishes" className="app-fan" firstAt="pc" />
					<div className="badge">
						<p>
							<Rich text={HERO.badge} />
						</p>
					</div>
					<Pic name="guest" className="guest" firstAt="pc" />
					<Pic name="cook" className="owner" firstAt="pc" />
				</div>
			</div>
			<Wave at="bottom" color="sand" />
		</div>
	);
}

/** 悩みを 2 件ずつ、1 つの図にまとめる。吹き出しは、話している人物の横に置く。2 件目は、左右を入れ替える */
const Voices = () =>
	[0, 2].map((from) => (
		<ul key={from} className="voices">
			{PAIN.items.slice(from, from + 2).map(({ image, text }) => (
				<li key={image}>
					<Pic name={image} />
					<p>
						<Rich text={text} />
					</p>
				</li>
			))}
		</ul>
	));

export function Pain({ d, price }: BlockProps) {
	const title = (
		<h2>
			<Rich text={PAIN.title} />
		</h2>
	);
	if (d === "sp")
		return (
			<div className="sec pains">
				<div className="intro">
					<h2>
						<Rich text={price ? HERO.leadPriced : HERO.leadUnpriced} price={price} />
					</h2>
					<div className="screen">
						<Pic name="ledgerRows" />
					</div>
					<div className="pair" id="before-bar">
						<Button to="full-demo">{DEMO.action}</Button>
						<Button to="doc">{CONTACT.doc[1]}</Button>
					</div>
				</div>
				{title}
				<Voices />
			</div>
		);
	return (
		<div className="sec pain">
			{title}
			<ol>
				{PAIN.items.map((item, index) => (
					<li key={item.image}>
						<div className="portrait">
							<b>0{index + 1}</b>
							<Pic name={item.image} />
						</div>
						<p>
							<Rich text={item.text} />
						</p>
					</li>
				))}
			</ol>
		</div>
	);
}

/** スマートフォンでは、予約台帳の一部だけを大きく表示する */
const Sync = ({ ledger }: { ledger: ImageName }) => (
	<div className="sync">
		<div className="sites">
			{SOLVE.sites.map((site) => (
				<span key={site}>{site}</span>
			))}
		</div>
		<div className="arrows">
			<i />
			<small>{SOLVE.sync}</small>
			<i className="is-back" />
		</div>
		<div className="sync-ledger">
			<Pic name={ledger} isDecorative />
			<b>{SOLVE.ledger}</b>
		</div>
	</div>
);

const Seating = () => (
	<div className="seating">
		<div>
			<b>{SOLVE.seatingBefore}</b>
			<Pic name="seatingBefore" />
		</div>
		<div className="after">
			<b>{SOLVE.seatingAfter}</b>
			<Pic name="seatingAfter" />
		</div>
	</div>
);

const SolveTags = ({ item, isFree }: { item: (typeof SOLVE.items)[number]; isFree: boolean }) => (
	<>
		<p className={isFree ? "tag is-free" : "tag"}>{item.tag}</p>
		{item.feature && <SoonTag of={item.feature} />}
	</>
);

/** 画面の一部を拡大し、枠の端で切る。画面の文字を、説明を読む時の大きさで読める */
function SolveSp() {
	const shots = [
		<div key="listing" className="cut is-listing">
			<Pic name="listing" />
		</div>,
		<div key="booking" className="cut is-booking">
			<Pic name="guestPart" />
		</div>,
		<div key="ledger" className="cut is-rows">
			<Pic name="ledgerPart" />
		</div>,
		<div key="seating" className="moved">
			<b>{SOLVE.seatingAfter}</b>
			{SOLVE.seatingMarks.map((mark, index) => (
				<p key={mark}>
					<small>{mark}</small>
					<Pic name="seatingPart" isDecorative={index > 0} />
				</p>
			))}
		</div>,
		<Sync key="sync" ledger="ledgerPart" />,
	];
	return (
		<div className="sec answers">
			<Wave at="top" color="sand" />
			<h2>
				<Rich text={SOLVE.title} />
			</h2>
			<div className="tabs" id="solve-tabs">
				{SOLVE.items.map((item, index) => (
					<button key={item.short} type="button" className={index === 0 ? "is-on" : undefined}>
						{item.short}
						{item.feature && isPreparing(item.feature) && <small>準備中</small>}
					</button>
				))}
			</div>
			<div className="carousel" id="solve-items" role="group" aria-label="解決できること" tabIndex={0}>
				{SOLVE.items.map((item, index) => (
					<article key={item.short}>
						<div className="shot">{shots[index]}</div>
						<div className="text">
							<div className="tags">
								<SolveTags item={item} isFree={index === 0} />
							</div>
							<h3>
								<Rich text={item.title} />
							</h3>
							<p className="body">
								<Rich text={item.body} />
							</p>
						</div>
					</article>
				))}
			</div>
		</div>
	);
}

export function Solve({ d }: { d: Width }) {
	if (d === "sp") return <SolveSp />;
	const figures = [
		{ name: "fig-listing", shot: <Phone name="mapListing" />, person: "cook" },
		{ name: "fig-booking", shot: <Phone name="guestPage" />, person: "telOk" },
		{ name: "fig-ledger", shot: <Tablet name="ledger" />, person: "copyOk" },
		{ name: "fig-wide", shot: <Seating />, person: null },
		{ name: "fig-wide fig-sync", shot: <Sync ledger="ledgerSmall" />, person: "cook" },
	] as const;
	return (
		<div className="sec solve">
			<Wave at="top" color="sand" />
			<h2>
				<Rich text={SOLVE.title} />
			</h2>
			<div className="solutions">
				{SOLVE.items.map((item, index) => {
					const { name, shot, person } = figures[index]!;
					return (
						<article key={item.short} className={index % 2 === 1 ? "is-reversed" : undefined}>
							<div className={`figure ${name}`}>
								<span className="blob" />
								{shot}
								{person && <Pic name={person} className="person" />}
							</div>
							<div className="card">
								<SolveTags item={item} isFree={index === 0} />
								<h3>
									<b>0{index + 1}</b>
									<span>
										<Rich text={item.title} />
									</span>
								</h3>
								<p className="body">
									<Rich text={item.body} />
								</p>
							</div>
						</article>
					);
				})}
			</div>
		</div>
	);
}

export function Offline({ d }: { d: Width }) {
	const icons = ["wifi-off", "refresh-cw"] as const;
	const title = (
		<h2>
			<Rich text={OFFLINE.title} />
		</h2>
	);
	const body = <p className="body">{OFFLINE.body[d]}</p>;
	const note = (
		<p className="note">
			<Rich text={OFFLINE.note[d]} />
		</p>
	);
	if (d === "pc")
		return (
			<div className="sec offline">
				<Wave at="top" color="coral" />
				<div className="inner">
					<div className="words">
						<p className="tag">{OFFLINE.tag}</p>
						{title}
						{body}
					</div>
					<div className="figure">
						<span className="blob" />
						<Tablet name="offline" />
						<div className="callout">
							<b>{OFFLINE.callout}</b>
							<Pic name="offlineCard" />
						</div>
					</div>
				</div>
				<ol className="offline-steps">
					{OFFLINE.steps.map((step, index) => (
						<li key={step.title}>
							<Icon name={icons[index]!} />
							<div>
								<b>{step.title}</b>
								<p>{step.pc}</p>
							</div>
						</li>
					))}
				</ol>
				{note}
			</div>
		);
	return (
		<div className="sec offline">
			<Wave at="top" color="coral" />
			<p className="tag">{OFFLINE.tag}</p>
			{title}
			{body}
			<div className="panes">
				{OFFLINE.steps.map((step, index) => (
					<div key={step.title} className={index === 0 ? "pane" : "pane is-on"}>
						<b>
							<Icon name={icons[index]!} />
							{step.title}
						</b>
						{index === 0 && (
							<div className="shot">
								<p>
									<Pic name="offlineBar" />
								</p>
								<Pic name="offlineRows" />
							</div>
						)}
						<p className="body">{step.sp}</p>
						{index > 0 && (
							<>
								<dl>
									{OFFLINE.results.map(([when, result]) => (
										<div key={when}>
											<dt>{when}</dt>
											<dd>{result}</dd>
										</div>
									))}
								</dl>
								<Fold title={OFFLINE.noteTitle}>{note}</Fold>
							</>
						)}
					</div>
				))}
			</div>
		</div>
	);
}

export function About({ d }: { d: Width }) {
	const title = (
		<h2>
			<Rich text={APP.title} />
		</h2>
	);
	const name = (step: string, index: number) => (
		<p className="step-name">
			<b>{index + 1}</b>
			<span>
				<Rich text={d === "sp" && index === 0 ? step.replace("|", "") : step} />
			</span>
		</p>
	);
	if (d === "sp")
		return (
			<div className="sec about">
				<Wave at="top" color="white" />
				{title}
				<p className="body">{APP.lead}</p>
				<ol>
					{APP.steps.map((step, index) => (
						<li key={step}>
							{name(step, index)}
							{index > 0 && (
								<div className="screen">
									<Pic name={index === 1 ? "chooseDish" : "chooseStore"} />
								</div>
							)}
						</li>
					))}
				</ol>
				<p className="stores">{APP.stores}</p>
			</div>
		);
	return (
		<div className="sec app">
			<Wave at="top" color="white" />
			<div className="title-row">
				<Pic name="explain" className="title-person" />
				<div>
					{title}
					<p className="lead is-center">{APP.lead}</p>
				</div>
			</div>
			<ol>
				{APP.steps.map((step, index) => (
					<li key={step}>
						{name(step, index)}
						<Phone name={(["search", "dish", "map"] as const)[index]!} />
					</li>
				))}
			</ol>
			<p className="stores">{APP.stores}</p>
		</div>
	);
}

export function Demo({ d }: { d: Width }) {
	const title = (
		<h2>
			<Rich text={DEMO.title} />
		</h2>
	);
	if (d === "sp")
		return (
			<div className="sec trial">
				{title}
				<div className="pane is-on">
					<p>
						<Rich text={DEMO.result} />
					</p>
					<div className="seated">
						<Pic name="seatedRows" />
					</div>
				</div>
				<p className="body">{DEMO.body.sp}</p>
				<Button to="full-demo">{DEMO.action}</Button>
			</div>
		);
	return (
		<div className="sec demo">
			<div className="inner">
				<div className="figure">
					<Tablet name="booking" />
					<Pic name="pocket" className="person" />
				</div>
				<div className="words">
					{title}
					<p className="body">{DEMO.body.pc}</p>
					<ol>
						{DEMO.steps.map((step, index) => (
							<li key={step}>
								<b>{index + 1}</b>
								{step}
							</li>
						))}
					</ol>
					<Button to="full-demo">{DEMO.action}</Button>
				</div>
			</div>
		</div>
	);
}
