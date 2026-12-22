// ABOUTME: Tests security headers in the production nginx configuration.
// ABOUTME: Verifies the CSP (including which hosts may frame the pages, #85), the Word and Outlook manifest downloads (#86) and the security headers on every location (#156).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Hosts allowed to embed the task pane and the Teams tab (#85). Commercial cloud only; sources in nginx.conf.
const FRAME_ANCESTORS = [
  "'self'",
  "https://*.officeapps.live.com",
  "https://*.office.guest.usercontent.microsoft",
  "https://*.sharepoint.com",
  "https://onedrive.live.com",
  "https://*.cloud.microsoft",
  "https://teams.microsoft.com",
  "https://*.teams.microsoft.com",
  "https://*.microsoft365.com",
  "https://*.office.com",
  "https://outlook.office.com",
  "https://outlook.office365.com",
  "https://outlook-sdf.office.com",
  "https://outlook-sdf.office365.com",
  "https://outlook.live.com",
];

// Commercial entries of OfficeOnlineDomainList in the CDN office.js that index.html loads
// (appsforoffice.microsoft.com/lib/1/hosted/word-web-16.00.js, fetched 2026-11-17).
const OFFICE_WEB_DOMAINS = [
  "*.officeapps.live.com",
  "*.office.svc.cloud.microsoft",
  "*.office.guest.usercontent.microsoft",
  "*.excel.cloud.microsoft",
  "*.word.cloud.microsoft",
  "*.powerpoint.cloud.microsoft",
];

const nginxConfigPath = resolve(process.cwd(), "nginx.conf");

const activeConfig = readFileSync(nginxConfigPath, "utf8").replace(
  /^\s*#.*$/gm,
  "",
);

describe("production nginx configuration", () => {
  it("sends one Cache-Control header for assets with a one-year immutable cache", () => {
    const assetsLocation = activeConfig.match(
      /^ {4}location \/assets\/ \{\r?\n([\s\S]*?)^ {4}\}/m,
    );

    expect(assetsLocation).not.toBeNull();
    const block = assetsLocation![1]!;
    expect(block).not.toMatch(/\bexpires\s/);
    const cacheControl = [...block.matchAll(/\badd_header\s+Cache-Control\s+([^;]+);/gi)]
      .map((match) => match[1]!.trim());
    expect(cacheControl).toEqual(['"max-age=31536000, public, immutable"']);
  });

  it("sets the exact CSP at server level", () => {
    const matches = [
      ...activeConfig.matchAll(
        /^ {4}add_header Content-Security-Policy "([^"]+)" always;$/gm,
      ),
    ];

    expect(matches).toHaveLength(1);

    const directives = Object.fromEntries(
      matches[0]![1]!
        .split(";")
        .map((directive) => directive.trim())
        .filter(Boolean)
        .map((directive) => {
          const [name, ...values] = directive.split(/\s+/);
          return [name, values];
        }),
    );

    expect(directives).toEqual({
      "default-src": ["'self'"],
      "script-src": [
        "'self'",
        "https://appsforoffice.microsoft.com",
      ],
      "style-src": ["'self'"],
      "img-src": ["'self'", "data:"],
      "connect-src": [
        "'self'",
        "https://elefant.legal",
        "https://generativelanguage.googleapis.com",
        "https://res.cdn.office.net",
        "https://storage.googleapis.com",
      ],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
      "frame-ancestors": FRAME_ANCESTORS,
    });
  });

  it("lets TeamsJS fetch its valid-domains list from the Office CDN on every Teams load", () => {
    const connectSrc = activeConfig.match(/connect-src ([^;]+);/)![1]!.split(/\s+/);
    expect(connectSrc).toContain("https://res.cdn.office.net");
  });

  it("lets the SPA location inherit the server-level CSP", () => {
    const rootLocation = activeConfig.match(
      /^ {4}location \/ \{\r?\n([\s\S]*?)^ {4}\}/m,
    );

    expect(rootLocation).not.toBeNull();
    expect(rootLocation![1]).not.toMatch(/^\s+add_header\b/m);
  });
});

