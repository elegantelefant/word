// ABOUTME: Completes Office sign-in on the pane's domain using a bound one-use code.
// ABOUTME: Clears the fragment at once, messages the pane when Office offers messageParent, else says so.

// A block keeps these names out of the page global office.js shares.
{
  // How long the page waits for Office before telling the user sign-in cannot finish here.
  const STUCK_AFTER_MS = 5000;
  const params = new URLSearchParams(location.hash.slice(1));
  // office.js nulls history.replaceState in Office hosts; the prototype's method still works.
  History.prototype.replaceState.call(history, null, "", location.pathname + location.search);

  // Verbatim from the pane's approved sign-in failure alert in src/components/SettingsPanel.tsx.
  const STUCK_TEXT = "Sign-in didn't finish. Try again.";
  const stuck = setTimeout(() => {
    document.querySelector("p").textContent = STUCK_TEXT;
  }, STUCK_AFTER_MS);

  if (typeof Office !== "undefined") {
    Office.onReady(() => {
      // office.js gives messageParent only to a dialog (ChildUI); a pane's ParentUI has none.
      if (!Office.context?.ui?.messageParent) return;
      clearTimeout(stuck);
      const code = params.get("code");
      const error = params.get("error");
      const payload = JSON.stringify(
        error ? { error } : code ? { code } : { error: "code_unavailable" },
      );
      const isSetSupported = Office.context?.requirements?.isSetSupported;
      const supportsTargetOrigin = typeof isSetSupported === "function"
        ? isSetSupported.call(Office.context.requirements, "DialogOrigin", "1.1")
        : true;
      if (supportsTargetOrigin) {
        try {
          Office.context.ui.messageParent(payload, { targetOrigin: location.origin });
          return;
        } catch {
          // Older Office hosts without DialogOrigin 1.1 may reject the options argument.
        }
      }
      Office.context.ui.messageParent(payload);
    });
  }
}
