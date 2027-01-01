// Run: node --experimental-strip-types --test e2e/markdown-lite.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml } from "../src/lib/markdown-lite.ts";

test("a GFM table renders as a table: header, alignment, inline marks, escaped pipes, outer pipes optional", () => {
  const md = "Intro line\n| O quê | Número | Nota |\n|---|---:|:---:|\n| Seguidores | **517** | base \\| local |\nCidade | 62% | ok\n\nAfter";
  const html = markdownToHtml(md);
  assert.match(html, /<p>Intro line<\/p>/);
  assert.match(html, /<thead><tr><th>O quê<\/th><th style="text-align:right">Número<\/th><th style="text-align:center">Nota<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>Seguidores<\/td><td style="text-align:right"><strong>517<\/strong><\/td><td style="text-align:center">base \| local<\/td>/);
  assert.match(html, /<td>Cidade<\/td>/);
  assert.match(html, /<p>After<\/p>/);
  assert.doesNotMatch(html, /\|---/);
});

test("a line with a pipe but no separator row stays a paragraph; strikethrough renders; HTML stays escaped", () => {
  const html = markdownToHtml("a | b\n\n~~old~~ <b>x</b>");
  assert.match(html, /<p>a \| b<\/p>/);
  assert.match(html, /<del>old<\/del> &lt;b&gt;x&lt;\/b&gt;/);
});

test("bare addresses are links; what surrounds them, code and written links stay as they are", () => {
  const link = (href: string, text = href) => `<a href="${href}" rel="noopener noreferrer" target="_blank">${text}</a>`;
  assert.equal(markdownToHtml("See https://opencode.ai/docs/skills/."), `<p>See ${link("https://opencode.ai/docs/skills/")}.</p>`);
  assert.equal(markdownToHtml("(https://en.wikipedia.org/wiki/Tab_(key)), **https://a.dev/x**"), `<p>(${link("https://en.wikipedia.org/wiki/Tab_(key)")}), <strong>${link("https://a.dev/x")}</strong></p>`);
  assert.equal(markdownToHtml("https://a.dev/?a=1&b=*2*"), `<p>${link("https://a.dev/?a=1&amp;b=*2")}*</p>`);
  assert.equal(markdownToHtml("`https://a.dev` [the **docs**](https://a.dev/d) [https://a.dev](https://a.dev)"), `<p><code>https://a.dev</code> ${link("https://a.dev/d", "the <strong>docs</strong>")} ${link("https://a.dev")}</p>`);
  assert.equal(markdownToHtml('<https://a.dev> "https://b.dev" https://'), `<p>&lt;${link("https://a.dev")}&gt; &quot;${link("https://b.dev")}&quot; https://</p>`);
  assert.doesNotMatch(markdownToHtml("javascript:alert(1) https://a.dev/\"onclick=x"), /href="(?!https:\/\/a\.dev\/")/);
});
test("chat previews raster images from this project's Artifacts folder only", () => {
  const projectId = "96ea79a2-6972-4105-979a-a60ab5d67ea6";
  const path = "C:/Users/Victor/AppData/Local/FloqNative/data/agents/local/00000000-0000-4000-8000-000000000001/Artifacts/" + projectId + "/TinyDroid-FPS.png";
  const image = (p: string) => "![TinyDroid](" + p + ")";
  const render = (text: string) => markdownToHtml(text, { projectId });
  for (const p of [path, path.replaceAll("/", "\\")]) {
    assert.match(render(image(p)), /data-artifact-image="TinyDroid-FPS.png"/);
    assert.ok(!render(image(p)).includes("Victor"));
  }
  assert.match(render(image(path.replace("TinyDroid", "sub/My (new) TinyDroid"))), /sub\/My \(new\) TinyDroid-FPS.png/);
  for (const p of [path.replace(projectId, "other"), path.replace("TinyDroid", "../TinyDroid"), path.replace("TinyDroid", "%2e%2e/TinyDroid"), "C:/private.png", "file:///private.png"]) {
    assert.doesNotMatch(render(image(p)), /data-artifact-image=/);
  }
  assert.doesNotMatch(render("`" + image(path) + "`"), /data-artifact-image=/);
  assert.doesNotMatch(render("```\n" + image(path) + "\n```"), /data-artifact-image=/);
  assert.doesNotMatch(markdownToHtml(image(path)), /data-artifact-image=/);
});

test("chat resolves project artifact links with line references and keeps foreign files inert", () => {
  const projectId = "4e82c439-a4a2-4c38-aa38-57bd765f6723";
  const root = "C:/Users/Victor/Artifacts/" + projectId + "/";
  const render = (url: string) => markdownToHtml("[Report](" + url + ")", { projectId });
  assert.match(render(root + "report.md:74"), /data-artifact-file="report.md" data-label="Report" data-line="74"/);
  assert.match(render(root + "folder/My%20report (1).md#L10"), /data-artifact-file="folder\/My report \(1\).md".*data-line="10"/);
  assert.match(render((root + "doc.pdf").replaceAll("/", "\\")), /data-artifact-file="doc.pdf"/);
  for (const path of [root + "../other", root + "%2e%2e/doc", root + "a:stream", root + "a//b", "C:/private.txt", "C:/Artifacts/other/report.md:74"]) {
    assert.doesNotMatch(render(path), /data-artifact-file/);
  }
  assert.doesNotMatch(markdownToHtml("[Report](" + root + "doc.md)"), /data-artifact-file/);
});
