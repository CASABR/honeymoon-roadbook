/** New invitations must be bound to an identity that survives a device change. */
export function hasRecoverableCopilotAccount(user?: { uid: string; isAnonymous: boolean } | null): boolean {
  return Boolean(user?.uid && !user.isAnonymous);
}
