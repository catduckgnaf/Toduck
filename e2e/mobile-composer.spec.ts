import { expect, test, type Page } from "playwright/test";

// Regression for #61: on a phone the always-open composer was taller than
// the screen, so the list got no room and the composer's own bottom was
// clipped with no way to scroll to it.

// A phone browser with its toolbars showing leaves about this much height.
const phone = { width: 390, height: 664 };

async function boot(page: Page) {
  await page.addInitScript(() => localStorage.clear());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Feed" })).toBeVisible({ timeout: 30_000 });
}

async function layout(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main")!.getBoundingClientRect();
    const form = document.querySelector<HTMLInputElement>("#new-task")!.closest("form")!.getBoundingClientRect();
    return { listHeight: main.height, composerHeight: form.height, composerBottom: form.bottom, viewport: window.innerHeight };
  });
}

test.describe("phone portrait", () => {
  test.use({ viewport: phone });

  test("the list keeps most of the screen and the composer is one row", async ({ page }) => {
    await boot(page);
    const toggle = page.getByRole("button", { name: "Toduck options" });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByLabel("New toduck")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
    await expect(page.locator("#new-date")).toBeHidden();

    const box = await layout(page);
    expect(box.composerHeight).toBeLessThanOrEqual(96);
    expect(box.composerBottom).toBeLessThanOrEqual(box.viewport);
    expect(box.listHeight).toBeGreaterThanOrEqual(box.viewport * 0.6);
    // Several sample toducks are on screen without scrolling.
    const rows = page.getByRole("main").getByRole("listitem");
    for (const index of [0, 1, 2]) await expect(rows.nth(index)).toBeInViewport();
  });

  test("options open within the screen, stay reachable, and close after adding", async ({ page }) => {
    await boot(page);
    const toggle = page.getByRole("button", { name: "Toduck options" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#new-date")).toBeVisible();

    // The open composer never outgrows the screen: it scrolls inside itself,
    // so its last field can always be reached.
    const open = await layout(page);
    expect(open.composerBottom).toBeLessThanOrEqual(open.viewport);
    expect(open.composerHeight).toBeLessThanOrEqual(open.viewport * 0.7 + 1);
    const project = page.getByLabel("Project", { exact: true });
    await project.scrollIntoViewIfNeeded();
    await expect(project).toBeInViewport();

    await page.getByLabel("Repeat", { exact: true }).selectOption("daily");
    await page.getByLabel("New toduck").fill("Phone composer toduck");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const row = page.getByRole("listitem").filter({ hasText: "Phone composer toduck" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Every day");

    // Adding hands the screen back to the list.
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#new-date")).toBeHidden();
    expect((await layout(page)).listHeight).toBeGreaterThanOrEqual(open.viewport * 0.6);
  });

  test("the typed date still shows in the preview while the fields are closed", async ({ page }) => {
    await boot(page);
    await page.getByLabel("New toduck").fill("Call the vet tomorrow");
    const preview = page.getByRole("region", { name: "Task preview" });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("Tomorrow");
    const box = await layout(page);
    expect(box.composerBottom).toBeLessThanOrEqual(box.viewport);
  });
});

test.describe("phone landscape", () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test("a wide but short screen keeps the one-row composer", async ({ page }) => {
    await boot(page);
    await expect(page.getByRole("button", { name: "Toduck options" })).toBeVisible();
    await expect(page.locator("#new-date")).toBeHidden();
    const box = await layout(page);
    expect(box.composerBottom).toBeLessThanOrEqual(box.viewport);
    expect(box.listHeight).toBeGreaterThanOrEqual(150);
  });
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("every composer field shows without an options button", async ({ page }) => {
    await boot(page);
    await expect(page.getByRole("button", { name: "Toduck options" })).toBeHidden();
    await expect(page.locator("#new-date")).toBeVisible();
    await expect(page.getByLabel("Repeat", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Project", { exact: true })).toBeVisible();
    await expect(page.getByText("Task name", { exact: true })).toBeVisible();
  });
});

// The smallest screens that get the full composer: it must fit without a
// height cap, and still leave the list some room.
for (const viewport of [
  { width: 1024, height: 640 },
  { width: 768, height: 800 },
]) {
  test.describe(`full composer at ${viewport.width} by ${viewport.height}`, () => {
    test.use({ viewport });

    test("is fully open, on screen, and does not scroll inside itself", async ({ page }) => {
      await boot(page);
      await expect(page.getByRole("button", { name: "Toduck options" })).toBeHidden();
      // The preview adds to the composer's height.
      await page.getByLabel("New toduck").fill("Call the vet tomorrow");
      await expect(page.getByRole("region", { name: "Task preview" })).toBeVisible();
      const hidden = await page
        .locator("form")
        .filter({ has: page.locator("#new-task") })
        .evaluate((form) => form.scrollHeight - form.clientHeight);
      expect(hidden).toBeLessThanOrEqual(0);
      const box = await layout(page);
      expect(box.composerBottom).toBeLessThanOrEqual(box.viewport);
      expect(box.listHeight).toBeGreaterThanOrEqual(96);
    });
  });
}

test.describe("narrow and short window", () => {
  test.use({ viewport: { width: 768, height: 640 } });

  test("gets the one-row composer because the full one would not fit", async ({ page }) => {
    await boot(page);
    await expect(page.getByRole("button", { name: "Toduck options" })).toBeVisible();
    const box = await layout(page);
    expect(box.composerBottom).toBeLessThanOrEqual(box.viewport);
    expect(box.listHeight).toBeGreaterThanOrEqual(box.viewport * 0.6);
  });
});
