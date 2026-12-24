// One outgoing call on a chat's call link (the caller's side of `OutgoingLinkCall.kt`).
// No React and no SDK here: the server, the clock and the tab opener are handed in (tests).
//
//   start -> m.call.invite -> ringing -> answered : open the link + m.call.select_answer
//                                     -> declined / hung up / no answer in 60 s (+ m.call.hangup)
//                                     -> cancel, or this tab closes: m.call.hangup

import {
  CALL_HANGUP,
  CALL_INVITE,
  CALL_SELECT_ANSWER,
  LIFETIME_MS,
  POLL_MS,
  hangupContent,
  inviteContent,
  newCallId,
  normalizeCallLink,
  randomToken,
  replyToCall,
  selectAnswerContent,
} from './callLink';
import type { CallEvent, HangupReason } from './callLink';

export type LinkCallTarget = { roomId: string; name: string; link: string };

export type LinkCallState =
  | { phase: 'idle' }
  | ({ phase: 'starting' | 'ringing' } & LinkCallTarget)
  /** `opened` = the browser let the new tab open; else he has to click "Join call". */
  | ({ phase: 'answered'; opened: boolean } & LinkCallTarget)
  | ({ phase: 'declined' | 'no-answer' | 'ended' | 'failed' } & LinkCallTarget);

export type LinkCallDeps = {
  me: string;
  /** Send one call event, unencrypted (see callLink.ts). Rejects when the server did not take it. */
  send: (roomId: string, type: string, content: object, txnId: string) => Promise<unknown>;
  /** The newest call replies in the chat. */
  fetchReplies: (roomId: string) => Promise<CallEvent[]>;
  /** Open the link in a new tab; false = blocked. */
  openTab: (url: string) => boolean;
  now?: () => number;
};

type ActiveCall = {
  callId: string;
  partyId: string;
  target: LinkCallTarget;
  invite: Promise<boolean>;
  startedAt: number;
  timer?: ReturnType<typeof setTimeout>;
};

/** Later than this after the ringing ended (the computer slept): never open a tab by itself. */
const LATE_MS = 10_000;
const HANGUP_ATTEMPTS = 4;

export class LinkCallController {
  private state: LinkCallState = { phase: 'idle' };

  private active?: ActiveCall;

  private readonly listeners = new Set<() => void>();

  private readonly deps: LinkCallDeps;

  private readonly now: () => number;

  constructor(deps: LinkCallDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  getState = (): LinkCallState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(state: LinkCallState) {
    this.state = state;
    this.listeners.forEach((l) => l());
  }

  /** Rings the other side. Ignored while a call is already going out. */
  async start(target: LinkCallTarget): Promise<void> {
    const link = normalizeCallLink(target.link);
    if (this.active || !link) return;
    const callId = newCallId(this.now());
    const partyId = randomToken(10);
    const call: ActiveCall = {
      callId,
      partyId,
      target: { ...target, link },
      startedAt: this.now(),
      invite: this.sendOnce(target.roomId, CALL_INVITE, inviteContent(callId, partyId, link)),
    };
    this.active = call;
    this.set({ phase: 'starting', ...call.target });

    const sent = await call.invite;
    if (this.active !== call) return;
    if (!sent) {
      this.finish(call, { phase: 'failed', ...call.target });
      // The request may have reached the server although its answer did not reach us.
      this.hangup(call, 'user_hangup');
      return;
    }
    call.startedAt = this.now();
    this.set({ phase: 'ringing', ...call.target });
    this.schedulePoll(call);
  }

  /** He pressed Cancel, or (`closing`) this tab goes away and there is no later. */
  async cancel(closing = false): Promise<void> {
    const call = this.active;
    if (!call) return;
    const starting = this.state.phase === 'starting';
    this.finish(call, { phase: 'idle' });
    // Keep the order invite -> hangup when the invite is still on its way.
    if (starting && !closing) await call.invite;
    this.hangup(call, 'user_hangup');
  }

  /** Call events seen by the live sync (also ones decrypted late): faster than the next poll. */
  onEvents(roomId: string, events: CallEvent[]): void {
    const call = this.active;
    if (!call || call.target.roomId !== roomId) return;
    const reply = replyToCall(events, call.callId, this.deps.me);
    if (!reply) return;
    if (reply.kind !== 'answered') {
      this.finish(call, {
        phase: reply.kind === 'declined' ? 'declined' : 'ended',
        ...call.target,
      });
      return;
    }
    const late = this.now() - call.startedAt > LIFETIME_MS + LATE_MS;
    // `active` is cleared before the tab opens, so one call can never open two.
    this.active = undefined;
    clearTimeout(call.timer);
    const opened = !late && this.deps.openTab(call.target.link);
    this.set({ phase: 'answered', opened, ...call.target });
    if (reply.partyId) {
      this.sendOnce(
        roomId,
        CALL_SELECT_ANSWER,
        selectAnswerContent(call.callId, call.partyId, reply.partyId)
      );
    }
  }

  /** Close the message about a finished call. */
  dismiss(): void {
    if (!this.active) this.set({ phase: 'idle' });
  }

  private schedulePoll(call: ActiveCall) {
    const left = call.startedAt + LIFETIME_MS - this.now();
    // eslint-disable-next-line no-param-reassign
    call.timer = setTimeout(() => this.poll(call), Math.max(0, Math.min(POLL_MS, left)));
  }

  private async poll(call: ActiveCall) {
    const lastLook = this.now() - call.startedAt >= LIFETIME_MS;
    try {
      const events = await this.deps.fetchReplies(call.target.roomId);
      if (this.active === call) this.onEvents(call.target.roomId, events);
    } catch {
      // not reachable right now: ask again
    }
    if (this.active !== call) return;
    if (lastLook) {
      this.finish(call, { phase: 'no-answer', ...call.target });
      this.hangup(call, 'invite_timeout');
      return;
    }
    this.schedulePoll(call);
  }

  private finish(call: ActiveCall, state: LinkCallState) {
    clearTimeout(call.timer);
    this.active = undefined;
    this.set(state);
  }

  private sendOnce(
    roomId: string,
    type: string,
    content: object,
    txnId = `mclc${this.now()}${randomToken(6)}`
  ): Promise<boolean> {
    return this.deps.send(roomId, type, content, txnId).then(
      () => true,
      () => false
    );
  }

  /** Stops the other phone. Sent at once (the tab may be closing), then retried with the same id. */
  private async hangup(call: ActiveCall, reason: HangupReason) {
    const { roomId } = call.target;
    const content = hangupContent(call.callId, call.partyId, reason);
    const txnId = `mclc${this.now()}${randomToken(6)}`;
    for (let attempt = 0; attempt < HANGUP_ATTEMPTS; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      if (await this.sendOnce(roomId, CALL_HANGUP, content, txnId)) return;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        setTimeout(resolve, 1000 * 2 ** attempt);
      });
    }
  }
}
