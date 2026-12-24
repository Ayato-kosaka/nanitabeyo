import { bookingLinkPath, type BookingLink } from "@shared/domain/guestBooking";
import { env } from "../../../lib/env";

/** 店の予約ページ。流入元のコードを付けると、どこから来た予約かを分けて数えられる */
export const bookingUrl = (slug: string, link?: BookingLink) => `${location.origin}${bookingLinkPath(slug, link)}`;
/** 一般向けの «なに食べよ» の店ページ */
export const storePageUrl = (publicPath: string) => `${env.consumerUrl}${publicPath}`;
