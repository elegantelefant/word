// ABOUTME: Tests the production Outlook manifest: its own identity, the stable host, and the image that ships it.
// ABOUTME: Mirrors manifest-prod.test.ts for the Word add-in.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(resolve(process.cwd(), name), "utf8");
const outlookProd = read("manifest.outlook.prod.xml");
const id = (manifest: string) => manifest.match(/<Id>([^<]+)<\/Id>/)?.[1];
const elementValue = (name: string, manifest: string) =>
  manifest.match(new RegExp(`<${name}>([^<]+)</${name}>`))?.[1];
const supportUrl = (manifest: string) => manifest.match(/<SupportUrl DefaultValue="([^"]+)"/)?.[1];
const placeholderHashes = [
  "fe56827ae1d834899c974949b278902c38e9d7058f183dad3f4d9d9d6f0129d1",
  "012bd7979338f6fe5591bdaea63b64b8012659188fe9068a84ce552775ec2334",
  "f21fc3f1fae34cf9cf0b7239ba6bcc8c7608dac13aee803659d38f88cbda5167",
  "fab4cd7be3eae090029be7f20d9c85bff84e0fa5af04300aa43200b389fd18f8",
]; // Placeholder icons at 41228f3.

describe("Elefant icon assets", () => {
  it.each([16, 32, 64, 80, 128])("ships a %i px PNG with the placeholder replaced", (size) => {
    const png = readFileSync(resolve(process.cwd(), `public/assets/icon-${size}.png`));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.toString("ascii", 12, 16)).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
    expect(placeholderHashes).not.toContain(createHash("sha256").update(png).digest("hex"));
  });
});

