import { it, expect } from "vitest";
import { highlight, quote } from "../chatBlocks.js";
it("preserves highlighted source and quotes every line", () => {
  for (const [lang, source] of [
    ["ts", "const value = 2"],
    ["diff", "-old\n+new"],
    ["py", "def f():"],
    ["json", '{"x":true}'],
  ]) {
    const parts = highlight(lang, source);
    expect(parts.join("")).toBe(source);
    expect(parts.length).toBeGreaterThan(1);
  }
  expect(highlight("raw", "const x")).toEqual(["const x"]);
  expect(quote("one\ntwo")).toBe("> one\n> two\n\n");
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../components/chat/Markdown.js";
it("renders GFM without permitting inline HTML, remote images or unsafe links", () => {
  const text = [
    "| a | b |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "- [x] done",
    "",
    "> quote",
    "",
    "[unsafe](javascript:alert)",
    "![image](https://example.invalid/pixel)",
    "<script>unsafe</script>",
  ].join("\n");
  const html = renderToStaticMarkup(createElement(Markdown, { text }));
  expect(html).toContain("<table");
  expect(html).toContain("<blockquote");
  expect(html).toContain("[x]");
  expect(html).not.toMatch(/<script|<img|href="javascript:/);
});
