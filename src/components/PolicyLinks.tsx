// ABOUTME: Elefant policy links shared by Settings and the browser landing page.
// ABOUTME: Announces that each policy opens in a new tab.

const PRIVACY_POLICY_URL = "https://elefant.legal/privacy-policy";
const TERMS_URL = "https://elefant.legal/terms-and-condition";

export function PolicyLinks() {
  return (
    <>
      <PolicyLink href={PRIVACY_POLICY_URL}>Privacy policy</PolicyLink>
      <PolicyLink href={TERMS_URL}>Terms</PolicyLink>
    </>
  );
}

function PolicyLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-muted-foreground underline hover:text-foreground">
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