describe("manifest download (#86)", () => {
  const locationBlock = (path: string) => {
    const block = activeConfig.match(new RegExp(`^ {4}location = ${path.replace(/\./g, "\\.")} \\{\\r?\\n([\\s\\S]*?)^ {4}\\}`, "m"))?.[1];
    if (block === undefined) throw new Error(`nginx.conf has no "location = ${path}" block`);
    return block;
  };

  it("serves the manifest from a download path as an attachment named manifest.xml", () => {
    const block = locationBlock("/manifest-download.xml");
    expect(block).toContain("alias /usr/share/nginx/html/manifest.xml;");
    expect(block).toMatch(/add_header Content-Disposition 'attachment; filename="manifest\.xml"' always;/);
    // CORS comes from the server level through add_header_inherit merge (#156); a second copy breaks it.
    expect(block).not.toContain("Access-Control-Allow-Origin");
    // The type comes from the server-level types block; a second add_header doubles it (#86).
    expect(block).not.toMatch(/add_header Content-Type/);
  });

  it.each(["README.md", "agent_docs/2026-03-05-user-install-guide.md"])("points %s's user download links at the download path", (path) => {
    const doc = readFileSync(resolve(process.cwd(), path), "utf8");
    const install = path === "README.md" ? doc.slice(doc.indexOf("## User installation"), doc.indexOf("## Privacy")) : doc;
    expect(install).toContain("https://addin.elefant.legal/manifest-download.xml");
    expect(install).not.toMatch(/https:\/\/[^)\s]+\/manifest\.xml/);
  });

  it("sends /manifest.xml's type once, from the server-level types block (#93)", () => {
    expect(locationBlock("/manifest.xml")).not.toMatch(/add_header Content-Type/);
  });

  it("types .xml as application/xml, so the production manifest is still served as XML (#93)", () => {
    expect(activeConfig).toMatch(/types \{[^}]*application\/xml xml;[^}]*\}/);
  });

  it("serves the Outlook manifest from a download path as an attachment named manifest-outlook.xml", () => {
    const block = locationBlock("/manifest-outlook-download.xml");
    expect(block).toContain("alias /usr/share/nginx/html/manifest-outlook.xml;");
    expect(block).toMatch(/add_header Content-Disposition 'attachment; filename="manifest-outlook\.xml"' always;/);
    // CORS comes from the server level through add_header_inherit merge (#156); a second copy breaks it.
    expect(block).not.toContain("Access-Control-Allow-Origin");
    expect(block).not.toMatch(/add_header Content-Type/);
  });

  it("serves the Outlook manifest inline at /manifest-outlook.xml for the admin centre's manifest URL", () => {
    const block = locationBlock("/manifest-outlook.xml");
    expect(block).toContain("alias /usr/share/nginx/html/manifest-outlook.xml;");
    expect(block).not.toContain("Content-Disposition");
    expect(block).not.toMatch(/add_header Content-Type/);
  });

  it("leaves /manifest.xml without Content-Disposition for the admin centre's manifest URL", () => {
    const block = locationBlock("/manifest.xml");
    expect(block).toContain("alias /usr/share/nginx/html/manifest.xml;");
    expect(block).not.toContain("Content-Disposition");
  });
});

