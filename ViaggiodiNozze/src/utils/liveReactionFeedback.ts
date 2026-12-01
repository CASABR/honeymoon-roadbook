/** Show the desired reaction immediately, without claiming server confirmation. */
export function reactionFeedback(confirmed: Record<string,string>, pending:Record<string,string>, updateId:string, emoji:string) {
  const waiting = pending[updateId];
  return { selected:(waiting || confirmed[updateId])===emoji, pending: Boolean(waiting), sending:waiting===emoji };
}
export function clearPendingReaction(pending:Record<string,string>, updateId:string) {
  const next={...pending};
  delete next[updateId];
  return next;
}
