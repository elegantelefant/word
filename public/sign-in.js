// ABOUTME: Redirects the Office sign-in dialog from the pane's domain to the Elefant callback page.
// ABOUTME: Waits for office.js to keep the dialog host info for the done page; the verifier stays in the pane.

// A block keeps these names out of the page global office.js shares.
{
  // How long to wait for Office before redirecting anyway.
  const REDIRECT_AFTER_MS = 3000;
  const params = new URLSearchParams({
    parent: location.origin,
    challenge: new URLSearchParams(location.search).get("challenge") ?? "",
  });
  let redirected = false;
  const redirect = () => {
    if (redirected) return;
    redirected = true;
    location.replace("https://elefant.legal/integrations/word/callback?" + params.toString());
  };

  if (typeof Office === "undefined") {
    redirect();
  } else {
    setTimeout(redirect, REDIRECT_AFTER_MS);
    Office.onReady(redirect);
  }
}
