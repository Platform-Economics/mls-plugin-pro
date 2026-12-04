type EventSource = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

export interface WorkspaceResumeOptions {
  windowTarget: EventSource;
  documentTarget: EventSource & { readonly visibilityState: string };
  onRefresh: () => void | Promise<unknown>;
  canRefresh: () => boolean;
}

/** Refresh an idle workspace after returning, without interrupting an editor. */
export function subscribeWorkspaceResume({
  windowTarget, documentTarget, onRefresh, canRefresh,
}: WorkspaceResumeOptions): () => void {
  let active = true;
  let pending = false;
  const eligible = () => active && documentTarget.visibilityState === 'visible' && canRefresh();
  const resume = () => {
    if (pending || !eligible()) return;
    pending = true;
    // A mobile foreground transition can emit focus and visibilitychange together.
    // Recheck before starting so an editor opened during that transition wins.
    void Promise.resolve()
      .then(() => { if (eligible()) return onRefresh(); })
      // The refresh callback owns error reporting; background events must not
      // create unhandled rejections or disable the next legitimate refresh.
      .catch(() => undefined)
      .finally(() => { pending = false; });
  };
  windowTarget.addEventListener('focus', resume);
  documentTarget.addEventListener('visibilitychange', resume);
  return () => {
    active = false;
    windowTarget.removeEventListener('focus', resume);
    documentTarget.removeEventListener('visibilitychange', resume);
  };
}
