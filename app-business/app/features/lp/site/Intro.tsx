import { APP, DEMO, HERO, OFFLINE, PAIN, SOLVE } from "./copy";
import { Icon } from "./icons";
import { type BlockProps, Button, Phone, Pic, Rich, SoonNote, SoonTag, Tablet, TextLink, Wave, type Width } from "./ui";

export function Hero({ d, price }: BlockProps) {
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
						<Rich text={price ? HERO.leadPriced : HERO.leadUnpriced} price={price} />
					</p>
					<div className="fees">
						<div>
							<small>
								<Rich text={HERO.listingFee[price ? d : "pc"]} />
							</small>
							<b>
								0<u>円</u>
							</b>
						</div>
						{price && (
							<div>
								<small>
									<Rich text={HERO.ledgerFee[d]} />
								</small>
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
						{d === "pc" ? (
							<div className="text-links">
								<TextLink to="full-demo">{DEMO.action}</TextLink>
								<TextLink to="doc">資料を請求する</TextLink>
							</div>
						) : (
							<Button to="full-demo">{DEMO.action}</Button>
						)}
					</div>
				</div>
				<div className="stage">
					<Tablet name="ledger" isFirst />
					<Pic name="dishes" className="app-fan" isFirst />
					<div className="badge">
						<p>
							<Rich text={HERO.badge} />
						</p>
					</div>
					<Pic name="guest" className="guest" isFirst />
					<Pic name="cook" className="owner" isFirst />
				</div>
			</div>
			<Wave at="bottom" color="sand" />
		</div>
	);
}

export function Pain({ d }: { d: Width }) {
	return (
		<div className="sec pain">
			<h2>
				<Rich text={PAIN.title} />
			</h2>
			<ol>
				{PAIN.items.map((item, index) => (
					<li key={item.image}>
						<div className="portrait">
							<b>0{index + 1}</b>
							<Pic name={item.image} />
						</div>
						<p>
							<Rich text={d === "sp" && "sp" in item ? item.sp : item.pc} />
						</p>
					</li>
				))}
			</ol>
		</div>
	);
}

const Sync = () => (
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
			<Pic name="ledgerSmall" isDecorative />
			<b>{SOLVE.ledger}</b>
		</div>
	</div>
);

/** スマートフォンは変更後の画面だけを大きく表示し、追加した予約と移動した予約を枠で囲む */
function Seating({ d }: { d: Width }) {
	return (
		<div className="seating">
			{d === "pc" && (
				<div>
					<b>{SOLVE.seatingBefore}</b>
					<Pic name="seatingBefore" />
				</div>
			)}
			<div className="after">
				<b>{SOLVE.seatingAfter}</b>
				{d === "pc" ? (
					<Pic name="seatingAfter" />
				) : (
					<>
						<div className="shot">
							<Pic name="seatingAfter" />
							<i className="mark-1" />
							<i className="mark-2" />
						</div>
						<p className="marks">
							{SOLVE.seatingMarks.map((mark) => (
								<span key={mark}>{mark}</span>
							))}
						</p>
					</>
				)}
			</div>
		</div>
	);
}

export function Solve({ d }: { d: Width }) {
	const isPc = d === "pc";
	const figures = [
		{ name: "fig-listing", shot: <Phone name="map" />, person: "cook" },
		{ name: "fig-booking", shot: <Phone name="guestPage" />, person: "telOk" },
		{ name: "fig-ledger", shot: <Tablet name={isPc ? "ledger" : "ledgerPart"} />, person: "copyOk" },
		{ name: "fig-wide", shot: <Seating d={d} />, person: null },
		{ name: "fig-wide fig-sync", shot: <Sync />, person: "cook" },
	] as const;
	return (
		<div className="sec solve">
			<Wave at="top" color="sand" />
			<h2>
				<Rich text={SOLVE.title} />
			</h2>
			{!isPc && (
				<div className="tabs" id="solve-tabs">
					{SOLVE.items.map((item, index) => (
						<button key={item.short} type="button" className={index === 0 ? "is-on" : undefined}>
							{item.short}
						</button>
					))}
				</div>
			)}
			<div
				className={isPc ? "solutions" : "solutions carousel"}
				{...(!isPc && { id: "solve-items", role: "group", "aria-label": "解決できること", tabIndex: 0 })}>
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
								<p className={index === 0 ? "tag is-free" : "tag"}>{item.tag}</p>
								{item.feature && <SoonTag of={item.feature} />}
								<h3>
									<b>0{index + 1}</b>
									<span>
										<Rich text={item.title} />
									</span>
								</h3>
								<p className="body">
									<Rich text={item.body} />
								</p>
								{isPc && item.feature && <SoonNote of={[item.feature]} />}
							</div>
						</article>
					);
				})}
			</div>
			{!isPc && <SoonNote of={["gourmet-sites"]} />}
		</div>
	);
}

