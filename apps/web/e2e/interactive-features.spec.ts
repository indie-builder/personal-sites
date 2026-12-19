import { Schema } from "effect";

import { expect, test } from "./helpers/loader-key.playwright";

const searchResponseSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ href: Schema.String, title: Schema.String })),
});

test.describe("desktop interactive features", () => {
  test.use({ reducedMotion: "reduce", viewport: { height: 900, width: 1440 } });

  test("Control+k opens full-site search, returns Agent hits, and navigates to a result", async ({ page }) => {
    await page.goto("/curation", { waitUntil: "networkidle" });
    await expect(page.getByRole("button", { name: /^索引/u })).toBeVisible();

    await page.keyboard.press("Control+k");
    const dialog = page.locator("[data-site-search-dialog]");
    await expect(dialog).toBeVisible();

    const searchInput = dialog.getByRole("combobox", { name: "搜索全站内容" });
    const searchResponsePromise = page.waitForResponse((response) => {
      if (response.request().method() !== "GET") return false;
      const url = new URL(response.url());
      return url.pathname === "/api/search" && url.searchParams.get("q") === "Agent";
    });
    await searchInput.fill("Agent");

    const searchResponse = await searchResponsePromise;
    expect(searchResponse.ok()).toBe(true);
    const payload = Schema.decodeUnknownSync(searchResponseSchema)(await searchResponse.json());
    expect(payload.items.length).toBeGreaterThan(0);

    const options = dialog.getByRole("option");
    await expect(options.first()).toBeVisible();

    const curationIndex = payload.items.findIndex((item) => item.href.startsWith("/curation/"));
    const targetIndex = curationIndex >= 0 ? curationIndex : 0;
    const targetHit = payload.items[targetIndex];
    const targetUrl = new URL(targetHit.href, "http://127.0.0.1:7100");

    await options.nth(targetIndex).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => new URL(page.url()).pathname).toBe(targetUrl.pathname);
    await expect(page.locator("article h1").first()).toBeVisible();
  });

  test("curation detail supports save to shelf, ask context bridge, and tag filtering", async ({ page }) => {
    await page.goto("/curation", { waitUntil: "networkidle" });
    const firstEntry = page.locator(".curation-home__stream li a[data-content-id]").first();
    await expect(firstEntry).toBeVisible();
    await firstEntry.click();
    await expect(page).toHaveURL(/\/curation\/[^/]+$/u);

    const entryTitle = (await page.locator("article h1").textContent())?.trim() ?? "";
    expect(entryTitle.length).toBeGreaterThan(0);

    const saveButton = page.getByRole("button", { exact: true, name: "暂存" });
    await expect(saveButton).toBeVisible();
    await saveButton.click();

    const savedButton = page.getByRole("button", { exact: true, name: "已暂存" });
    await expect(savedButton).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("s");
    const shelfDialog = page.getByRole("dialog", { name: "暂存夹" });
    await expect(shelfDialog).toBeVisible();
    await expect(shelfDialog.getByText(entryTitle, { exact: false })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(shelfDialog).toBeHidden();

    await page.getByRole("button", { exact: true, name: "追问此篇" }).click();
    const askDialog = page.getByRole("dialog", { name: "问一问" });
    await expect(askDialog).toBeVisible();
    await expect(askDialog.getByRole("status").filter({ hasText: "关于：" })).toBeVisible();

    await askDialog.getByRole("button", { exact: true, name: "关闭问一问" }).click();
    await expect(askDialog).toBeHidden();

    const tagLink = page.locator('.curation-detail__tags a[href^="/curation?tag="]').first();
    if (await tagLink.count() > 0) {
      await tagLink.click();
      await expect(page).toHaveURL(/\/curation\?.*tag=/u);
      await expect(
        page.locator(".curation-home__stream li a[data-content-id], .curation-home__stream-status").first(),
      ).toBeVisible();
    }
  });

  test("prompts detail renders the original prompt region and copy action", async ({ page }) => {
    await page.goto("/prompts", { waitUntil: "networkidle" });
    const firstPromptLink = page.locator(".prompt-entry h3 a[data-content-id]").first();
    await expect(firstPromptLink).toBeVisible();
    await firstPromptLink.click();
    await expect(page).toHaveURL(/\/prompts\/[^/]+$/u);

    await expect(page.getByRole("region", { exact: true, name: "原始内容" })).toBeVisible();
    await expect(page.getByRole("button", { exact: true, name: "复制原文" })).toBeVisible();
  });

  test("design detail photo opens the monochrome lightbox and closes on Escape", async ({ page }) => {
    await page.goto("/design", { waitUntil: "networkidle" });
    const detailLinks = page.locator(".design-curation__entry h3 a[data-content-id]");
    await expect(detailLinks.first()).toBeVisible();

    const candidateCount = Math.min(await detailLinks.count(), 12);
    const candidateHrefs: string[] = [];
    for (let index = 0; index < candidateCount; index += 1) {
      const href = await detailLinks.nth(index).getAttribute("href");
      if (href) candidateHrefs.push(href);
    }

    let foundPhotoHref: string | null = null;
    for (const href of candidateHrefs) {
      await page.goto(href, { waitUntil: "networkidle" });
      const photoLink = page.locator(".curation-detail__media > a:not(.curation-detail__media-video):has(img)").first();
      if (await photoLink.count() > 0) {
        foundPhotoHref = href;
        await expect(photoLink).toBeVisible();
        await photoLink.click();
        break;
      }
    }

    test.skip(foundPhotoHref === null, "None of the first 12 design items includes a photo attachment.");

    const lightbox = page.getByRole("dialog", { name: "图片预览" });
    await expect(lightbox).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(lightbox).toBeHidden();
  });

  test("archive atlas opens the dot-matrix ruler and navigates to a month slice", async ({ page }) => {
    await page.goto("/curation", { waitUntil: "networkidle" });
    const atlasButton = page.getByRole("button", { name: /年鉴/u });
    await expect(atlasButton).toBeVisible();

    const atlasResponsePromise = page.waitForResponse((response) => {
      if (response.request().method() !== "GET") return false;
      return new URL(response.url()).pathname === "/api/atlas";
    });
    await atlasButton.click();

    const atlasResponse = await atlasResponsePromise;
    expect(atlasResponse.ok()).toBe(true);

    const atlasDialog = page.locator("[data-archive-atlas-dialog]");
    await expect(atlasDialog).toBeVisible();
    await expect(atlasDialog.locator('section[aria-label="月度密度标尺"] svg circle').first()).toBeVisible();

    const monthButton = atlasDialog.locator('[aria-label="月份列选择"] button').last();
    await expect(monthButton).toBeVisible();
    await monthButton.click();

    await expect(atlasDialog).toBeHidden();
    await expect(page).toHaveURL(/\/curation\?.*month=\d{4}-\d{2}/u);
    await expect(page.getByRole("link", { name: /清除月份筛选 \d{4}-\d{2}/u })).toBeVisible();
  });

  test("open-source detail validates related clippings and repository view resilience", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    await page.goto("/open-source", { waitUntil: "networkidle" });
    const firstRepoLink = page.locator('a[href^="/open-source/"]').first();
    await expect(firstRepoLink).toBeVisible();
    await firstRepoLink.click();
    await expect(page).toHaveURL(/\/open-source\/[^/]+$/u);
    await expect(page.locator("article h1")).toBeVisible();

    const relatedSection = page.getByRole("region", { name: "延伸剪报" });
    if (await relatedSection.count() > 0) {
      await expect(relatedSection).toBeVisible();
      const relatedLinks = relatedSection.locator("a[href]");
      const linkCount = await relatedLinks.count();
      expect(linkCount).toBeGreaterThan(0);
      for (let index = 0; index < linkCount; index += 1) {
        expect(await relatedLinks.nth(index).getAttribute("href")).toBeTruthy();
      }
    }

    const repositoryTab = page.getByRole("tab", { name: "仓库结构" });
    await expect(repositoryTab).toBeVisible();
    await repositoryTab.click();
    await expect(page).toHaveURL(/\?view=repository$/u);

    const repoPanel = page.locator("#repository-document-panel");
    const filterInput = repoPanel.getByRole("textbox", { name: "过滤文件路径" });
    const errorFallback = repoPanel.getByRole("alert");
    await expect(filterInput.or(errorFallback).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("article h1")).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});

test.describe("mobile layout and touch targets", () => {
  test.use({ viewport: { height: 844, width: 390 } });

  test("curation page avoids horizontal overflow and keeps utility buttons at least 44px tall", async ({ page }) => {
    await page.goto("/curation", { waitUntil: "networkidle" });

    const viewportMetrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(viewportMetrics.scrollWidth).toBeLessThanOrEqual(viewportMetrics.innerWidth + 1);

    const mobileNav = page.locator("[data-mobile-navigation]");
    await expect(mobileNav).toBeVisible();
    for (const label of ["检索", "年鉴", "暂存"]) {
      const button = mobileNav.getByRole("button", { exact: true, name: label });
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box, `expected bounding box for ${label}`).not.toBeNull();
      if (box) {
        expect(box.height, `${label} touch target height`).toBeGreaterThanOrEqual(44);
      }
    }
  });
});
