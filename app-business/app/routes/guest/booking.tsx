export default function GuestBookingScreen() {
	return (
		<div className="flex flex-col gap-4 pt-8">
			<h1 className="text-title font-bold">予約する</h1>
			<p>人数・日・時刻を選ぶと、席を仮に押さえます。</p>
			<ul className="divide-y divide-line border-y border-line">
				<li className="py-3">
					<p className="font-bold">何名で・いつ</p>
					<p className="text-note text-ink-3">入れる時刻だけが出ます</p>
				</li>
				<li className="py-3">
					<p className="font-bold">お名前と電話</p>
					<p className="text-note text-ink-3">アレルギーがあれば、ここで伝えられます</p>
				</li>
			</ul>
		</div>
	);
}
