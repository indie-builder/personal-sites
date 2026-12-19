import { describe, expect, it } from "vitest";

import { applyPromptSlots, extractPromptSlots, segmentPromptText } from "@/lib/prompt-slots";

describe("extractPromptSlots", () => {
  it("extracts double-brace, bracket, and angle-bracket placeholders including Chinese", () => {
    const prompt = "围绕 {{ topic_name }} 面向 <target_audience> 写一段 [在此填入主题]，再补充 {{变量}} 和 <目标受众>。";
    expect(extractPromptSlots(prompt)).toEqual([
      { label: "topic name", name: "topic_name", token: "{{ topic_name }}" },
      { label: "target audience", name: "target_audience", token: "<target_audience>" },
      { label: "在此填入主题", name: "在此填入主题", token: "[在此填入主题]" },
      { label: "变量", name: "变量", token: "{{变量}}" },
      { label: "目标受众", name: "目标受众", token: "<目标受众>" },
    ]);
  });

  it("deduplicates by exact token and preserves order of first appearance", () => {
    const prompt = "{{tone}} then [PLACEHOLDER] then {{tone}} then {{ tone }} then [PLACEHOLDER].";
    expect(extractPromptSlots(prompt).map((slot) => slot.token)).toEqual([
      "{{tone}}",
      "[PLACEHOLDER]",
      "{{ tone }}",
    ]);
  });

  it("excludes markdown links, reference links, citations, checkboxes, and single-char brackets", () => {
    const prompt = [
      "See [foo](https://a.com) and [bar][ref] and citation [1] or [12].",
      "Tasks: [ ] todo [x] done [X] done [a] single.",
      "Keep [TOPIC] and [中文变量].",
      `Too long: [${"x".repeat(37)}] and newline [line1\nline2] and nested [[inner]].`,
    ].join("\n");

    expect(extractPromptSlots(prompt).map((slot) => slot.token)).toEqual([
      "[TOPIC]",
      "[中文变量]",
    ]);
  });

  it("excludes common HTML/XML tags, closing tags, and self-closing tags", () => {
    const prompt = [
      "<div><span>Hello</span><p class=\"lead\">World</p><br/><img src=\"x\" /></div>",
      "<h1>Title</h1><section><article><code>x</code></article></section>",
      "</p><custom_closing/><placeholder><product_name>",
    ].join("\n");

    expect(extractPromptSlots(prompt).map((slot) => slot.token)).toEqual([
      "<placeholder>",
      "<product_name>",
    ]);
  });

  it("enforces double-brace non-empty single-line <= 40 chars", () => {
    const forty = `{{${"a".repeat(40)}}}`;
    const fortyOne = `{{${"b".repeat(41)}}}`;
    const prompt = `{{}} {{   }} {{line1\nline2}} ${forty} ${fortyOne}`;
    expect(extractPromptSlots(prompt).map((slot) => slot.token)).toEqual([forty]);
  });
});

describe("applyPromptSlots", () => {
  it("replaces filled slots with trimmed values and leaves empty or blank slots intact", () => {
    const prompt = "Write for <target_audience> about {{ topic }} in [TONE].";
    expect(
      applyPromptSlots(prompt, {
        "{{ topic }}": "  WebGL  ",
        "<target_audience>": "   ",
      }),
    ).toBe("Write for <target_audience> about WebGL in [TONE].");
  });

  it("does not corrupt markdown links when the same bracket token also appears as a slot", () => {
    const prompt = "Use [TOPIC] and visit [TOPIC](https://example.com).";
    expect(applyPromptSlots(prompt, { "[TOPIC]": "AI" })).toBe(
      "Use AI and visit [TOPIC](https://example.com).",
    );
  });
});

describe("segmentPromptText", () => {
  it("splits text into ordered text and slot segments with filled state", () => {
    const prompt = "Ask {{role}} about [TOPIC] today.";
    const slots = extractPromptSlots(prompt);
    expect(
      segmentPromptText(prompt, slots, {
        "{{role}}": "  designer ",
        "[TOPIC]": "",
      }),
    ).toEqual([
      { kind: "text", value: "Ask " },
      { filled: true, kind: "slot", label: "role", token: "{{role}}", value: "designer" },
      { kind: "text", value: " about " },
      { filled: false, kind: "slot", label: "TOPIC", token: "[TOPIC]", value: "" },
      { kind: "text", value: " today." },
    ]);
  });

  it("returns original text as a single segment when there are no slots", () => {
    expect(segmentPromptText("Plain prompt", [], {})).toEqual([
      { kind: "text", value: "Plain prompt" },
    ]);
  });
});
