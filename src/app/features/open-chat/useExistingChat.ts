import { useCallback, useEffect, useRef, useState } from 'react';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { reviveSkippedRoom } from '../../../client/lite-room-load';
import { ExistingChatResult, findExistingChat } from './findExistingChat';

/** Loading a chat that lite mode left out must not spin forever. */
const OPEN_TIMEOUT_MS = 20000;

export type ExistingChatState =
  | { status: 'looking' }
  | { status: 'found'; result: ExistingChatResult & { roomId: string } }
  /** No chat exists. `ghost` people cannot be messaged from here without creating one. */
  | { status: 'none'; ghost: boolean }
  | { status: 'error' };

/**
 * The existing private chat with `userId`, looked up when the profile opens.
 * `open()` goes there (loading the chat first when lite mode left it out);
 * `retry()` looks again after a failed check.
 */
export const useExistingChat = (userId: string, displayName?: string) => {
  const mx = useMatrixClient();
  const { navigateRoom } = useRoomNavigate();
  const [state, setState] = useState<ExistingChatState>({ status: 'looking' });
  const [opening, setOpening] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    setState({ status: 'looking' });
    findExistingChat(mx, userId, displayName)
      .then((result) => {
        if (!current) return;
        if (result.roomId) {
          setState({ status: 'found', result: { ...result, roomId: result.roomId } });
        } else setState({ status: 'none', ghost: result.ghost });
      })
      .catch(() => {
        if (current) setState({ status: 'error' });
      });
    return () => {
      current = false;
    };
  }, [mx, userId, displayName, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  /** Resolves true once the chat is being shown. */
  const open = useCallback(async (): Promise<boolean> => {
    if (state.status !== 'found') return false;
    const { roomId, loaded } = state.result;
    try {
      if (!loaded && !mx.getRoom(roomId)) {
        setOpening(true);
        await Promise.race([
          reviveSkippedRoom(mx, roomId),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('timeout')), OPEN_TIMEOUT_MS);
          }),
        ]);
      }
      navigateRoom(roomId);
      return true;
    } catch {
      if (alive.current) setState({ status: 'error' });
      return false;
    } finally {
      if (alive.current) setOpening(false);
    }
  }, [mx, navigateRoom, state]);

  return { state, opening, open, retry };
};
