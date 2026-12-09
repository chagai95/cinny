// HTTP client for the on-box Connect Bern moderation service ("cbmod").
// Auth = the logged-in Matrix access token; the server lets only his main account in (403 else).

import type { MatrixClient } from 'matrix-js-sdk';
import type { CbGroup, CbMemberInfo, CbRemoveResult } from './cbmodCore';
import {
  CBMOD_DEFAULT_BASE,
  parseAlertRoomId,
  parseGroups,
  parseMember,
  parseRemoveResult,
} from './cbmodCore';

export class CbmodError extends Error {
  status: number;

  body: unknown;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.body = undefined;
  }
}

const envBase = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
  ?.VITE_CBMOD_API_BASE;

export const cbmodBase = (): string => (envBase || CBMOD_DEFAULT_BASE).replace(/\/+$/, '');

const request = async (
  mx: MatrixClient,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<unknown> => {
  const token = mx.getAccessToken();
  if (!token) throw new CbmodError(401, 'not logged in');
  let res: Response;
  try {
    res = await fetch(`${cbmodBase()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
      cache: 'no-store',
    });
  } catch (e) {
    throw new CbmodError(0, e instanceof Error ? e.message : 'network error');
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const d = data as { error?: string; reason?: string } | undefined;
    const err = new CbmodError(res.status, d?.reason ?? d?.error ?? `HTTP ${res.status}`);
    err.body = data;
    throw err;
  }
  return data;
};

export const fetchCbGroups = async (
  mx: MatrixClient,
  signal?: AbortSignal
): Promise<{ groups: CbGroup[]; alertRoomId?: string }> => {
  const data = await request(mx, 'GET', '/groups', undefined, signal);
  return { groups: parseGroups(data), alertRoomId: parseAlertRoomId(data) };
};

export const fetchCbMember = async (
  mx: MatrixClient,
  userId: string,
  roomId?: string,
  signal?: AbortSignal
): Promise<CbMemberInfo> => {
  const qs = `user_id=${encodeURIComponent(userId)}${
    roomId ? `&room_id=${encodeURIComponent(roomId)}` : ''
  }`;
  return parseMember(userId, await request(mx, 'GET', `/member?${qs}`, undefined, signal));
};

export type CbRemoveRequest = {
  userId: string;
  eventId?: string | null;
  roomId?: string | null;
  force?: boolean;
};

export const postCbRemove = async (
  mx: MatrixClient,
  req: CbRemoveRequest
): Promise<CbRemoveResult> => {
  // contract: event_id and room_id go together (both or neither)
  const withMessage = !!req.eventId && !!req.roomId;
  try {
    const data = await request(mx, 'POST', '/remove', {
      user_id: req.userId,
      event_id: withMessage ? req.eventId : null,
      room_id: withMessage ? req.roomId : null,
      reason: 'spam',
      ...(req.force ? { force: true } : {}),
    });
    return parseRemoveResult(data);
  } catch (e) {
    // 409 = protected (his own accounts / bots / admins without force): shown, not an error
    if (e instanceof CbmodError && e.status === 409) {
      const r = parseRemoveResult(e.body);
      return r.refused ? r : { ...r, refused: e.message };
    }
    if (e instanceof CbmodError && e.status === 429) {
      throw new CbmodError(429, 'too many removals — the server allows 20 per hour');
    }
    throw e;
  }
};
