import { expect, test, type Page } from "playwright/test";

// Regression for #77: on a touch screen the row's tag, project, repeat and
// date controls were 15 to 20px tall with dead space between them, so a tap
// easily missed and opened Details instead.

async function addRow(page: Page) {
  await page.addInitScript(() => localStorage.clear());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Feed" })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("New toduck").fill("Touch target toduck");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Touch target toduck" });
  await expect(row).toBeVisible();
  return row;
}

async function boxes(page: Page) {
  const row = page.getByRole("listitem").filter({ hasText: "Touch target toduck" });
  const box = async (name: RegExp | string, role: "button" | "checkbox" = "button") => {
    const found = await row.getByRole(role, { name }).boundingBox();
    if (!found) throw new Error(`No box for ${String(name)}`);
    return found;
  };
  const date = await row.getByLabel(/Change date for Touch target toduck/).boundingBox();
  const rowBox = await row.boundingBox();
  if (!date || !rowBox) throw new Error("Row is not laid out");
  return {
    row: rowBox,
    check: await box(/Complete Touch target toduck/, "checkbox"),
    title: await box("Details for Touch target toduck"),
    date,
    tag: await box("Change tag for Touch target toduck"),
    project: await box("Change project for Touch target toduck"),
    repeat: await box("Change repeat for Touch target toduck"),
  };
}

test.describe("touch screen", () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test("row controls are large enough to tap and leave no dead space between them", async ({ page }) => {
    await addRow(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const b = await boxes(page);

    expect(b.check.width).toBeGreaterThanOrEqual(44);
    expect(b.check.height).toBeGreaterThanOrEqual(44);
    for (const control of [b.title, b.date, b.tag, b.project, b.repeat]) {
      expect(control.height).toBeGreaterThanOrEqual(28);
    }
    for (const control of [b.date, b.tag, b.project, b.repeat]) {
      expect(control.width).toBeGreaterThanOrEqual(28);
    }
    // The title line and the tag line meet: no strip between them where a
    // tap lands on nothing.
    expect(b.tag.y - (b.title.y + b.title.height)).toBeLessThanOrEqual(1);
    // Tag, project and repeat sit side by side without overlapping.
    expect(b.project.x).toBeGreaterThanOrEqual(b.tag.x + b.tag.width - 0.5);
    expect(b.repeat.x).toBeGreaterThanOrEqual(b.project.x + b.project.width - 0.5);
    // The list stays compact: a row grows by 8px, from 56.5 to 64.5.
    expect(b.row.height).toBeLessThanOrEqual(66);
    // The tag label still lines up with the title text above it.
    const tagText = await page
      .getByRole("listitem")
      .filter({ hasText: "Touch target toduck" })
      .getByRole("button", { name: "Change tag for Touch target toduck" })
      .locator("span")
      .boundingBox();
    expect(Math.abs((tagText?.x ?? 0) - b.title.x)).toBeLessThanOrEqual(1);
  });

  test("tapping each row control opens its own editor, not Details", async ({ page }) => {
    const row = await addRow(page);
    const dialog = page.getByRole("dialog");
    for (const [control, heading] of [
      ["Change tag for Touch target toduck", "Tag"],
      ["Change project for Touch target toduck", "Project"],
      ["Change repeat for Touch target toduck", "Repeat"],
    ] as const) {
      await row.getByRole("button", { name: control }).tap();
      await expect(dialog.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  });
});

test.describe("mouse", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });

  test("rows keep their compact size", async ({ page }) => {
    await addRow(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false);
    const b = await boxes(page);
    // Unchanged from before: 56.5px rows and a 36px checkbox.
    expect(b.row.height).toBeLessThanOrEqual(57);
    expect(b.check.width).toBe(36);
    expect(b.tag.height).toBeLessThan(20);
  });
});
