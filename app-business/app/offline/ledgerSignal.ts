import { LEDGER_SIGNAL_EVENT, ledgerSignalTopic } from "@shared/contracts/ledger";
import { hasSupabase } from "../lib/env";
import { getSessionState } from "../lib/session";
import { supabase } from "../lib/session/supabase";

/** 合図の届かない間に、台帳の続きを取りに行く間隔 */
const POLL_MS = 10_000;
/** 裏に回ったタブは、この回数に 1 回だけ取りに行く */
const HIDDEN_TICKS = 6;
const REJOIN_MS = 30_000;

/**
 * #2194 «台帳が変わった» を知らせる。
 *
 * 【設計】Supabase Realtime の非公開チャンネル（店ごと）で合図を受ける。設定の無い環境・外部システムに埋め込んだ画面・
 * チャンネルが切れている間は、10 秒ごとに知らせたことにする。どちらでも «続きを取りに行く» のは同じ 1 本の道なので、
 * 合図の有無で画面の動きは変わらない（遅れが変わるだけ）。
 */
export function listenToLedger(storeId: string, listener: () => void): () => void {
	let isJoined = false;
	let isStopped = false;
	let ticks = 0;
	let leave: (() => void) | null = null;
	let rejoin: ReturnType<typeof setTimeout> | undefined;

	const poll = setInterval(() => {
		ticks++;
		if (isJoined || !navigator.onLine) return;
		if (document.visibilityState === "hidden" && ticks % HIDDEN_TICKS !== 0) return;
		listener();
	}, POLL_MS);

	const join = async (): Promise<void> => {
		const session = getSessionState();
		if (!hasSupabase || session.status !== "signed_in" || session.via === "dev") return;
		const client = await supabase();
		// ログインした人の鍵で入る。共用端末はログインを持たないので、公開の鍵のまま端末の ID で入る
		await client.realtime.setAuth();
		if (isStopped) return;
		const channel = client.channel(ledgerSignalTopic(storeId, session.via === "device" ? session.userId : null), {
			config: { private: true },
		});
		leave = () => void client.removeChannel(channel);
		channel
			.on("broadcast", { event: LEDGER_SIGNAL_EVENT }, () => listener())
			.subscribe((status) => {
				isJoined = status === "SUBSCRIBED";
				// 入るまでの間に変わったぶんを取る
				if (isJoined) listener();
				// 通信の失敗は部品が自分で入り直す。閉じられた（鍵の期限など）ときだけ、こちらで入り直す
				if (status === "CLOSED") retryLater();
			});
	};
	const retryLater = () => {
		if (isStopped) return;
		leave = null;
		clearTimeout(rejoin);
		rejoin = setTimeout(start, REJOIN_MS);
	};
	const start = () => void join().catch(retryLater);
	start();

	return () => {
		isStopped = true;
		clearInterval(poll);
		clearTimeout(rejoin);
		leave?.();
	};
}
