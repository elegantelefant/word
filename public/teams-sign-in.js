// ABOUTME: Redirects the Teams sign-in popup from the tab's domain to the Elefant Teams callback page.
// ABOUTME: Forwards the S256 PKCE challenge; the verifier stays in the Teams tab's memory.

{
  const challenge = new URLSearchParams(location.search).get("challenge");
  const target = challenge
    ? `https://elefant.legal/integrations/teams/callback?${new URLSearchParams({ challenge }).toString()}`
    : "https://elefant.legal/integrations/teams/callback";
  location.replace(target);
}
