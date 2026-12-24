import { AppFailure, type SessionHandle } from '@react-starter/core';
import { Strings } from '../l10n/strings';

/** Auth plugin: prepare verifies the requested identity before private UI appears and registers cleanup.
 * Production implementations must verify the backend session, never trust a chooser label.
 */
export interface AuthPlugin {
  readonly choices: readonly { readonly accountId: string; readonly label: string }[];
  readonly description: string;
  prepare(session: SessionHandle): Promise<void>;
}

export const demoAuth: AuthPlugin = {
  choices: [
    { accountId: 'A', label: Strings.accountA },
    { accountId: 'B', label: Strings.accountB },
  ],
  description: Strings.demo,
  async prepare(session) {
    if (!this.choices.some((choice) => choice.accountId === session.key.identity.accountId)) {
      throw new AppFailure('unauthenticated');
    }
  },
};

/** Authentication disabled: one explicitly local workspace, not a logged-in server identity. */
export const localWorkspaceAuth: AuthPlugin = {
  choices: [{ accountId: 'guest', label: 'Open local workspace' }],
  description: 'Local workspace — no server sign-in.',
  async prepare(session) {
    if (session.key.identity.accountId !== 'guest') throw new AppFailure('unauthenticated');
  },
};
