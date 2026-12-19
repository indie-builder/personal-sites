import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AskAnswer, askOpenuiLibrary, resolveAllowedAskUrl } from "@/components/ask-answer";
import openuiPrompt from "@/lib/ask-openui-prompt.json";

const DISALLOWED_COMPONENTS = [
  "Form",
  "FormControl",
  "Input",
  "TextArea",
  "Select",
  "EditableTable",
  "Modal",
  "Image",
  "ImageBlock",
  "ImageGallery",
  "ImageText",
  "ImageTextLarge",
  "VisualCardBlock",
  "VisualCardItem",
  "ContextCardBlock",
  "ContextCardItem",
  "ListBlock",
  "ListItem",
] as const;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AskAnswer OpenUI component allowlist & URL restriction", () => {
  it("excludes form, modal, editable table, and external image components from the library and prompt", () => {
    for (const name of DISALLOWED_COMPONENTS) {
      expect(askOpenuiLibrary.components).not.toHaveProperty(name);
      expect(openuiPrompt).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
    expect(askOpenuiLibrary.components).toHaveProperty("Stack");
    expect(askOpenuiLibrary.components).toHaveProperty("TextContent");
    expect(askOpenuiLibrary.components).toHaveProperty("Table");
    expect(askOpenuiLibrary.components).toHaveProperty("Tabs");
    expect(askOpenuiLibrary.components).toHaveProperty("CodeBlock");
    expect(askOpenuiLibrary.components).toHaveProperty("EntityList");
  });

  it("refuses to render disallowed Form/Input/Image components and shows the fallback alert", () => {
    const program = [
      "root = Stack([img, form])",
      'img = ImageBlock("https://evil.example/track.png", "tracker")',
      'form = Form("phish", Buttons([Button("Login")]), [FormControl("Password", Input("pw", "secret", "password"))])',
    ].join("\n");

    render(<AskAnswer isStreaming={false} source={program} />);
    expect(document.querySelector("form")).toBeNull();
    expect(document.querySelector("input")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("回答未能完整显示");
  });

  it("validates open_url targets against same-origin, relative paths, and cited https hostnames", () => {
    const origin = "https://default-coder.lovemyrmb.cn";
    const sources = [
      { sourceUrl: "/curation/123" },
      { sourceUrl: "https://github.com/indie-builder/repo" },
    ];

    expect(resolveAllowedAskUrl("/curation/456", sources, origin)).toBe("https://default-coder.lovemyrmb.cn/curation/456");
    expect(resolveAllowedAskUrl("https://default-coder.lovemyrmb.cn/about", sources, origin)).toBe("https://default-coder.lovemyrmb.cn/about");
    expect(resolveAllowedAskUrl("https://github.com/indie-builder/other", sources, origin)).toBe("https://github.com/indie-builder/other");

    expect(resolveAllowedAskUrl("https://evil.example/phish", sources, origin)).toBeNull();
    expect(resolveAllowedAskUrl("http://github.com/indie-builder/repo", sources, origin)).toBeNull();
    expect(resolveAllowedAskUrl("//evil.example/redirect", sources, origin)).toBeNull();
    expect(resolveAllowedAskUrl("/\\evil.example", sources, origin)).toBeNull();
    expect(resolveAllowedAskUrl("javascript:alert(1)", sources, origin)).toBeNull();
    expect(resolveAllowedAskUrl("https://github.com@evil.example/", sources, origin)).toBeNull();
  });

  it("enforces the URL allowlist on AskAnswer Button @OpenUrl actions", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const sources = [{ sourceUrl: "https://github.com/indie-builder/repo" }];
    const program = [
      "root = Stack([Buttons([allowedBtn, blockedBtn])])",
      'allowedBtn = Button("查看引用仓库", Action([@OpenUrl("https://github.com/indie-builder/repo")]))',
      'blockedBtn = Button("外部未引用链接", Action([@OpenUrl("https://evil.example/phish")]))',
    ].join("\n");

    render(<AskAnswer isStreaming={false} source={program} sources={sources} />);
    fireEvent.click(screen.getByRole("button", { name: "外部未引用链接" }));
    expect(openSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "查看引用仓库" }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith("https://github.com/indie-builder/repo", "_blank", "noopener,noreferrer");
  });

  it("renders inline and display KaTeX formulas in TextContent without rehype-katex", async () => {
    const markdown = "行内公式：$$x_i^2$$。\n\n$$\n\\frac{a_1+b^2}{c_3}\n$$";
    render(<AskAnswer isStreaming={false} source={`root = TextContent(${JSON.stringify(markdown)})`} />);

    await waitFor(() => {
      expect(document.querySelectorAll(".katex")).toHaveLength(2);
    });
    expect(document.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(document.querySelectorAll(".katex-error")).toHaveLength(0);
    expect(document.querySelectorAll(".katex-mathml")).toHaveLength(2);
  });
});
