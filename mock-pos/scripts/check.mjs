/** 起動中の模擬の POS で、適合試験を順に流す。使い方: node mock-pos/scripts/check.mjs [--long] [番号...] */
const args = process.argv.slice(2);
const base = process.env.MOCK_POS_URL ?? "http://127.0.0.1:5392";
const headers = {
	"content-type": "application/json",
	...(process.env.MOCK_POS_PASSWORD
		? { authorization: `Basic ${Buffer.from(`pos:${process.env.MOCK_POS_PASSWORD}`).toString("base64")}` }
		: {}),
};
const only = args.filter((arg) => /^\d+$/.test(arg)).map(Number);
const { scenarios } = await (await fetch(`${base}/api/state`, { headers })).json();
let failed = 0;
for (const { id, title, isLong } of scenarios) {
	if (only.length > 0 ? !only.includes(id) : isLong && !args.includes("--long")) {
		if (only.length === 0) console.log(`--  ${id} ${title}（12 分かかるため省略。--long で実行）`);
		continue;
	}
	const response = await fetch(`${base}/api/action`, {
		method: "POST",
		headers,
		body: JSON.stringify({ type: "scenario", id }),
	});
	let { data, error } = await response.json();
	while (!data && !error) {
		await new Promise((resolve) => setTimeout(resolve, 5_000));
		data = (await (await fetch(`${base}/api/state`, { headers })).json()).scenarios.find(
			(item) => item.id === id,
		).result;
	}
	if (!data?.isOk) failed++;
	console.log(`${data?.isOk ? "OK" : "NG"}  ${id} ${title} ${data ? `${data.seconds}秒 ${data.text}` : error}`);
}
process.exit(failed > 0 ? 1 : 0);
