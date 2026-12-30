import { badRequest } from '../../core/business';

/**
 * #2267 お客様へのお知らせが届く連絡先か。
 *
 * 【設計】お知らせの手段は、メールと、アプリにログインしている利用者へのアプリ内通知の 2 つである。
 * ログインの有無は入力（shared/contracts/guestBooking.ts）から分からないため、ここで検査する。
 * 電話番号だけの登録では、予約の確定も変更も届かないため、ログインしていないお客様には受け付けない。
 */
export async function requireNoticeAddress(
  input: { email?: string | null },
  /** 登録するお客様に、アプリ内通知が届くか */
  isToldInApp: () => Promise<boolean>,
): Promise<void> {
  if (input.email || (await isToldInApp())) return;
  throw badRequest('VALIDATION_ERROR', 'an email is required without login', {
    issues: [{ path: 'email', code: 'custom', message: 'email_required' }],
  });
}
