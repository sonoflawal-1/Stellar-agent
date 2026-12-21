import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");

const NAMESPACE = "http://www.sitemaps.org/schemas/sitemap/0.9";
const CHANGEFREQ = ["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"];
const FIELDS = ["loc", "lastmod", "changefreq", "priority"];

/**
 * Strictly parses the flat sitemaps.org <urlset> format, throwing on anything
 * malformed or outside the protocol. Returns one object per <url>.
 */
function parseSitemap(xml) {
  const doc = xml.match(
    /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<urlset xmlns="([^"]*)">([\s\S]*)<\/urlset>\s*$/,
  );
  assert.ok(doc, "expected an XML declaration followed by a single <urlset>");
  assert.equal(doc[1], NAMESPACE, "wrong sitemap namespace");

  const urls = [];
  const body = doc[2].replace(/<!--[\s\S]*?-->/g, "");
  const outside = body.replace(/<url>([\s\S]*?)<\/url>/g, (_, inner) => {
    const entry = {};
    const rest = inner.replace(/<(\w+)>([^<>]*)<\/\1>/g, (__, name, value) => {
      assert.ok(FIELDS.includes(name), `unknown element <${name}>`);
      assert.ok(!(name in entry), `duplicate <${name}> in one <url>`);
      assert.doesNotMatch(value, /&(?!(amp|lt|gt|quot|apos);)/, `unescaped "&" in <${name}>`);
      entry[name] = value.trim().replaceAll("&amp;", "&");
      return "";
    });
    assert.equal(rest.trim(), "", "malformed content inside <url>");
    urls.push(entry);
    return "";
  });
  assert.equal(outside.trim(), "", "malformed content inside <urlset>");
  return urls;
}

function validateSitemap(xml, origin) {
  const urls = parseSitemap(xml);
  assert.ok(urls.length > 0, "sitemap has no URLs");
  const seen = new Set();
  for (const { loc, lastmod, changefreq, priority } of urls) {
    assert.ok(loc, "<url> is missing <loc>");
    const url = new URL(loc);
    assert.equal(url.origin, origin, `${loc} is not on ${origin}`);
    // Crawlers drop fragments, so "/#a" and "/#b" are just duplicates of "/".
    assert.equal(url.hash, "", `${loc} must not contain a fragment`);
    assert.ok(!seen.has(url.href), `duplicate URL ${loc}`);
    seen.add(url.href);
    if (lastmod !== undefined) {
      assert.match(lastmod, /^\d{4}-\d{2}-\d{2}(T.+)?$/, `bad <lastmod> for ${loc}`);
      assert.ok(!Number.isNaN(Date.parse(lastmod)), `bad <lastmod> for ${loc}`);
    }
    if (changefreq !== undefined) {
      assert.ok(CHANGEFREQ.includes(changefreq), `bad <changefreq> for ${loc}`);
    }
    if (priority !== undefined) {
      assert.match(priority, /^(0(\.\d+)?|1(\.0+)?)$/, `bad <priority> for ${loc}`);
    }
  }
  return [...seen];
}

const sitemapUrl = new URL(read("robots.txt").match(/^Sitemap:\s*(\S+)\s*$/m)?.[1]);

test("robots.txt points at sitemap.xml", () => {
  assert.equal(sitemapUrl.pathname, "/sitemap.xml");
});

test("sitemap.xml is valid and every page exists", () => {
  for (const href of validateSitemap(read("sitemap.xml"), sitemapUrl.origin)) {
    const { pathname } = new URL(href);
    const file = pathname === "/" ? "index.html" : pathname.slice(1);
    assert.ok(fs.existsSync(path.join(dir, file)), `${href} has no matching file in landing/`);
  }
});

test("sitemap.xml lists exactly the hreflang alternates in index.html", () => {
  const alternates = [
    ...read("index.html").matchAll(/<link\s+rel="alternate"\s+hreflang="[^"]+"\s+href="([^"]+)"/g),
  ].map((match) => new URL(match[1]).href);
  assert.ok(alternates.length > 0, "no hreflang links found in index.html");
  assert.deepEqual(
    validateSitemap(read("sitemap.xml"), sitemapUrl.origin).sort(),
    [...new Set(alternates)].sort(),
  );
});

test("validator rejects invalid sitemaps", () => {
  const origin = "https://example.com";
  const wrap = (body) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${NAMESPACE}">${body}</urlset>`;
  const page = "<url><loc>https://example.com/</loc></url>";
  assert.deepEqual(validateSitemap(wrap(page), origin), ["https://example.com/"]);

  const invalid = {
    "XML declaration": page,
    namespace: wrap(page).replace("0.9", "0.8"),
    "no URLs": wrap(""),
    "missing <loc>": wrap("<url><priority>1.0</priority></url>"),
    "inside <url>": wrap("<url><loc>https://example.com/</url>"),
    "inside <urlset>": wrap(`${page}<url>`),
    "unknown element": wrap("<url><link>https://example.com/</link></url>"),
    unescaped: wrap("<url><loc>https://example.com/?a=1&b=2</loc></url>"),
    "is not on": wrap("<url><loc>https://other.example/</loc></url>"),
    fragment: wrap("<url><loc>https://example.com/#a</loc></url>"),
    "duplicate URL": wrap(page + page),
    "<lastmod>": wrap(page.replace("</url>", "<lastmod>2026-13-45</lastmod></url>")),
    "<changefreq>": wrap(page.replace("</url>", "<changefreq>often</changefreq></url>")),
    "<priority>": wrap(page.replace("</url>", "<priority>1.5</priority></url>")),
  };
  for (const [message, xml] of Object.entries(invalid)) {
    assert.throws(
      () => validateSitemap(xml, origin),
      (err) => err.message.includes(message),
      `expected a "${message}" error`,
    );
  }
});