describe("frame-ancestors (#85)", () => {
  const csp = activeConfig.match(/add_header Content-Security-Policy "([^"]+)"/)![1]!;
  const directiveNames = csp.split(";").map((d) => d.trim().split(/\s+/)[0]).filter(Boolean);
  const served = csp.match(/frame-ancestors ([^;]+)/)![1]!.trim().split(/\s+/);
  const matchesSource = (domain: string) => served.some((source) => {
    const host = source.replace("https://", "");
    return host === domain || (host.startsWith("*.") && domain.endsWith(host.slice(1)));
  });

  it("lets Outlook on the web for personal accounts frame the pane in every frame-ancestors (#141)", () => {
    const everyFrameAncestors = [...activeConfig.matchAll(/frame-ancestors ([^;"]+)/g)].map((m) => m[1]!.trim().split(/\s+/));
    expect(everyFrameAncestors.length).toBeGreaterThan(0);
    expect(everyFrameAncestors.filter((sources) => !sources.includes("https://outlook.live.com"))).toEqual([]);
  });

  it("covers every commercial Word for the web domain in the CDN office.js", () => {
    expect(OFFICE_WEB_DOMAINS.filter((domain) => !matchesSource(domain))).toEqual([]);
  });

  it("names each CSP directive once, since browsers obey only the first copy", () => {
    expect(new Set(directiveNames).size).toBe(directiveNames.length);
  });

  it("sends no X-Frame-Options, which would override frame-ancestors for older hosts", () => {
    expect(activeConfig).not.toMatch(/X-Frame-Options/i);
  });

  it("keeps add_header out of every location except the non-HTML ones, so pages keep the CSP", () => {
    const locationsWithHeaders = [...activeConfig.matchAll(/^ {4}location ([^{]+)\{\r?\n([\s\S]*?)^ {4}\}/gm)]
      .filter((m) => /^\s+add_header\b/m.test(m[2]!))
      .map((m) => m[1]!.trim());
    const nonHtml = ["= /manifest.xml", "= /manifest-download.xml", "= /manifest-outlook.xml", "= /manifest-outlook-download.xml", "~ \\.(command|bat)$", "/assets/"];
    expect(locationsWithHeaders.filter((location) => !nonHtml.includes(location))).toEqual([]);
  });
});

describe("supported clouds (#85, owner 17 Nov)", () => {
  it("says in the README that sovereign clouds are not supported at launch", () => {
    const readme = readFileSync(resolve(process.cwd(), "README.md"), "utf8");
    expect(readme).toContain("Elefant works in the Microsoft 365 commercial cloud. Government clouds (GCC High, DoD) and Microsoft 365 operated by 21Vianet in China are not supported.");
  });
});

describe("security headers on every response (#156)", () => {
  const SECURITY_HEADERS = [
    ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
  ] as const;
  const serverLevel = [...activeConfig.matchAll(/^ {4}add_header (\S+) "([^"]+)" always;$/gm)].map((m) => [m[1]!, m[2]!]);
  const locations = [...activeConfig.matchAll(/^ {4}location ([^{]+)\{\r?\n([\s\S]*?)^ {4}\}/gm)].map((m) => ({ name: m[1]!.trim(), body: m[2]! }));

  it.each(SECURITY_HEADERS)("sends %s: %s once, at server level", (name, value) => {
    expect(serverLevel.filter(([n]) => n === name)).toEqual([[name, value]]);
  });

  it("merges the server-level headers, CSP included, into every location that sets its own add_header", () => {
    expect(activeConfig).toMatch(/^ {4}add_header_inherit merge;$/m);
    expect(locations.filter((l) => /add_header_inherit/.test(l.body)).map((l) => l.name)).toEqual([]);
  });

  it("repeats no server-level header in a location, since merge would send it twice", () => {
    const serverNames = new Set(serverLevel.map(([n]) => n.toLowerCase()));
    const repeated = locations.flatMap((l) => [...l.body.matchAll(/^\s+add_header (\S+)/gm)].map((m) => m[1]!).filter((n) => serverNames.has(n.toLowerCase())).map((n) => `${l.name}: ${n}`));
    expect(repeated).toEqual([]);
  });
});

describe("tightened CORS scoping (#195)", () => {
  const serverLevel = [...activeConfig.matchAll(/^ {4}add_header (\S+) "([^"]+)" always;$/gm)].map((m) => [m[1]!, m[2]!]);
  const locations = [...activeConfig.matchAll(/^ {4}location ([^{]+)\{\r?\n([\s\S]*?)^ {4}\}/gm)].map((m) => ({ name: m[1]!.trim(), body: m[2]! }));

  it("does not set blanket server-level Access-Control-Allow-Origin headers", () => {
    expect(serverLevel.filter(([name]) => name.toLowerCase().startsWith("access-control-"))).toEqual([]);
  });

  it("keeps CORS headers off the SPA/HTML root location", () => {
    const root = locations.find((l) => l.name === "/");
    expect(root).toBeDefined();
    expect(root!.body).not.toContain("Access-Control-Allow-Origin");
  });

  it("scopes Access-Control-Allow-Origin only to public manifests and static assets", () => {
    const corsLocations = locations
      .filter((l) => l.body.includes("Access-Control-Allow-Origin"))
      .map((l) => l.name)
      .sort();
    expect(corsLocations).toEqual(["/assets/", "= /manifest-outlook.xml", "= /manifest.xml"]);
  });
});

describe("pinned nginx image (#156)", () => {
  const dockerfile = readFileSync(resolve(process.cwd(), "Dockerfile"), "utf8");
  const pinned = dockerfile.match(/^FROM nginx:(\d+)\.(\d+)\.(\d+)-alpine@sha256:[0-9a-f]{64}$/m);

  it("pins the base image by version and digest", () => {
    expect(pinned).not.toBeNull();
  });

  it("pins nginx 1.29.3 or later, the first with add_header_inherit", () => {
    const [major, minor, patch] = pinned!.slice(1).map(Number);
    expect(major! * 1_000_000 + minor! * 1_000 + patch!).toBeGreaterThanOrEqual(1_029_003);
  });

  it("fails the build with nginx -t after the config is copied, so an nginx without add_header_inherit never ships", () => {
    expect(dockerfile).toMatch(/^COPY nginx\.conf \/etc\/nginx\/conf\.d\/default\.conf\n(?:[\s\S]*\n)?RUN nginx -t$/m);
  });
});
