import { Match } from "aws-cdk-lib/assertions";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildWeb } from "../../scripts/web-build.js";
import { WEB_CACHE_GROUPS } from "../../infra/lib/site-stack.js";
import { siteTemplate } from "./helpers.js";

interface Deployment {
  Include?: string[];
  Prune?: boolean;
  DependsOn?: string[];
  SystemMetadata?: Record<string, string>;
  DistributionId?: unknown;
}

describe.each(["preview", "prod"] as const)("browser cache headers of the web files (%s)", (stage) => {
  const t = siteTemplate(stage);
  const all = Object.entries(t.findResources("Custom::CDKBucketDeployment"));
  const props = all.map(([id, r]) => ({ id, ...(r.Properties as Deployment), DependsOn: r.DependsOn as string[] | undefined }));
  const cc = (p: Deployment) => p.SystemMetadata?.["cache-control"];
  const byGroup = (name: keyof typeof WEB_CACHE_GROUPS) => props.find((p) => JSON.stringify(p.Include) === JSON.stringify(WEB_CACHE_GROUPS[name].include));

  it("serves the pages with Cache-Control: no-cache", () => {
    const pages = byGroup("pages");
    expect(pages, "a deployment for index.html/privacidade.html").toBeDefined();
    expect(pages?.Include).toEqual(expect.arrayContaining(["index.html", "privacidade.html"]));
    expect(cc(pages!)).toBe("no-cache");
  });

  it("serves hashed JS and CSS as immutable for a year", () => {
    const hashed = byGroup("hashed");
    expect(hashed?.Include).toEqual(["app.*.js", "styles.*.css"]);
    expect(cc(hashed!)).toBe("public, max-age=31536000, immutable");
  });

  it("gives the fixed-name icons a moderate lifetime, not immutable", () => {
    expect(cc(byGroup("icons")!)).toBe("public, max-age=86400");
  });

  it("every deployment sets Cache-Control, never prunes, and never touches published data", () => {
    expect(props.length).toBe(3);
    for (const p of props) {
      expect(cc(p), p.id).toBeTruthy();
      expect(p.Prune, p.id).toBe(false);
    }
    t.allResourcesProperties("Custom::CDKBucketDeployment", { Exclude: Match.arrayWith(["editais.json", "meta.json", "inbox/*", "versions/*", "*"]) });
  });

  it("uploads the assets before the pages that reference them, and invalidates after the pages", () => {
    const pages = byGroup("pages")!;
    const hashed = byGroup("hashed")!;
    const icons = byGroup("icons")!;
    expect(pages.DependsOn ?? [], "pages depend on hashed assets").toContain(hashed.id);
    expect(pages.DependsOn ?? [], "pages depend on icons").toContain(icons.id);
    expect(pages.DistributionId, "pages invalidate the distribution").toBeDefined();
    expect(hashed.DistributionId).toBeUndefined();
  });

  it("lets the origin Cache-Control decide at the edge (no minimum TTL that would hold an old page)", () => {
    const policies = Object.values(t.findResources("AWS::CloudFront::CachePolicy")).map((r) => r.Properties.CachePolicyConfig as { MinTTL: number; MaxTTL: number });
    expect(policies.every((p) => p.MinTTL <= 300), JSON.stringify(policies)).toBe(true);
    expect(policies.some((p) => p.MinTTL === 0 && p.MaxTTL >= 31536000), "assets policy honours a one-year max-age").toBe(true);
  });
});

describe("web build output", () => {
  const out = mkdtempSync(join(tmpdir(), "web-build-"));
  const built = buildWeb(out, "abc1234");

  it("names JS and CSS with a content hash and points both pages at files that exist", async () => {
    const { js, css, buildId } = await built;
    expect(js).toMatch(/^app\.[0-9a-f]{10}\.js$/);
    expect(css).toMatch(/^styles\.[0-9a-f]{10}\.css$/);
    const files = readdirSync(out);
    expect(files).toEqual(expect.arrayContaining([js, css]));
    for (const page of ["index.html", "privacidade.html"]) {
      const html = readFileSync(join(out, page), "utf8");
      expect(html, page).toContain(`href="${css}"`);
      expect(html, page).not.toMatch(/href="styles\.css"/);
      if (page === "index.html") {
        expect(html).toContain(`src="${js}"`);
        expect(html).not.toMatch(/src="app\.js"/);
        expect(html).toContain(`<meta name="build" content="${buildId}">`);
      }
    }
    expect(readFileSync(join(out, js), "utf8"), "the bundle carries the build id").toContain("abc1234");
  });

  it("changes the JS name when the code changes and keeps legacy shims that forward to the hashed files", async () => {
    const { js, css } = await built;
    expect(readFileSync(join(out, "app.js"), "utf8")).toBe(`import "./${js}";\n`);
    expect(readFileSync(join(out, "styles.css"), "utf8")).toBe(`@import url("${css}");\n`);
    const other = mkdtempSync(join(tmpdir(), "web-build-"));
    const second = await buildWeb(other, "def5678");
    expect(second.js, "different build id means different bundle bytes, so a different name").not.toBe(js);
    expect(second.css, "same CSS, same name").toBe(css);
  });

  it("every file in dist/web belongs to exactly one cache group (a new file cannot ship without Cache-Control)", async () => {
    await built;
    const globToRe = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    for (const f of readdirSync(out)) {
      const groups = Object.entries(WEB_CACHE_GROUPS).filter(([, g]) => g.include.some((p) => globToRe(p).test(f)));
      expect(groups.map(([n]) => n), f).toHaveLength(1);
    }
  });
});