describe("production Outlook manifest", () => {
  describe.each(["manifest.outlook.prod.xml", "manifest.outlook.xml"])("%s OAuth, pinning and shared folders", (name) => {
    const document = new DOMParser().parseFromString(read(name), "application/xml");
    const xsi = "http://www.w3.org/2001/XMLSchema-instance";
    const overrides = Array.from(document.getElementsByTagName("VersionOverrides"));

    it("allows only the application and OAuth identity provider domains", () => {
      expect(Array.from(document.querySelectorAll("AppDomains > AppDomain"), (domain) => domain.textContent)).toEqual([
        "https://elefant.legal",
        "https://accounts.google.com",
        "https://login.microsoftonline.com",
      ]);
    });

    it("enables shared folders only in VersionOverridesV1_1", () => {
      const legacy = overrides.find((override) => override.getAttributeNS(xsi, "type") === "VersionOverridesV1_0")!;
      const shared = overrides.find((override) => override.getAttributeNS(xsi, "type") === "VersionOverridesV1_1")!;
      expect(legacy.querySelector("Hosts")!.querySelector("SupportsSharedFolders")).toBeNull();
      const desktop = shared.querySelector("Hosts > Host > DesktopFormFactor")!;
      expect(desktop.firstElementChild!.localName).toBe("SupportsSharedFolders");
      expect(desktop.querySelector("SupportsSharedFolders")!.textContent).toBe("true");
      expect(document.querySelectorAll("SupportsSharedFolders")).toHaveLength(1);
    });

    it("preserves ReadWriteItem permissions and the base Mailbox 1.4 requirement", () => {
      const permissions = document.querySelectorAll("Permissions");
      expect(Array.from(permissions, (permission) => permission.textContent)).toEqual(["ReadWriteItem"]);
      expect(read(name)).not.toContain("ReadWriteMailbox");
      const mailbox = document.documentElement.querySelector(":scope > Requirements > Sets > Set")!;
      expect(mailbox.getAttribute("Name")).toBe("Mailbox");
      expect(mailbox.getAttribute("MinVersion")).toBe("1.4");
    });

    it("nests self-contained pinnable read and compose commands inside the legacy overrides", () => {
      expect(document.querySelector("parsererror")).toBeNull();
      expect(overrides).toHaveLength(2);
      const [legacy, pinnable] = overrides;
      expect(legacy!.getAttributeNS(xsi, "type")).toBe("VersionOverridesV1_0");
      expect(pinnable!.getAttributeNS(xsi, "type")).toBe("VersionOverridesV1_1");
      expect(pinnable!.namespaceURI).toBe("http://schemas.microsoft.com/office/mailappversionoverrides/1.1");
      expect(legacy!.lastElementChild).toBe(pinnable);
      expect(legacy!.querySelector("Requirements > Sets")!.getAttribute("DefaultMinVersion")).toBe("1.4");
      expect(legacy!.querySelector("Hosts")!.querySelector("SupportsPinning")).toBeNull();
      expect(Array.from(pinnable!.children, (child) => child.localName)).toEqual(["Requirements", "Hosts", "Resources"]);
      expect(pinnable!.querySelector("Requirements > Sets")!.getAttribute("DefaultMinVersion")).toBe("1.5");
      expect(pinnable!.querySelector("Requirements > Sets > Set")!.getAttribute("Name")).toBe("Mailbox");

      const surfaces = Array.from(pinnable!.querySelectorAll("ExtensionPoint"));
      expect(surfaces.map((surface) => surface.getAttributeNS(xsi, "type"))).toEqual([
        "MessageReadCommandSurface",
        "MessageComposeCommandSurface",
      ]);
      for (const surface of surfaces) {
        const action = surface.querySelector("Action")!;
        expect(action.getAttributeNS(xsi, "type")).toBe("ShowTaskpane");
        expect(Array.from(action.children, (child) => child.localName)).toEqual(["SourceLocation", "SupportsPinning"]);
        expect(action.querySelector("SupportsPinning")!.textContent).toBe("true");
      }

      const resources = Array.from(pinnable!.querySelectorAll("Resources [id]"));
      const resourceIds = resources.map((resource) => resource.getAttribute("id"));
      for (const reference of pinnable!.querySelectorAll("[resid]")) {
        expect(resourceIds).toContain(reference.getAttribute("resid"));
      }
      const taskpane = resources.find((resource) => resource.getAttribute("id") === "Taskpane.Url");
      expect(taskpane!.getAttribute("DefaultValue")).toBe(
        name === "manifest.outlook.prod.xml" ? "https://addin.elefant.legal/" : "https://localhost:3000/",
      );
    });
  });

  it("has a GUID id distinct from the dev Outlook and both Word manifests", () => {
    const others = ["manifest.outlook.xml", "manifest.xml", "manifest.prod.xml"].map((name) => id(read(name)));
    expect(id(outlookProd)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(others).not.toContain(id(outlookProd));
  });

  it("ships version 1.0.2.0 in dev and production", () => {
    expect(elementValue("Version", outlookProd)).toBe("1.0.2.0");
    expect(elementValue("Version", read("manifest.outlook.xml"))).toBe("1.0.2.0");
  });

  it.each(["manifest.outlook.prod.xml", "manifest.outlook.xml"])(
    "%s uses the 128 px high-resolution icon and keeps the 64 px standard icon",
    (name) => {
      const manifest = read(name);
      expect(manifest.match(/<HighResolutionIconUrl DefaultValue="([^"]+)"/)?.[1]).toMatch(
        /\/assets\/icon-128\.png$/,
      );
      expect(manifest.match(/<IconUrl DefaultValue="([^"]+)"/)?.[1]).toMatch(/\/assets\/icon-64\.png$/);
    },
  );

  it("names the same provider and support URL as the Word production manifest", () => {
    const wordProd = read("manifest.prod.xml");
    expect(elementValue("ProviderName", outlookProd)).toBe(elementValue("ProviderName", wordProd));
    expect(supportUrl(outlookProd)).toBe(supportUrl(wordProd));
  });

  it("never points at localhost", () => {
    expect(outlookProd).not.toMatch(/localhost/);
  });

  it("serves the pane, icons and forms from the stable host", () => {
    const urls = [...outlookProd.matchAll(/DefaultValue="(https:\/\/[^"]+)"/g)].map((m) => m[1]!);
    const hosted = urls.filter((url) => !url.startsWith("https://elefant.legal/"));
    expect(hosted.length).toBeGreaterThan(0);
    expect(hosted.filter((url) => !url.startsWith("https://addin.elefant.legal/"))).toEqual([]);
  });

  it("keeps the dev manifest's mail surfaces and permissions", () => {
    const strip = (manifest: string) =>
      manifest
        .replace(/^<!-- ABOUTME:.*$/gm, "")
        .replace(/<Id>[^<]+<\/Id>/, "")
        .replace(/<ProviderName>[^<]+<\/ProviderName>/, "")
        .replace(/https:\/\/(localhost:3000|addin\.elefant\.legal)/g, "ORIGIN");
    expect(strip(outlookProd)).toBe(strip(read("manifest.outlook.xml")));
  });

  it("is copied into the production image at /manifest-outlook.xml", () => {
    expect(read("Dockerfile")).toMatch(
      /^COPY manifest\.outlook\.prod\.xml \/usr\/share\/nginx\/html\/manifest-outlook\.xml$/m,
    );
  });
});
