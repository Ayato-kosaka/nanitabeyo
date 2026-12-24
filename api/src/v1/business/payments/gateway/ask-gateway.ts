import { unavailable } from '../../../../core/business';
import {
  GatewayRejectedError,
  GatewayUnavailableError,
} from './payment-gateway';

export const isGatewayError = (
  error: unknown,
): error is GatewayRejectedError | GatewayUnavailableError =>
  error instanceof GatewayUnavailableError ||
  error instanceof GatewayRejectedError;

/**
 * 相手の都合の失敗を、画面が «少し待ってからもう一度» と出せる返事にする。
 * 見回りや通知の処理では使わない（そこでは元の例外で、やり直すかどうかを決める）。
 */
export async function askGateway<T>(
  work: () => Promise<T>,
  onFailed?: (reason: string) => void,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isGatewayError(error)) throw error;
    onFailed?.(error.reason);
    throw unavailable('SERVICE_UNAVAILABLE', error.reason);
  }
}
