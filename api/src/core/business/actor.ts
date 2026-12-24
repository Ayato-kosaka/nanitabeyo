/**
 * #2194 «誰が操作したか»。予約の履歴・監査・権限の判定が同じものを読む。
 *
 * 【設計】口ごとに «ログインした人の ID» を引き回さない。共用端末の PIN・POS の鍵・AI・定期処理も
 * 同じ予約の処理を呼ぶため、呼ぶ側の種類が増えても処理の引数を増やさずに済む形にする。
 */
export type ActorContext =
  /** ログインは確かめたが、まだどの店の人でもない（登録の途中） */
  | { kind: 'user'; userId: string; email: string | null }
  | { kind: 'member'; userId: string; memberId: string; name: string }
  /** 共用端末で PIN を入れた人 */
  | { kind: 'staff'; deviceId: string; staffId: string; name: string }
  /** 共用端末。まだ誰も選ばれていない（見るだけ） */
  | { kind: 'device'; deviceId: string; name: string }
  /** 外部のシステム（POS など） */
  | {
      kind: 'api_key';
      apiKeyId: string;
      name: string;
      /** 鍵を作るときに選んだ範囲（外向けの仕様書の語） */
      scopes: readonly string[];
    }
  /** 店の人が自分の AI に頼んだ操作。できることは本人の権限を超えない */
  | { kind: 'store_ai'; userId: string; memberId: string; name: string }
  | { kind: 'voice_ai'; callId: string | null }
  | { kind: 'guest'; userId: string | null }
  | { kind: 'guest_ai'; userId: string | null }
  | { kind: 'media'; connectionId: string; name: string }
  /** 当社の運営 */
  | { kind: 'operator'; userId: string; role: 'admin' | 'support' }
  /** 定期処理・外への送信など。`auto_assign` は自動配席 */
  | { kind: 'system'; job: string };

/** `booking.reservation_events.actor_kind` の値域（`reservations.created_by_kind` も同じ） */
export type EventActorKind =
  | 'guest'
  | 'member'
  | 'staff'
  | 'store_ai'
  | 'guest_ai'
  | 'voice_ai'
  | 'media'
  | 'pos'
  | 'auto_assign'
  | 'system';

export type EventActor = {
  actorKind: EventActorKind;
  actorId: string | null;
  actorName: string | null;
  deviceId: string | null;
};

/** 予約の履歴に残す形 */
export function toEventActor(actor: ActorContext): EventActor {
  const row = (
    actorKind: EventActorKind,
    actorId: string | null,
    actorName: string | null = null,
    deviceId: string | null = null,
  ): EventActor => ({ actorKind, actorId, actorName, deviceId });
  switch (actor.kind) {
    case 'user':
      return row('member', actor.userId);
    case 'member':
      return row('member', actor.memberId, actor.name);
    case 'staff':
      return row('staff', actor.staffId, actor.name, actor.deviceId);
    case 'device':
      return row('staff', null, actor.name, actor.deviceId);
    case 'api_key':
      return row('pos', actor.apiKeyId, actor.name);
    case 'store_ai':
      return row('store_ai', actor.memberId, actor.name);
    case 'voice_ai':
      return row('voice_ai', actor.callId);
    case 'guest':
      return row('guest', actor.userId);
    case 'guest_ai':
      return row('guest_ai', actor.userId);
    case 'media':
      return row('media', actor.connectionId, actor.name);
    case 'operator':
      return row('system', actor.userId, 'operator');
    case 'system':
      return actor.job === 'auto_assign'
        ? row('auto_assign', null)
        : row('system', null, actor.job);
  }
}

export type AuditActorKind =
  | 'member'
  | 'staff'
  | 'api_key'
  | 'ai'
  | 'operator'
  | 'system';

/** 設定・権限・お金の操作の履歴（`business.audit_logs`）に残す形 */
export function toAuditActor(actor: ActorContext): {
  actorKind: AuditActorKind;
  actorId: string | null;
  actorName: string | null;
} {
  const { actorId, actorName } = toEventActor(actor);
  const kinds: Record<ActorContext['kind'], AuditActorKind> = {
    user: 'member',
    member: 'member',
    staff: 'staff',
    device: 'staff',
    api_key: 'api_key',
    store_ai: 'ai',
    voice_ai: 'ai',
    guest_ai: 'ai',
    guest: 'system',
    media: 'api_key',
    operator: 'operator',
    system: 'system',
  };
  return { actorKind: kinds[actor.kind], actorId, actorName };
}