export function Offline({ d }: { d: Width }) {
	const icons = ["wifi-off", "refresh-cw"] as const;
	const words = (
		<div className="words">
			<p className="tag">{OFFLINE.tag}</p>
			<h2>
				<Rich text={OFFLINE.title} />
			</h2>
			<p className="body">{OFFLINE.body[d]}</p>
		</div>
	);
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
					{words}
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
			{words}
			<div className="panes">
				{OFFLINE.steps.map((step, index) => (
					<div key={step.title} className={index === 0 ? "pane" : "pane is-on"}>
						<b>
							<Icon name={icons[index]!} />
							{step.title}
						</b>
						<div className="shot">
							<Pic
								name={index === 0 ? "offlineBar" : "onlineNotice"}
								className={index === 0 ? undefined : "notice-shot"}
							/>
							<Pic name={index === 0 ? "offlineRow" : "onlineRow"} />
						</div>
						<p>{step.sp}</p>
					</div>
				))}
			</div>
			{note}
		</div>
	);
}

export function About({ d }: { d: Width }) {
	const title = (
		<h2>
			<Rich text={APP.title} />
		</h2>
	);
	return (
		<div className="sec app">
			<Wave at="top" color="white" />
			<div className="title-row">
				{d === "pc" ? (
					<>
						<Pic name="explain" className="title-person" />
						<div>
							{title}
							<p className="lead is-center">{APP.lead}</p>
						</div>
					</>
				) : (
					<>
						{title}
						<div className="app-lead">
							<Pic name="explain" />
							<p className="lead">{APP.lead}</p>
						</div>
					</>
				)}
			</div>
			<ol className={d === "sp" ? "app-steps" : undefined}>
				{APP.steps.map((step, index) => (
					<li key={step}>
						<p className="step-name">
							<b>{index + 1}</b>
							<span>
								<Rich text={step} />
							</span>
						</p>
						<Phone name={(["search", "dish", "map"] as const)[index]!} />
					</li>
				))}
			</ol>
			<p className="stores">{APP.stores}</p>
		</div>
	);
}

export function Demo({ d }: { d: Width }) {
	return (
		<div className="sec demo">
			<div className="inner">
				<div className="figure">
					{d === "pc" ? (
						<Tablet name="booking" />
					) : (
						<div className="demo-panes">
							<div className="pane">
								<b>{DEMO.entry}</b>
								<Pic name="bookingPart" />
							</div>
							<div className="pane is-on">
								<b>{DEMO.result}</b>
								<Pic name="bookingResult" />
							</div>
						</div>
					)}
					<Pic name="pocket" className="person" />
				</div>
				<div className="words">
					<h2>
						<Rich text={DEMO.title} />
					</h2>
					<p className="body">{DEMO.body[d]}</p>
					{d === "pc" && (
						<ol>
							{DEMO.steps.map((step, index) => (
								<li key={step}>
									<b>{index + 1}</b>
									{step}
								</li>
							))}
						</ol>
					)}
					<Button to="full-demo">{DEMO.action}</Button>
				</div>
			</div>
		</div>
	);
}
