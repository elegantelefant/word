// ABOUTME: Redirects the Office sign-in dialog from the pane's domain to the Elefant callback page.
// ABOUTME: Forwards the pane origin and S256 challenge; the verifier stays in the pane's memory.

const params = new URLSearchParams({
  parent: location.origin,
  challenge: new URLSearchParams(location.search).get("challenge") ?? "",
});
location.replace("https://elefant.legal/integrations/word/callback?" + params.toString());
