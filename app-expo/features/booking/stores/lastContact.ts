import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import type { Person } from "@shared/domain/guestContact";

/**
 * 前回の名前・電話・メール。次の予約で打たなくて済むように、この端末にだけ残す。
 *
 * 【設計】
 * - アレルギーと要望は残さない。体のことを黙って覚えておくと、同じ端末を使う家族の予約に混ざる
 * - ブラウザでは残さない（人と共有する端末がある。そちらは自動入力が受け持つ）
 * - 別の人がログインしたら消す
 */
export const LAST_CONTACT_KEY = "booking_last_contact_v1";
type Saved = { userId: string; person: Person };

export async function loadLastContact(userId: string | undefined): Promise<Person | null> {
	if (Platform.OS === "web" || !userId) return null;
	try {
		const saved = JSON.parse((await AsyncStorage.getItem(LAST_CONTACT_KEY)) ?? "null") as Saved | null;
		if (!saved) return null;
		if (saved.userId === userId) return saved.person;
		await AsyncStorage.removeItem(LAST_CONTACT_KEY);
	} catch {
		// 読めなければ、打ってもらえばよい
	}
	return null;
}

export async function saveLastContact(userId: string | undefined, contact: Person): Promise<void> {
	if (Platform.OS === "web" || !userId) return;
	const { name, region, phone, email } = contact;
	const saved: Saved = { userId, person: { name, region, phone, email } };
	try {
		await AsyncStorage.setItem(LAST_CONTACT_KEY, JSON.stringify(saved));
	} catch {
		// 残せなくても、予約は済んでいる
	}
}
