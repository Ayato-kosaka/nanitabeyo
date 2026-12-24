import type { ActorContext } from '../../../core/business';

/**
 * 店が入れた値の «だれが» の列（uuid・必須）に入れる ID。
 * 共用端末で PIN を入れた人はログインの ID を持たないので、名簿の ID を入れる。
 */
export function profileUserId(actor: ActorContext): string {
  switch (actor.kind) {
    case 'staff':
      return actor.staffId;
    case 'device':
      return actor.deviceId;
    default:
      if ('userId' in actor && actor.userId) return actor.userId;
      throw new Error('STORE_EDITOR_UNKNOWN');
  }
}
