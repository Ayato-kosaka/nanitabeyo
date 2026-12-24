export default function GuestManageScreen() {
	return (
		<div className="flex flex-col gap-4 pt-8">
			<h1 className="text-title font-bold">ご予約の確認</h1>
			<p>日時の変更・取消と、店からのお知らせを見られます。</p>
			<ul className="divide-y divide-line border-y border-line">
				<li className="py-3">
					<p className="font-bold">変更と取消</p>
					<p className="text-note text-ink-3">締め切りを過ぎたら、店の電話をご案内します</p>
				</li>
			</ul>
		</div>
	);
}
