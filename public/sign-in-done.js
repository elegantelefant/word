// ABOUTME: Completes Office sign-in on the pane's domain using a bound one-use code.
// ABOUTME: Clears the fragment before messaging the pane and does nothing outside an Office dialog.

if (typeof Office !== "undefined") {
  Office.onReady(() => {
    if (!Office.context?.isDialog || !Office.context.ui?.messageParent) return;
    const params = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, "", location.pathname + location.search);
    const code = params.get("code");
    const error = params.get("error");
    Office.context.ui.messageParent(JSON.stringify(
      error ? { error } : code ? { code } : { error: "code_unavailable" },
    ));
  });
}
