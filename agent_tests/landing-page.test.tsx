// ABOUTME: Tests for the browser landing page shown outside Office.
// ABOUTME: Covers the explanatory copy and install links; the mount decision
// ABOUTME: is tested separately in mount-decision.test.ts.

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { LandingPage } from "@/components/LandingPage";

describe("LandingPage", () => {
  it("links the privacy policy and terms with accessible new-tab labels", () => {
    render(<LandingPage />);
    for (const [name, href] of [
      ["Privacy policy", "https://elefant.legal/privacy-policy"],
      ["Terms", "https://elefant.legal/terms-and-condition"],
    ]) {
      const link = screen.getByRole("link", { name: new RegExp(`^${name}`) });
      expect(link).toHaveTextContent(`${name} (opens in a new tab)`);
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("names Word, Outlook and Teams in the README privacy section", async () => {
    const { readFileSync } = await import("node:fs");
    const readme = readFileSync("README.md", "utf8");
    const privacy = readme.slice(readme.indexOf("## Privacy and data handling"));
    expect(privacy).toContain("Elefant's [privacy policy](https://elefant.legal/privacy-policy) and [terms](https://elefant.legal/terms-and-condition) apply to the Word add-in, the Outlook add-in and the Teams tab. Each one links both from Settings, and addin.elefant.legal links them too.");
  });

  it("explains that the add-in runs inside Word", () => {
    render(<LandingPage />);
    expect(screen.getByText(/needs to run inside Word/i)).toBeInTheDocument();
  });

  it("links to the manifest download route, which serves it as an attachment", () => {
    render(<LandingPage />);
    const link = screen.getByText("Download manifest.xml").closest("a");
    expect(link).toHaveAttribute("href", "/manifest-download.xml");
    expect(link).toHaveAttribute("download");
  });

  it("underlines every link at rest, not only on hover (WCAG 1.4.1)", () => {
    render(<LandingPage />);
    for (const link of screen.getAllByRole("link")) expect(link).toHaveClass("underline");
  });

  it("scrolls its own content, since the root clips overflow for the task pane", () => {
    const { container } = render(<LandingPage />);
    expect(container.firstElementChild).toHaveClass("h-full", "overflow-y-auto");
  });

  it("links to Word Online", () => {
    render(<LandingPage />);
    const link = screen.getByText("Word Online").closest("a");
    expect(link).toHaveAttribute("href", "https://word.new");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("gives Word on the web's current path to Upload My Add-in (#116)", () => {
    const { container } = render(<LandingPage />);
    expect(container.textContent).toContain("Home → Add-ins → More Add-ins → My Add-ins → Manage My Add-ins → Upload My Add-in");
  });

  it("sends macOS users to the public integrations guide instead of the private repo", () => {
    render(<LandingPage />);
    const link = screen.getByText("macOS").closest("a");
    expect(link).toHaveAttribute("href", "https://elefant.legal/integrations/word");
    for (const anchor of screen.getAllByRole("link")) {
      expect(anchor.getAttribute("href")).not.toContain("github.com/elegantelefant/word");
    }
  });

  it("reads as one sentence for desktop users, and says the macOS link opens a new tab", () => {
    const { container } = render(<LandingPage />);
    expect(container.textContent).toContain("Follow the steps for macOS (opens in a new tab), or download the installer for Windows.");
    expect(screen.getByText("macOS").closest("a")).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("offers the Windows installer", () => {
    render(<LandingPage />);
    expect(screen.getByText("Windows").closest("a")).toHaveAttribute(
      "href",
      "/install-windows.bat",
    );
  });

  it("offers the Outlook manifest download as an attachment", () => {
    render(<LandingPage />);
    const link = screen.getByText("Download manifest-outlook.xml").closest("a");
    expect(link).toHaveAttribute("href", "/manifest-outlook-download.xml");
    expect(link).toHaveAttribute("download");
  });
});
