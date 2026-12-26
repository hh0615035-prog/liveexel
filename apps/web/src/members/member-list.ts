// The members screen's state (Zustand, P39): the workspace's members with their role and status,
// and for admins its open invitations; changing a role, blocking, unblocking, inviting and
// revoking through the API. Every change reloads the lists, so the screen shows what the server
// holds.
import type {
  CreateInvitationRequest,
  IdempotencyKey,
  InvitationId,
  InvitationSummary,
  MemberInfo,
  Role,
  UserId,
} from '@livetables/contracts';
import { createStore } from 'zustand/vanilla';
import type { ApiFailure } from '../api/failure.js';
import type { MembersApi } from '../api/members.js';
import type { ScreenState } from '../ui/states.js';

export interface MemberListState {
  readonly members: ScreenState<readonly MemberInfo[]>;
  /** Open invitations; `hidden` for members and viewers (addresses are for admins only). */
  readonly invitations: ScreenState<readonly InvitationSummary[]> | { readonly status: 'hidden' };
  /** A change on its way: the buttons wait for it. */
  readonly busy: boolean;
  /** Why the last change failed. */
  readonly error: ApiFailure | undefined;
}

export interface MemberListStore {
  readonly getState: () => MemberListState;
  readonly getInitialState: () => MemberListState;
  readonly subscribe: (
    listener: (state: MemberListState, previous: MemberListState) => void,
  ) => () => void;
  /** Loads the members, and the invitations when `admin` (at start, and from "Try again"). */
  readonly refresh: () => Promise<void>;
  /** Gives a member another role. True when the server changed it. */
  readonly changeRole: (userId: UserId, role: Role) => Promise<boolean>;
  /** Blocks or unblocks a member. True when the server changed it. */
  readonly setBlocked: (userId: UserId, blocked: boolean) => Promise<boolean>;
  /** Invites an address. True when the invitation was made. */
  readonly invite: (request: CreateInvitationRequest) => Promise<boolean>;
  /** Revokes an open invitation. True when it was revoked. */
  readonly revoke: (id: InvitationId) => Promise<boolean>;
  readonly dismissError: () => void;
}

export interface MemberListOptions {
  readonly api: MembersApi;
  /** The signed-in member is an admin: the invitations are loaded too. */
  readonly admin: boolean;
  /** A new Idempotency-Key for each invitation. */
  readonly newKey: () => IdempotencyKey;
}

const sameRequest = (a: CreateInvitationRequest, b: CreateInvitationRequest) =>
  a.email === b.email && a.role === b.role && a.locale === b.locale;

export const createMemberListStore = ({
  api,
  admin,
  newKey,
}: MemberListOptions): MemberListStore => {
  const state = createStore<MemberListState>()(() => ({
    members: { status: 'loading' },
    invitations: admin ? { status: 'loading' } : { status: 'hidden' },
    busy: false,
    error: undefined,
  }));
  /**
   * The key of an invitation that got no answer: inviting the same address again reuses it, so
   * the server answers with the invitation the first attempt may have made.
   */
  let unansweredInvite:
    { readonly request: CreateInvitationRequest; readonly key: IdempotencyKey } | undefined;

  const refresh = async () => {
    state.setState({
      members: { status: 'loading' },
      ...(admin ? { invitations: { status: 'loading' } as const } : {}),
    });
    const [members, invitations] = await Promise.all([
      api.list(),
      admin ? api.invitations() : Promise.resolve(undefined),
    ]);
    state.setState({
      members: members.ok
        ? { status: 'ready', data: members.data.members }
        : { status: 'error', error: members.error },
      ...(invitations === undefined
        ? {}
        : {
            invitations: invitations.ok
              ? { status: 'ready', data: invitations.data.invitations }
              : { status: 'error', error: invitations.error },
          }),
    });
  };

  /** Runs one change; on success reloads the lists. */
  const change = async (
    send: () => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: ApiFailure }>,
  ) => {
    if (state.getState().busy) return false;
    state.setState({ busy: true, error: undefined });
    const result = await send();
    if (!result.ok) {
      state.setState({ busy: false, error: result.error });
      return false;
    }
    state.setState({ busy: false });
    await refresh();
    return true;
  };
  const outcome = (
    result: { readonly ok: true } | { readonly ok: false; readonly error: ApiFailure },
  ) => (result.ok ? { ok: true as const } : { ok: false as const, error: result.error });

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    refresh,
    changeRole: (userId, role) => change(async () => outcome(await api.changeRole(userId, role))),
    setBlocked: (userId, blocked) =>
      change(async () => outcome(await api.setBlocked(userId, blocked))),
    invite: (request) =>
      change(async () => {
        const key =
          unansweredInvite !== undefined && sameRequest(unansweredInvite.request, request)
            ? unansweredInvite.key
            : newKey();
        const result = await api.invite(request, key);
        unansweredInvite = !result.ok && result.status === 0 ? { request, key } : undefined;
        return outcome(result);
      }),
    revoke: (id) => change(async () => outcome(await api.revoke(id))),
    dismissError: () => {
      state.setState({ error: undefined });
    },
  };
};
