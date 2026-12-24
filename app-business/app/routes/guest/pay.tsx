export default function GuestPayScreen() {
	return (
		<div className="flex flex-col gap-4 pt-8">
			<h1 className="text-title font-bold">お支払い</h1>
			<p>店から届いた請求の内容を確かめて支払います。</p>
			<ul className="divide-y divide-line border-y border-line">
				<li className="py-3">
					<p className="font-bold">内容</p>
					<p className="text-note text-ink-3">何の費用か・いくらか・店の名前</p>
				</li>
			</ul>
		</div>
	);
}
