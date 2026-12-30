// #2357 ER 図の画面。出力した HTML に埋め込むため、外部のファイルを読み込まない。
(() => {
	const ERD = window.ERD;
	const isDiff = ERD.mode === "diff";
	const $ = (id) => document.getElementById(id);
	const main = $("main");
	const CHANGE = { added: ["＋", "追加"], changed: ["△", "変更"], removed: ["－", "廃止"] };
	const STATUS_CLASS = { added: "new", changed: "chg", removed: "del", same: "" };
	const SVG = "http://www.w3.org/2000/svg";
	/** 差分の場合は、変更した表だけを最初に表示する */
	let onlyChanges = isDiff;
	let current = "top";

	/* ---------- 部品 ---------- */
	function el(tag, className, ...children) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
		return node;
	}
	function button(className, label, onClick) {
		const node = el("button", className, ...[label].flat());
		node.type = "button";
		if (onClick) node.addEventListener("click", onClick);
		return node;
	}
	const table = (id) => ERD.tables[id];
	const physical = (id) => id.replace(/^public\./, "");
	const isChanged = (id) => table(id).status !== "same";
	const visible = (ids) => (onlyChanges ? ids.filter(isChanged) : ids);
	const statusBadge = (item) =>
		isDiff && el("span", `bd ${STATUS_CLASS[item.status]}`, item.status === "same" ? "変更なし" : item.label);
	const mark = (change) => change && el("span", `mk ${change}`, CHANGE[change].join(" "));

	/** 押した状態を示すボタンの組 */
	function segment(options, selected, onSelect) {
		const group = el("div", "seg");
		for (const [label, value] of options) {
			const option = button("", label, () => {
				for (const other of group.children) other.setAttribute("aria-pressed", String(other === option));
				onSelect(value);
			});
			option.setAttribute("aria-pressed", String(value === selected));
			group.append(option);
		}
		return group;
	}
	function changeSwitch() {
		if (!isDiff) return null;
		const group = segment(
			[
				["差分だけを表示", true],
				["全体を表示", false],
			],
			onlyChanges,
			(value) => {
				onlyChanges = value;
				buildNav();
				go(hasDiagram(current) || !find(current) ? current : "top");
			},
		);
		group.classList.add("mode");
		group.setAttribute("role", "group");
		group.setAttribute("aria-label", "表示する範囲");
		return group;
	}

	/* ---------- 線 ---------- */
	/* 線の端: 1 件 = 2 本の縦線、0 または 1 件 = 丸と縦線、複数 = 三つ又と丸 */
	function lineEnd([x, y], [dx, dy], many, optional) {
		const at = (distance, side) => `${x + dx * distance - dy * side} ${y + dy * distance + dx * side}`;
		const stroke = 'stroke="currentColor" stroke-width="1.5"';
		const shape = many
			? [7, -7, 0].map((side) => `M${at(13, 0)}L${at(0, side)}`).join("")
			: `M${at(8, 6)}L${at(8, -6)}${optional ? "" : `M${at(12, 6)}L${at(12, -6)}`}`;
		const distance = many ? 18 : 15;
		const circle = optional
			? `<circle cx="${x + dx * distance}" cy="${y + dy * distance}" r="4.5" fill="var(--soft)" ${stroke}/>`
			: "";
		return `<path d="${shape}" ${stroke} fill="none"/>${circle}`;
	}
	function direction(from, to) {
		const [x, y] = [to[0] - from[0], to[1] - from[1]];
		const length = Math.hypot(x, y) || 1;
		return [x / length, y / length];
	}
	function drawLines(edges, width, height) {
		const svg = document.createElementNS(SVG, "svg");
		svg.setAttribute("width", width);
		svg.setAttribute("height", height);
		svg.setAttribute("aria-hidden", "true");
		svg.innerHTML = edges
			.map(({ points, kind, required }) => {
				const [first, last] = [points[0], points.at(-1)];
				const manyFrom = kind === "manyToMany" || kind === "logical";
				const path = `M${points.map((point) => point.join(" ")).join("L")}`;
				const dash = kind === "logical" ? ' stroke-dasharray="5 5"' : "";
				return (
					`<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.5"${dash}/>` +
					lineEnd(first, direction(first, points[1]), manyFrom, manyFrom || !required) +
					lineEnd(last, direction(last, points.at(-2)), kind === "many" || kind === "manyToMany", true)
				);
			})
			.join("");
		return svg;
	}
	const LEGEND_LINES = [
		["1 件に対して 0 件以上", "many", true],
		["0 または 1 件に対して 0 件以上", "many", false],
		["1 件に対して 0 または 1 件", "one", true],
		["双方が複数（中間の表で対応）", "manyToMany", true],
	];
	function lineLegend() {
		return el(
			"div",
			"how",
			...LEGEND_LINES.map(([label, kind, required]) => {
				const points = [
					[2, 11],
					[72, 11],
				];
				return el("div", "", drawLines([{ points, kind, required }], 74, 22), el("span", "", label));
			}),
		);
	}

	/* ---------- 図 ---------- */
	/** 図を動かした直後のクリックで、表の詳細を開かないようにする */
	let moved = false;
	function canvas(width, height, fill) {
		const stage = el("div", "st");
		const sizer = el("div", "sz", stage);
		const view = el("div", "cv", sizer);
		view.tabIndex = 0;
		view.setAttribute("aria-label", "ER 図。ドラッグまたはスクロールで移動できます");
		stage.style.width = `${width}px`;
		stage.style.height = `${height}px`;
		fill(stage);
		let scale = 1;
		const setScale = (value) => {
			scale = Math.max(0.35, Math.min(1.6, value));
			stage.style.transform = `scale(${scale})`;
			sizer.style.width = `${width * scale}px`;
			sizer.style.height = `${height * scale}px`;
		};
		const fitScale = () => (view.clientWidth - 2) / width;
		let start = null;
		view.addEventListener("pointerdown", (event) => {
			moved = false;
			if (event.pointerType === "mouse" && event.button === 0)
				start = { x: event.clientX, y: event.clientY, left: view.scrollLeft, top: scrollY };
		});
		const move = (event) => {
			if (!start) return;
			if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
				moved = true;
				view.classList.add("drag");
			}
			view.scrollLeft = start.left - event.clientX + start.x;
			scrollTo(scrollX, start.top - event.clientY + start.y);
		};
		const release = () => {
			start = null;
			view.classList.remove("drag");
			if (!view.isConnected) {
				removeEventListener("pointermove", move);
				removeEventListener("pointerup", release);
			}
		};
		addEventListener("pointermove", move);
		addEventListener("pointerup", release);
		return {
			view,
			zoom: (step) => setScale(scale + step),
			fit: () => setScale(Math.min(1, fitScale())),
			/** 文字を読める大きさを下限とし、収まらない分は横に動かす */
			start: () => setScale(Math.max(innerWidth < 700 ? 0.8 : 0.74, Math.min(1, fitScale()))),
			center: (node) => {
				view.scrollLeft = node.offsetLeft * scale - view.clientWidth / 2 + 118;
				node.scrollIntoView({ block: "center" });
			},
		};
	}
	function zoomButtons(drawing) {
		const named = (label, name, onClick) => {
			const node = button("", label, onClick);
			if (name) node.setAttribute("aria-label", name);
			return node;
		};
		return el(
			"div",
			"zm",
			named("−", "縮小する", () => drawing.zoom(-0.15)),
			named("＋", "拡大する", () => drawing.zoom(0.15)),
			named("画面に合わせる", "", drawing.fit),
		);
	}
	function legend(extra) {
		const statuses = isDiff
			? [
					["new", "新規の表"],
					["chg", "変更した表"],
					["del", "廃止した表"],
					["", "変更の無い表"],
				].filter(([name]) => name || !onlyChanges)
			: [];
		return el(
			"div",
			"lg",
			...statuses.map(([name, label]) => el("span", `bd ${name}`, label)),
			...(isDiff && extra ? Object.keys(CHANGE).map((change) => mark(change)) : []),
			extra && el("span", "", extra),
		);
	}
	function tableNode({ table: id, x, y, height, rows }) {
		const item = table(id);
		const className = rows ? (isDiff ? STATUS_CLASS[item.status] : "now") : "ref";
		const node = button(
			`nd ${className}`,
			el(
				"span",
				"h",
				el("b", "", item.name),
				el("small", "", el("i", "", rows ? id.split(".")[1] : physical(id)), rows && statusBadge(item)),
			),
			() => {
				if (!moved) open(id);
			},
		);
		node.dataset.table = id;
		node.style.cssText = `left:${x}px;top:${y}px;height:${height}px`;
		if (!rows) return node;
		for (const columnId of rows) {
			const column = item.columns.find((other) => other.id === columnId);
			const change = item.status === "changed" ? column.change : "";
			const key = column.keys.find((name) => name !== "一意") ?? "";
			const row = el("span", `r ${change ?? ""}`, el("u", "", key), el("span", "", column.name));
			if (change) row.append(el("em", "", CHANGE[change].join(" ")));
			node.append(row);
		}
		const rest = item.columns.filter((column) => !rows.includes(column.id));
		if (rest.length) {
			const changed = item.status === "changed" ? rest.filter((column) => column.change).length : 0;
			node.append(el("span", "m", `ほか ${rest.length} 項目${changed ? `（変更 ${changed}）` : ""}`));
		}
		return node;
	}
	function tableList(ids) {
		return el(
			"ul",
			"tl",
			...ids.map((id) => {
				const item = table(id);
				const content = [
					el("b", "", item.name),
					statusBadge(item),
					el("code", "", physical(id)),
					el("span", "x", item.description),
				];
				return el(
					"li",
					"",
					button("", content.filter(Boolean), () => open(id)),
				);
			}),
		);
	}

	/* ---------- 領域 ---------- */
	const layoutOf = (diagram) => (onlyChanges ? diagram.changed : diagram.all);
	const diagramsOf = (area) => area.diagrams.filter(layoutOf);
	const shownAreas = () => ERD.areas.filter((area) => diagramsOf(area).length);
	function find(id) {
		for (const area of ERD.areas) {
			const diagram = area.diagrams.find((other) => other.id === id);
			if (diagram) return { area, diagram };
		}
		return null;
	}
	const hasDiagram = (id) => Boolean(find(id) && layoutOf(find(id).diagram));
	const diagramWith = (id) =>
		ERD.areas.flatMap((area) => area.diagrams).find((diagram) => diagram.tables.includes(id) && layoutOf(diagram))?.id;

	function showArea(id, highlighted) {
		const { area, diagram } = find(id);
		const layout = layoutOf(diagram);
		const diagrams = diagramsOf(area);
		main.append(el("h2", "", area.name), el("p", "d", `${area.description}。`));
		if (diagrams.length > 1)
			main.append(
				el(
					"div",
					"chips",
					...diagrams.map((other) => {
						const chip = button("", other.name, () => go(other.id));
						chip.setAttribute("aria-pressed", String(other.id === id));
						return chip;
					}),
				),
			);
		main.append(el("h3", "", diagram.name));
		if (diagram.description) main.append(el("p", "d", diagram.description));
		const drawing = canvas(layout.width, layout.height, (stage) => {
			stage.append(drawLines(layout.edges, layout.width, layout.height), ...layout.nodes.map(tableNode));
		});
		const hasRelated = layout.nodes.some((node) => !node.rows);
		main.append(
			el(
				"div",
				"bar",
				legend(
					hasRelated ? (onlyChanges ? "破線 = 変更の無い表、ほかの図で定義する表" : "破線 = ほかの図で定義する表") : "",
				),
				zoomButtons(drawing),
			),
			drawing.view,
		);
		drawing.start();
		for (const edge of layout.edges.filter((other) => other.kind === "logical")) {
			const link = ERD.logicalLinks.find((other) => other.from === edge.from && other.to === edge.to);
			main.append(el("p", "d", `破線の関係は、${link.description}`));
		}
		const node = highlighted && drawing.view.querySelector(`[data-table="${highlighted}"]`);
		if (node) {
			node.classList.add("hit");
			drawing.center(node);
		}
		main.append(el("h3", "", "この図の表"), tableList(visible(diagram.tables)));
	}

	/* ---------- 全体 ---------- */
	function conceptDiagram() {
		const { width, height, nodeWidth, nodeHeight, zones, nodes, edges } = ERD.overview;
		const shown = new Set(nodes.map((node) => node.id));
		const lines = edges.filter((edge) => shown.has(edge.from) && shown.has(edge.to));
		return canvas(width, height, (stage) => {
			for (const zone of zones) {
				const title = el("b", "", zone.name);
				if (zone.titleX) title.style.left = `${zone.titleX}px`;
				const box = el("div", "zn", title);
				box.style.cssText = `left:${zone.x}px;top:${zone.y}px;width:${zone.width}px;height:${zone.height}px`;
				stage.append(box);
			}
			const svg = drawLines(lines, width, height);
			for (const { label } of lines) {
				if (!label) continue;
				const text = document.createElementNS(SVG, "text");
				text.setAttribute("x", label.x);
				text.setAttribute("y", label.y);
				text.setAttribute("text-anchor", label.anchor ?? "middle");
				text.setAttribute("class", "lb");
				text.textContent = label.text;
				svg.append(text);
			}
			stage.append(svg);
			for (const { x, y, name, note, diagram, table: id } of nodes) {
				const { status } = table(id);
				const className = isDiff ? STATUS_CLASS[status] : "now";
				const node = button(
					`en ${className}${onlyChanges && status === "same" ? " dim" : ""}`,
					[el("b", "", name), el("small", "", note)],
					() => {
						if (moved) return;
						if (hasDiagram(diagram)) go(diagram, id);
						else open(id);
					},
				);
				node.style.cssText = `left:${x}px;top:${y}px;width:${nodeWidth}px;height:${nodeHeight}px`;
				stage.append(node);
			}
		});
	}
	const tablesOf = (area) => [...new Set(area.diagrams.flatMap((diagram) => diagram.tables))];
	const withStatus = (ids, status) => ids.filter((id) => table(id).status === status);
	function areaCard(area) {
		const ids = tablesOf(area);
		const parts = [
			["新規", "added"],
			["変更", "changed"],
			["廃止", "removed"],
		]
			.map(([label, status]) => [label, withStatus(ids, status).length])
			.filter(([, count]) => count)
			.map(([label, count]) => `${label} ${count} 表`);
		const count = isDiff ? parts.join("・") || "変更なし" : `${ids.length} 表`;
		return button("", [el("b", "", area.name), el("em", "", count), el("span", "", area.description)], () =>
			go(diagramsOf(area)[0].id),
		);
	}
	/** 領域ごとに、変更した表の名前を並べる */
	function changeTable() {
		const rows = ERD.areas
			.map((area) => [area, tablesOf(area).filter(isChanged)])
			.filter(([, ids]) => ids.length)
			.map(([area, ids]) => {
				const cell = el("td");
				for (const [label, status] of [
					["新規", "added"],
					["変更", "changed"],
					["廃止", "removed"],
				]) {
					const found = withStatus(ids, status);
					if (!found.length) continue;
					const links = found.map((id, i) =>
						el("span", "nb", tableLink(id, table(id).name), i < found.length - 1 && "、"),
					);
					cell.append(el("p", "cl", el("span", `bd ${STATUS_CLASS[status]}`, label), " ", ...links));
				}
				const heading = el("th", "", area.name);
				heading.scope = "row";
				return el("tr", "", heading, cell);
			});
		return el("table", "pl", el("tbody", "", ...rows));
	}
	function showOverview() {
		const drawing = conceptDiagram();
		main.append(
			el("h2", "", "全体の関係（概念 ER 図）"),
			el("p", "d", ERD.overview.description),
			lineLegend(),
			el("div", "bar", legend(""), zoomButtons(drawing)),
			drawing.view,
			el("h3", "", isDiff ? "領域ごとの変更" : "領域"),
			el("div", "ar", ...shownAreas().map(areaCard)),
		);
		drawing.start();
		if (isDiff) main.append(el("h3", "", "変更した表"), changeTable());
		main.append(
			el("h3", "", "設計の方針"),
			el(
				"table",
				"pl",
				el(
					"tbody",
					"",
					...ERD.principles.map(({ name, description }) => {
						const heading = el("th", "", name);
						heading.scope = "row";
						return el("tr", "", heading, el("td", "", description));
					}),
				),
			),
		);
	}

	/* ---------- 一覧 ---------- */
	function showList() {
		const input = el("input");
		input.type = "search";
		input.placeholder = "例: キャンセル、guest、報酬";
		input.setAttribute("aria-label", "表と項目を検索する");
		const count = el("p", "d");
		const result = el("div");
		const ids = [...new Set(ERD.areas.flatMap(tablesOf))];
		const text = Object.fromEntries(
			ids.map((id) => {
				const { name, description, columns } = table(id);
				const words = columns.map((column) => `${column.id} ${column.name}`);
				return [id, [id, name, description, ...words].join(" ").toLowerCase()];
			}),
		);
		let status = "";
		const draw = () => {
			const query = input.value.trim().toLowerCase();
			const found = visible(ids).filter(
				(id) => (!status || table(id).status === status) && (!query || text[id].includes(query)),
			);
			count.textContent = found.length ? `${found.length} 表` : "該当する表がありません。";
			result.replaceChildren(tableList(found));
		};
		input.addEventListener("input", draw);
		const statuses = [
			["新規", "added"],
			["変更", "changed"],
			["廃止", "removed"],
			["変更なし", "same"],
		].filter(([, value]) => visible(ids).some((id) => table(id).status === value));
		const filter =
			isDiff &&
			statuses.length > 1 &&
			segment([["すべて", ""], ...statuses], "", (value) => {
				status = value;
				draw();
			});
		main.append(
			el("h2", "", "表の一覧"),
			el("p", "d", "表と項目の名前（日本語・英語）で検索できます。"),
			el("div", "f", input, filter),
			count,
			result,
		);
		draw();
	}

	/* ---------- 表の詳細 ---------- */
	const drawer = $("dr");
	const content = $("in");
	let history_ = [];
	function tableLink(id, label) {
		if (!table(id)) return el("span", "", label ?? physical(id));
		return button("lk", label ?? `${table(id).name}（${physical(id)}）`, () => open(id));
	}
	function columnRow(item, column) {
		const change = item.status === "changed" ? column.change : "";
		const link = item.links.find((other) => other.columns.length === 1 && other.columns[0] === column.id);
		const composite = item.links.find((other) => other.columns.includes(column.id) && column.id !== "store_id");
		const target = link ?? composite;
		const type = el("td", "", el("code", "", column.type), ` ${column.required ? "必須" : "任意"}`);
		if (column.default) type.append(el("span", "nt", "初期値 ", el("code", "", column.default)));
		if (column.values) type.append(el("span", "nt", `値 ${column.values.join("・")}`));
		if (target)
			type.append(
				el("span", "nt", "参照先 ", tableLink(target.to)),
				target.onDelete && el("span", "nt", `参照先の削除時: ${target.onDelete}`),
			);
		return el(
			"tr",
			change ? `cg ${change}` : "",
			el(
				"td",
				"",
				el("b", "", column.name),
				el("code", "", column.id),
				change && el("span", "nt", mark(change), column.before ? ` 変更前: ${column.before}` : ""),
				column.note && el("span", "nt", column.note),
			),
			el("td", "ky", column.keys.join(" ")),
			type,
		);
	}
	function columnTable(item) {
		const columns =
			item.status === "changed"
				? [...item.columns].sort((a, b) => Number(Boolean(b.change)) - Number(Boolean(a.change)))
				: item.columns;
		const head = el(
			"thead",
			"",
			el("tr", "", ...["項目", "キー", "型・必須・初期値"].map((name) => el("th", "", name))),
		);
		return el("table", "cols", head, el("tbody", "", ...columns.map((column) => columnRow(item, column))));
	}
	function facts(item) {
		const list = el("dl");
		const personal = item.personalData === null ? "" : item.personalData ? "含む" : "含まない";
		for (const [name, value] of [
			["役割", item.description],
			[item.status === "added" ? "追加の理由" : "設けた理由", item.reason],
			["個人情報", personal],
		])
			if (value) list.append(el("dt", "", name), el("dd", "", value));
		return list;
	}
	function open(id, isBack) {
		const item = table(id);
		if (!item) return;
		if (!isBack) history_.push(id);
		$("bk").hidden = history_.length < 2;
		content.replaceChildren(
			el("h2", "", item.name),
			el("p", "d", statusBadge(item), " ", el("code", "", id)),
			facts(item),
		);
		const diagram = diagramWith(id);
		if (diagram && diagram !== current)
			content.append(
				el(
					"p",
					"d",
					button("lk", "この表を図で表示する", () => {
						drawer.close();
						go(diagram, id);
					}),
				),
			);
		const hasChange = item.columns.some((column) => item.status === "changed" && column.change);
		const count = item.columns.filter((column) => item.status === "removed" || column.change !== "removed").length;
		content.append(
			el("h3", "", `項目（${count}）${hasChange ? " — 色の付いた行が変更した項目" : ""}`),
			columnTable(item),
		);
		const users = Object.values(ERD.tables).filter(
			(other) => other.id !== id && other.links.some((link) => link.to === id),
		);
		if (users.length)
			content.append(
				el("h3", "", `この表を参照する表（${users.length}）`),
				el(
					"ul",
					"rel",
					...users.map((other) => {
						const { oneToOne } = other.links.find((link) => link.to === id);
						return el(
							"li",
							"",
							tableLink(other.id),
							el("small", "", `${oneToOne ? "1 対 1" : "1 対 多"}　${other.description}`),
						);
					}),
				),
			);
		if (item.rules.length) {
			const rules = [...item.rules].sort((a, b) => Number(Boolean(b.change)) - Number(Boolean(a.change)));
			const details = el(
				"details",
				"",
				el("summary", "", "制約と索引"),
				...rules.map((rule) => {
					const change = item.status === "changed" && rule.change;
					return el("code", change ? `cg ${change}` : "", mark(change), change && " ", rule.text);
				}),
			);
			details.open = item.status === "changed" && rules.some((rule) => rule.change);
			content.append(details);
		}
		if (!drawer.open) drawer.showModal();
		drawer.scrollTop = 0;
	}
	drawer.addEventListener("close", () => (history_ = []));
	drawer.addEventListener("click", (event) => {
		if (event.target === drawer) drawer.close();
	});
	$("cl").addEventListener("click", () => drawer.close());
	$("bk").addEventListener("click", () => {
		history_.pop();
		open(history_.at(-1), true);
	});

	/* ---------- 移動 ---------- */
	const nav = $("nav");
	function buildNav() {
		const tabs = [
			["top", "全体"],
			...shownAreas().map((area) => [diagramsOf(area)[0].id, area.name]),
			["all", "表の一覧"],
		];
		nav.replaceChildren(
			...tabs.map(([id, label]) => {
				const tab = button("", label, () => go(id));
				tab.dataset.id = id;
				return tab;
			}),
		);
	}
	function go(id, highlighted, isFirst) {
		current = id;
		main.replaceChildren(...[changeSwitch()].filter(Boolean));
		if (id === "top") showOverview();
		else if (id === "all") showList();
		else showArea(id, highlighted);
		const tabId = find(id) ? diagramsOf(find(id).area)[0].id : id;
		for (const tab of nav.children) {
			tab.setAttribute("aria-current", String(tab.dataset.id === tabId));
			if (tab.dataset.id === tabId && !isFirst) tab.scrollIntoView({ block: "nearest", inline: "center" });
		}
		try {
			history.replaceState(null, "", `#${id}`);
		} catch {
			// 埋め込みの画面では、URL の変更が許可されない場合がある
		}
		const top = nav.parentElement.offsetTop;
		if (!isFirst && !highlighted && scrollY > top) scrollTo(0, top);
	}
	buildNav();
	const requested = location.hash.slice(1);
	if (find(requested) && !hasDiagram(requested)) {
		onlyChanges = false;
		buildNav();
	}
	go(requested === "all" || find(requested) ? requested : "top", null, true);
	/** 撮影と動作の確認で使う */
	window.ERDUI = {
		open,
		go,
		setOnlyChanges(value) {
			onlyChanges = isDiff && value;
			buildNav();
			go("top");
		},
	};
})();
