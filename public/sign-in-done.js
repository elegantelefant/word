// ABOUTME: Completes Office sign-in on the pane's domain using a bound one-use code.
// ABOUTME: Clears the fragment at once, then messages the pane only from inside an Office dialog.

// A block keeps these names out of the page global office.js shares.
{
  const params = new URLSearchParams(location.hash.slice(1));
  // office.js nulls history.replaceState in Office hosts; the prototype's method still works.
  History.prototype.replaceState.call(history, null, "", location.pathname + location.search);

  if (typeof Office !== "undefined") {
    Office.onReady(() => {
      if (!Office.context?.isDialog || !Office.context.ui?.messageParent) return;
      const code = params.get("code");
      const error = params.get("error");
      Office.context.ui.messageParent(JSON.stringify(
        error ? { error } : code ? { code } : { error: "code_unavailable" },
      ));
    });
  }
}
