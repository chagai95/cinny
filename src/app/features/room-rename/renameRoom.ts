import { MatrixClient, MsgType, Room } from 'matrix-js-sdk';
import { getRoomCreators } from '../../hooks/useRoomCreators';
import {
  BridgeBot,
  PowerLevelsLike,
  RENAME_ERRORS,
  canSetName,
  findBridgeBot,
  nameLevel,
  pickManagementRoom,
  setPlCommand,
  targetLevel,
} from './bridgeRename';

const powerLevelsOf = (room: Room): PowerLevelsLike | undefined =>
  room.currentState.getStateEvents('m.room.power_levels', '')?.getContent() as
    | PowerLevelsLike
    | undefined;

const creatorsOf = (room: Room): Set<string> => {
  const create = room.currentState.getStateEvents('m.room.create', '');
  return create ? getRoomCreators(create) : new Set();
};

const joinedIds = (room: Room): string[] => room.getJoinedMembers().map((m) => m.userId);

/** The bridge bot that would raise him here (undefined when he can rename already or none). */
export const bridgeBotFor = (mx: MatrixClient, room: Room): BridgeBot | undefined => {
  const me = mx.getSafeUserId();
  return findBridgeBot(joinedIds(room), me, powerLevelsOf(room), creatorsOf(room));
};

export type RenameStep = 'saving' | 'asking-bridge' | 'waiting-bridge';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Set the chat's name; when he lacks the rights in a bridged chat, first ask the bridge to raise
 * him (see bridgeRename.ts). Throws an Error with a plain-language message on failure.
 */
export async function renameRoom(
  mx: MatrixClient,
  room: Room,
  newName: string,
  onStep?: (step: RenameStep) => void,
  waitMs = 20000
): Promise<void> {
  const me = mx.getSafeUserId();
  await room.loadMembersIfNeeded().catch(() => undefined);

  if (!canSetName(powerLevelsOf(room), me, creatorsOf(room))) {
    const bot = bridgeBotFor(mx, room);
    if (!bot) throw new Error(RENAME_ERRORS.noRights);
    onStep?.('asking-bridge');
    const level = targetLevel(bot.botLevel, nameLevel(powerLevelsOf(room)));
    const direct = mx.getAccountData('m.direct' as never)?.getContent() as
      | Record<string, string[]>
      | undefined;
    const mgmt = pickManagementRoom(direct?.[bot.botId], bot.botId, me, (rid) => {
      const r = mx.getRoom(rid);
      return r ? joinedIds(r) : undefined;
    });
    const body = setPlCommand(bot.prefix, room.roomId, me, level, !!mgmt);
    await mx.sendMessage(mgmt ?? room.roomId, { msgtype: MsgType.Text, body } as never);
    onStep?.('waiting-bridge');
    const until = Date.now() + waitMs;
    while (!canSetName(powerLevelsOf(room), me, creatorsOf(room))) {
      if (Date.now() > until) throw new Error(RENAME_ERRORS.bridgeRefused(bot.botId));
      // eslint-disable-next-line no-await-in-loop
      await sleep(400);
    }
  }
  onStep?.('saving');
  await mx.sendStateEvent(room.roomId, 'm.room.name' as never, { name: newName } as never, '');
}
