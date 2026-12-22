// ABOUTME: Shown when the app is opened in a browser rather than inside Word.
// ABOUTME: Explains what this is and how to install it, instead of a broken task pane.

import { PolicyLinks } from "./PolicyLinks";

export function LandingPage() {
  // The root clips overflow for the task pane, so this page scrolls itself.
  return (
    <div className="h-full overflow-y-auto">
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <div className="text-center">
        <h1 className="text-xl font-semibold text-foreground">Elefant for Word</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          AI-powered legal document review, inside Microsoft Word.
        </p>
      </div>

      <div className="mt-8 rounded-lg border border-border bg-card p-4">
        <p className="text-sm text-muted-foreground">
          This page is the add-in itself &mdash; it needs to run inside Word to work.
          To install it:
        </p>

        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
          <li>
            <a href="/manifest-download.xml" download className="font-medium text-link underline underline-offset-4 hover:text-link/80">
              Download manifest.xml
            </a>
          </li>
          <li>
            Open a document in{" "}
            <a href="https://word.new" target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
              Word Online
            </a>
          </li>
          <li>
            Go to <strong>Home &rarr; Add-ins &rarr; More Add-ins &rarr; My Add-ins &rarr; Manage My Add-ins &rarr; Upload My Add-in</strong>, and select
            the file you downloaded
          </li>
        </ol>

        <p className="mt-3 text-xs text-muted-foreground">
          The Elefant panel then appears on the right side of your document.
        </p>
      </div>

      <div className="mt-4 text-center text-xs text-muted-foreground">
        Using desktop Word instead? Follow the steps for{" "}
        <a href="https://elefant.legal/integrations/word" target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
          macOS
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        , or download the installer for{" "}
        <a href="/install-windows.bat" download className="text-link underline underline-offset-4 hover:text-link/80">
          Windows
        </a>
        .
      </div>
      <div className="mt-2 text-center text-xs text-muted-foreground">
        Using Outlook?{" "}
        <a href="/manifest-outlook-download.xml" download className="text-link underline underline-offset-4 hover:text-link/80">
          Download manifest-outlook.xml
        </a>
        .
      </div>
      <footer className="mt-4 flex justify-center gap-3 text-xs">
        <PolicyLinks />
      </footer>
    </div>
    </div>
  );
}
