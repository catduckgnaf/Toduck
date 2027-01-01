import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page, type Route } from "playwright/test";

/** The nav is an overlay under the header. Open it when it is closed. */
async function openSidebarIfNeeded(page: Page) {
  const nav = page.getByRole("navigation", { name: "Views" });
  if (!(await nav.isVisible().catch(() => false))) {
    await page.getByRole("button", { name: "Toggle navigation" }).click();
    await expect(nav).toBeVisible();
  }
}

async function clickNav(page: Page, pattern: RegExp) {
  await openSidebarIfNeeded(page);
  await page.getByRole("button", { name: pattern }).click();
}

async function closeSidebarIfOpen(page: Page) {
  // The X inside the sidebar (the backdrop's center is covered by the drawer).
  const close = page.locator("aside").getByRole("button", { name: "Close navigation" });
  if (await close.isVisible().catch(() => false)) await close.click();
}

/**
 * On a phone the composer is one row; its date, repeat, tag and project
 * fields open from the options button. Roomy screens show them always.
 * Adding a toduck closes them again, so call this before each use.
 */
async function openComposerOptions(page: Page) {
  const toggle = page.getByRole("button", { name: "Toduck options" });
  if (!(await toggle.isVisible().catch(() => false))) return;
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

const title = "QA task that survives the feed";
const token = "qa-token-that-is-longer-than-thirty-two-characters";

async function startSyncServer(
  port: number,
  staticDir: string = join(process.cwd(), ".vercel/output/static"),
): Promise<{ child: ChildProcess; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), "toduck-e2e-"));
  const processEnv = { ...process.env };
  delete processEnv.HTTP_PROXY;
  delete processEnv.HTTPS_PROXY;
  delete processEnv.ALL_PROXY;
  const child = spawn(process.execPath, ["selfhost/server.mjs"], {
    cwd: process.cwd(),
    env: {
      ...processEnv,
      TODUCK_TOKEN: token,
      TODUCK_ALLOWED_ORIGINS: "http://127.0.0.1:4173,http://127.0.0.1:8080",
      DATA_PATH: join(directory, "state.json"),
      PORT: String(port),
      STATIC_DIR: staticDir,
    },
    stdio: "ignore",
  });

  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Sync server exited with ${child.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return { child, directory };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  child.kill();
  await rm(directory, { recursive: true, force: true });
  throw new Error("Sync server did not become ready");
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.clear());
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Feed" })).toBeVisible({ timeout: 30_000 });
});

test("add, edit, complete, repeat, filter, export, import, settings, and composer placement", async ({ page }, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });

  const composer = page.locator("form").filter({ has: page.getByLabel("New toduck") });
  await expect(composer).toBeVisible();
  await expect(page.locator("main")).toHaveCount(1);
  const placement = await page.evaluate(() => {
    const main = document.querySelector("main");
    const input = document.querySelector<HTMLInputElement>("#new-task");
    const form = input?.closest("form");
    return !!main && !!form && main.compareDocumentPosition(form) === Node.DOCUMENT_POSITION_FOLLOWING;
  });
  expect(placement).toBe(true);

  await page.getByLabel("New toduck").fill(title);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(title, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: `Details for ${title}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Toduck name").fill(`${title} edited`);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText(`${title} edited`, { exact: true })).toBeVisible();

  await page.getByRole("checkbox", { name: `Complete ${title} edited` }).click();
  await clickNav(page, /^Done/);
  await expect(page.getByText(`${title} edited`, { exact: true })).toBeVisible();

  await clickNav(page, /^Feed \d+$/);
  await page.getByLabel("New toduck").fill("Repeating QA task");
  await openComposerOptions(page);
  await page.getByLabel("Repeat", { exact: true }).selectOption("daily");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await clickNav(page, /^Repeats/);
  await expect(page.getByText("Repeating QA task", { exact: true })).toBeVisible();

  await openSidebarIfNeeded(page);
  await page.getByLabel("Filter toducks").fill("Repeating QA");
  await expect(page.getByText("Repeating QA task", { exact: true })).toBeVisible();
  await page.getByLabel("Filter toducks").fill("does not exist");
  await expect(page.getByText("Nothing matches")).toBeVisible();
  await closeSidebarIfOpen(page);
  await page.getByRole("main").getByRole("button", { name: "Clear filters" }).click();

  await openSidebarIfNeeded(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("Not connected.")).toBeVisible();
  await page.getByLabel("Address").fill("not-a-url");
  await page.getByRole("button", { name: "Save and sync" }).click();
  await expect(page.getByText(/full address/)).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const exportDownload = await downloadPromise;
  expect(exportDownload.suggestedFilename()).toBe("toduck.json");
  const exportPath = await exportDownload.path();
  if (!exportPath) throw new Error("Export did not produce a file");

  await page.getByText("Import", { exact: true }).locator("input[type=file]").setInputFiles(exportPath);
  await expect(page.getByText("Imported.")).toBeVisible();

  const port = 18793 + testInfo.workerIndex;
  const server = await startSyncServer(port);
  try {
    await page.getByLabel("Address").fill(`http://127.0.0.1:${port}`);
    await page.getByLabel("Token").fill(token);
    await page.getByRole("button", { name: "Save and sync" }).click();
    await expect(page.getByText(/Connected\./)).toBeVisible();
    const remote = await fetch(`http://127.0.0.1:${port}/v1/state`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(remote.status).toBe(200);
    const remoteBody = (await remote.json()) as { tasks?: Array<{ title?: string }> };
    expect(remoteBody.tasks?.some((task) => task.title === "Repeating QA task")).toBe(true);
  } finally {
    server.child.kill();
    await rm(server.directory, { recursive: true, force: true });
  }

  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText(/Local toducks were not changed/)).toBeVisible();
  await page.keyboard.press("Escape");
  await closeSidebarIfOpen(page);

  const main = page.getByRole("main");
  const lastTask = main.getByRole("listitem").last();
  await lastTask.scrollIntoViewIfNeeded();
  await expect(lastTask).toBeInViewport();
  const unobscured = await lastTask.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const points = [
      [rect.left + 4, rect.top + 4],
      [rect.right - 4, rect.bottom - 4],
    ];
    return points.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit === element || element.contains(hit);
    });
  });
  expect(unobscured).toBe(true);

  await main.evaluate((element) => element.scrollTo({ top: 0 }));
  const firstTask = main.getByRole("listitem").first();
  await expect(firstTask).toBeInViewport();
  const firstTaskUnobscured = await firstTask.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + 4, rect.top + 4);
    return hit === element || element.contains(hit);
  });
  expect(firstTaskUnobscured).toBe(true);

  const screenshot = `docs/qa/screenshots/${testInfo.project.name}.png`;
  await page.screenshot({ path: screenshot, fullPage: true });
  expect(browserErrors).toEqual([]);
});

test("closing and reopening the app stays connected until Disconnect", async ({ browser }, testInfo) => {
  // Its own context: the shared page clears storage on every load.
  const context = await browser.newContext();
  const openSettings = async () => {
    const app = await context.newPage();
    await app.goto("/");
    await expect(app.getByRole("heading", { name: "Feed" })).toBeVisible({ timeout: 30_000 });
    await openSidebarIfNeeded(app);
    await app.getByRole("button", { name: "Settings" }).click();
    return app;
  };
  const port = 19793 + testInfo.workerIndex;
  const server = await startSyncServer(port);
  try {
    let app = await openSettings();
    await app.getByLabel("Address").fill(`http://127.0.0.1:${port}`);
    await app.getByLabel("Token").fill(token);
    await app.getByRole("button", { name: "Save and sync" }).click();
    await expect(app.getByText(/Connected\./)).toBeVisible();
    await app.close();

    app = await openSettings();
    await expect(app.getByText(/^Synced /)).toBeVisible();
    const otherTab = await openSettings();
    await expect(otherTab.getByText(/^Synced /)).toBeVisible();
    await app.getByRole("button", { name: "Disconnect" }).click();
    await expect(app.getByText(/Local toducks were not changed/)).toBeVisible();
    // The other open tab stops using the connection too.
    await expect(otherTab.getByText("Not connected.")).toBeVisible();
    await expect(otherTab.getByLabel("Token")).toHaveValue("");
    await otherTab.close();
    await app.close();

    app = await openSettings();
    await expect(app.getByText("Not connected.")).toBeVisible();
    await expect(app.getByLabel("Token")).toHaveValue("");
  } finally {
    await context.close();
    server.child.kill();
    await rm(server.directory, { recursive: true, force: true });
  }
});

test("row controls: one-click date picker, category picker, and repeat checkbox advancing", async ({ page }) => {
  const key = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  const inFiveDays = key(new Date(Date.now() + 5 * 86_400_000));
  const tomorrow = key(new Date(Date.now() + 86_400_000));

  // The date on the row is the picker: fill it and the task moves, no dialog.
  await page.getByLabel("New toduck").fill("Quick date task");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const quickRow = page.getByRole("listitem").filter({ hasText: "Quick date task" });
  await expect(quickRow).toBeVisible();
  const dateInput = quickRow.getByLabel(/Change date for Quick date task/);
  await dateInput.fill(inFiveDays);
  await expect(dateInput).toHaveValue(inFiveDays);
  await expect(page.getByText(/Moved to/)).toBeVisible();

  // The category can be set from the row, without opening the details.
  await quickRow.locator('button[aria-label^="Change tag"]:visible').click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Home", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(quickRow).toContainText("Home");

  // The repeat can be changed from the row, without opening the details.
  await quickRow.getByRole("button", { name: "Change repeat for Quick date task" }).click();
  await dialog.getByRole("button", { name: "Weekdays" }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(quickRow).toContainText("Weekdays");

  // A project can be created and assigned from the row too.
  await quickRow.getByRole("button", { name: "Change project for Quick date task" }).click();
  await dialog.getByLabel("New project").fill("Row Project");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(quickRow).toContainText("Row Project");

  // Checking off a repeating task moves it to its next date; it is not "done".
  await page.getByLabel("New toduck").fill("Recurring quick task");
  await openComposerOptions(page);
  await page.getByLabel("Repeat", { exact: true }).selectOption("daily");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const dailyRow = page.getByRole("listitem").filter({ hasText: "Recurring quick task" });
  await expect(dailyRow).toBeVisible();
  await dailyRow.getByRole("checkbox", { name: /Done\. Move Recurring quick task/ }).click();
  await expect(page.getByText("Moved repeating toduck to Tomorrow")).toBeVisible();
  await expect(dailyRow.getByLabel(/Change date for Recurring quick task/)).toHaveValue(tomorrow);
  await clickNav(page, /^Done/);
  await expect(page.getByText("Recurring quick task", { exact: true })).toHaveCount(0);
});

test("repeat interval can be cleared while typing, then normalizes on blur", async ({ page }) => {
  await page.getByLabel("New toduck").fill("Interval editing task");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Interval editing task" });
  await row.getByRole("button", { name: "Change repeat for Interval editing task" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Every few…" }).click();
  const interval = dialog.getByLabel("Interval", { exact: true });
  await expect(interval).toHaveValue("2");

  // Backspace must not immediately replace the empty draft with "1".
  await interval.fill("");
  await expect(interval).toHaveValue("");
  await interval.fill("5");
  await expect(interval).toHaveValue("5");
  await interval.press("Tab");
  await expect(interval).toHaveValue("5");

  // The updated interval must survive closing and reopening the picker.
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await row.getByRole("button", { name: "Change repeat for Interval editing task" }).click();
  await expect(dialog.getByLabel("Interval", { exact: true })).toHaveValue("5");

  // Invalid or out-of-range text is only normalized when editing ends.
  await interval.fill("150");
  await expect(interval).toHaveValue("150");
  await interval.press("Tab");
  await expect(interval).toHaveValue("99");
  for (const malformed of ["5x", "2.5", "1e2"]) {
    await interval.fill("7");
    await interval.press("Tab");
    await expect(interval).toHaveValue("7");
    await interval.fill(malformed);
    await expect(interval).toHaveValue(malformed);
    await interval.press("Tab");
    await expect(interval).toHaveValue("1");
  }
  await interval.fill("");
  await expect(interval).toHaveValue("");
  await interval.press("Tab");
  await expect(interval).toHaveValue("1");
});

test("row date sits next to the task title, not at the far right", async ({ page }) => {
  await page.getByLabel("New toduck").fill("Close date task");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Close date task" });
  await expect(row).toBeVisible();
  const title = row.getByRole("button", { name: "Details for Close date task" });
  const dateInput = row.getByLabel(/Change date for Close date task/);
  await expect(dateInput).toBeVisible();

  const expectDateBesideTitle = async () => {
    const titleBox = await title.boundingBox();
    const dateBox = await dateInput.boundingBox();
    const rowBox = await row.boundingBox();
    expect(titleBox).not.toBeNull();
    expect(dateBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    // Same line, immediately after the title text, not overlapping it.
    expect(Math.abs(dateBox!.y - titleBox!.y)).toBeLessThan(8);
    const gap = dateBox!.x - (titleBox!.x + titleBox!.width);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(24);
    // And not pinned to the far right edge of the row.
    expect(rowBox!.x + rowBox!.width - (dateBox!.x + dateBox!.width)).toBeGreaterThan(40);
  };
  await expectDateBesideTitle();

  // Compact mode hides the notes preview, but the date stays beside the title.
  await openSidebarIfNeeded(page);
  await page.getByRole("button", { name: "Compact", exact: true }).click();
  await closeSidebarIfOpen(page);
  await expectDateBesideTitle();
});

test("task details open as a right-side pane with focus, Escape, and repeat feedback", async ({ page }) => {
  // A daily repeat dated today, opened from the Today view, so completing
  // it moves its row out of the list while the pane is open. The nav button
  // is scoped: the composer's "Today" quick-date chip matches /^Today/ too.
  await openSidebarIfNeeded(page);
  await page
    .getByRole("navigation", { name: "Views" })
    .getByRole("button", { name: /^Today \d+$/ })
    .click();
  await page.getByLabel("New toduck").fill("Pane QA task");
  await openComposerOptions(page);
  await page.getByLabel("Repeat", { exact: true }).selectOption("daily");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Pane QA task" });
  await expect(row).toBeVisible();

  const detailsButton = page.getByRole("button", { name: "Details for Pane QA task" });
  await detailsButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  // The pane docks to the right edge: full-width on small screens, a
  // 30rem sheet beside the list on wide ones.
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  const paneBox = await dialog.boundingBox();
  expect(paneBox).not.toBeNull();
  if (paneBox) {
    expect(paneBox.x + paneBox.width).toBeGreaterThanOrEqual(viewport.width - 1);
    if (viewport.width >= 768) {
      expect(paneBox.x).toBeGreaterThan(viewport.width / 2);
      expect(paneBox.width).toBeLessThanOrEqual(481);
    } else {
      expect(paneBox.width).toBeGreaterThanOrEqual(viewport.width - 1);
    }
  }

  // Opening slides the pane in, and focus lands inside it.
  await expect
    .poll(() => dialog.evaluate((element) => getComputedStyle(element).animationName))
    .toBe("toduck-pane-in");
  const focusInside = await page.evaluate(() => {
    const pane = document.querySelector('[role="dialog"]');
    return !!pane && pane.contains(document.activeElement);
  });
  expect(focusInside).toBe(true);

  // Escape closes the pane and returns focus to the row's Details button.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(detailsButton).toBeFocused();

  // Reopen, edit the title, then change the repeat: the pane stays open
  // and the draft survives the change, with visible feedback.
  await detailsButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Toduck name").fill("Pane QA task edited");
  await dialog.getByRole("button", { name: "Change repeat" }).click();
  await dialog.getByRole("button", { name: "Every week" }).click();
  // The calendar's caption is also role=status, so the pane's own
  // feedback line is picked out by its element, not the role alone.
  const status = dialog.locator("p.repeat-flash");
  await expect(status).toContainText("Every week — next is");
  await expect(dialog.getByLabel("Toduck name")).toHaveValue("Pane QA task edited");

  // Completing the repeat from the pane moves it forward and its row
  // leaves the Today list — the pane stays open on the same task, draft
  // intact, with feedback and an Undo. (The repeat is weekly by now, so
  // the next date is next Sunday, not tomorrow.)
  await dialog.getByRole("button", { name: "Done — move to next time" }).click();
  await expect(status).toContainText("Moved to");
  await expect(dialog.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Toduck name")).toHaveValue("Pane QA task edited");
  // A role query cannot see the list while the modal pane is open (Radix
  // aria-hides everything outside the dialog), so the row's presence is
  // checked at the DOM level here.
  const listRows = page.locator("main li").filter({ hasText: "Pane QA task edited" });
  await expect(listRows).toHaveCount(0);

  // Undo brings the row back; the pane still holds the same draft.
  await dialog.getByRole("button", { name: "Undo" }).click();
  await expect(listRows).toHaveCount(1);
  await expect(dialog.getByLabel("Toduck name")).toHaveValue("Pane QA task edited");

  // Reduced motion turns the slide off entirely.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() => dialog.evaluate((element) => getComputedStyle(element).animationName))
    .toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("composer quick dates set the new toduck's date", async ({ page }) => {
  const key = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  // Weeks start on Monday; "Next week" lands on next Sunday.
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() === 0 ? 6 : now.getDay() - 1));
  const nextSunday = key(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 13));

  await page.getByLabel("New toduck").fill("Preset date task");
  await openComposerOptions(page);
  await page.getByRole("button", { name: "Next week", exact: true }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Preset date task" });
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/Change date for Preset date task/)).toHaveValue(nextSunday);
});

test("composer natural language preview parses dates, times and typos before adding", async ({ page }) => {
  const key = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  const now = new Date();
  const tomorrow = key(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));

  await page.getByLabel("New toduck").fill("NL preview task tomorrow at 3pm");
  const preview = page.getByRole("region", { name: "Task preview" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("Preview: NL preview task");
  await expect(preview).toContainText("Tomorrow");
  await expect(preview).toContainText("At 3:00 PM");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "NL preview task" });
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/Change date for NL preview task/)).toHaveValue(tomorrow);

  // A typo'd date word is a flagged suggestion, not a silent correction.
  await page.getByLabel("New toduck").fill("NL fuzzy task tommorow");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("Suggested from");
  await expect(preview).toContainText("Tomorrow");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const fuzzyRow = page.getByRole("listitem").filter({ hasText: "NL fuzzy task" });
  await expect(fuzzyRow).toBeVisible();
  await expect(fuzzyRow.getByLabel(/Change date for NL fuzzy task/)).toHaveValue(tomorrow);

  // An ambiguous time stays unresolved until the user picks a reading.
  await page.getByLabel("New toduck").fill("NL ambiguous task at 5");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("could be:");
  await page.getByRole("button", { name: "5:00 PM", exact: true }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("NL ambiguous task", { exact: true })).toBeVisible();
});

test("accepting a fuzzy suggestion cleans the title, while ignoring it preserves the text", async ({ page }) => {
  const input = page.getByLabel("New toduck");
  const preview = page.getByRole("region", { name: "Task preview" });
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = [
    tomorrowDate.getFullYear(),
    String(tomorrowDate.getMonth() + 1).padStart(2, "0"),
    String(tomorrowDate.getDate()).padStart(2, "0"),
  ].join("-");

  // The grey-zone typo remains literal until an explicit choice.
  await input.fill("Pick up lunch tmrow");
  await expect(preview.getByText("Pick up lunch tmrow", { exact: true })).toBeVisible();
  await preview.getByRole("button", { name: "Tomorrow", exact: true }).click();
  await expect(preview.getByText("Pick up lunch", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();

  const accepted = page.getByRole("listitem").filter({ hasText: "Pick up lunch" });
  await expect(accepted).toBeVisible();
  await expect(accepted.getByLabel(/^Change date for Pick up lunch, currently /)).toHaveValue(tomorrow);
  await expect(page.getByText("Pick up lunch tmrow", { exact: true })).toHaveCount(0);

  // Without a selection the same typo is still part of the task title.
  await input.fill("Pick up dinner tmrow");
  await expect(preview.getByText("Pick up dinner tmrow", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Pick up dinner tmrow" })).toBeVisible();

  // Editing the text after accepting a suggestion resets the resolved span.
  await input.fill("Call back tmrow");
  await preview.getByRole("button", { name: "Tomorrow", exact: true }).click();
  await expect(preview.getByText("Call back", { exact: true })).toBeVisible();
  await input.fill("Call back tmrow again");
  await expect(preview.getByText("Call back tmrow again", { exact: true })).toBeVisible();
});

test("ignoring text parsing saves the raw title with default fields", async ({ page }) => {
  const key = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  const now = new Date();
  const today = key(now);

  await page.getByLabel("New toduck").fill("Pay bill tomorrow");
  const preview = page.getByRole("region", { name: "Task preview" });
  await expect(preview).toContainText("Tomorrow");
  await page.getByRole("button", { name: "Ignore text parsing" }).click();
  await expect(preview).toHaveCount(0);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Pay bill tomorrow" });
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/Change date for Pay bill tomorrow/)).toHaveValue(today);
});

test("typing after ignoring text parsing keeps the parsed words' meaning", async ({ page }) => {
  const key = (date: Date) => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = key(tomorrowDate);

  const input = page.getByLabel("New toduck");
  await input.fill("Pay bill tomorrow");
  const preview = page.getByRole("region", { name: "Task preview" });
  await expect(preview).toContainText("Tomorrow");
  await page.getByRole("button", { name: "Ignore text parsing" }).click();
  await expect(preview).toHaveCount(0);

  // Parsing resumes on the next keystroke. The parsed word is stripped from
  // the saved title, so its date must be applied again, not lost.
  await input.press("End");
  await input.pressSequentially(" rent");
  await expect(preview).toContainText("Tomorrow");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Pay bill rent" });
  await expect(row).toBeVisible();
  await expect(row.getByLabel(/Change date for Pay bill rent/)).toHaveValue(tomorrow);
});

test("self-host server serves a page whose inline scripts run", async ({ page }, testInfo) => {
  // Regression: the self-host server's Content-Security-Policy must not block
  // the inline bootstrap scripts in the Web UI it serves, or the deployed app
  // renders blank even though the API works. The main flow test cannot catch
  // this - it loads the UI from the Vite dev server, not the self-host server.
  const staticDir = await mkdtemp(join(tmpdir(), "toduck-e2e-static-"));
  await writeFile(
    join(staticDir, "index.html"),
    '<!doctype html><title>selfhost</title><p id="app">waiting</p>' +
      '<script>document.getElementById("app").textContent = "inline script ran";</script>',
  );
  const port = 18793 + testInfo.workerIndex;
  const server = await startSyncServer(port, staticDir);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await expect(page.getByText("inline script ran")).toBeVisible();
    expect(consoleErrors.filter((text) => text.includes("Content Security Policy"))).toEqual([]);
  } finally {
    server.child.kill();
    await rm(server.directory, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test("boot watchdog offers recovery when the app bundle cannot load", async ({ browser }) => {
  // The served page is a text-free loading skeleton until the bundle runs,
  // so a bundle that never executes (blocked, stale, mismatched with the
  // cached shell) used to leave a frozen skeleton forever. Block every
  // script the dev server would load the app from; the inline watchdog in
  // the root shell is not a module and must still offer recovery.
  // A fresh context is required: the shared page has already registered
  // the service worker, which would serve the app from cache instead.
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.route("**/src/**", (route) => route.abort());
    await page.route("**/node_modules/.vite/**", (route) => route.abort());
    await page.route("**/@vite/client", (route) => route.abort());
    await page.route("**/@react-refresh", (route) => route.abort());
    await page.goto("/");
    await expect(page.getByText("Toduck is stuck loading")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Clear saved app data and reload" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("boot watchdog withdraws its panel when startup finishes late", async ({ browser }) => {
  // The panel must not outlive the problem: hold every bundle request
  // until just past the watchdog's 9-second deadline, so the panel
  // appears, then let the app finish starting — the panel has to go
  // away again instead of claiming a working app is stuck.
  test.setTimeout(90_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    // Park every bundle script on a gate this test controls. A timed
    // release races the watchdog: the panel's lifetime between "9s
    // deadline crossed" and "boot flag set" can be under a second on a
    // busy main thread, too short to observe reliably. Gated instead,
    // the panel must appear while the bundle is parked, and must be
    // withdrawn once the gate opens and startup finishes. Stylesheets
    // are NOT parked: a script cannot execute while an earlier
    // stylesheet is still loading, so holding CSS would stop the
    // inline watchdog itself from ever running.
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const delay = async (route: Route) => {
      if (route.request().resourceType() === "stylesheet") {
        await route.continue();
        return;
      }
      await gate;
      await route.continue();
    };
    await page.route("**/src/**", delay);
    await page.route("**/node_modules/.vite/**", delay);
    await page.route("**/@vite/client", delay);
    await page.route("**/@react-refresh", delay);
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.getByText("Toduck is stuck loading")).toBeVisible({ timeout: 30_000 });
    openGate();
    await expect(page.getByText("Toduck is stuck loading")).toBeHidden({ timeout: 30_000 });
  } finally {
    await context.close();
  }
});

test("the old /login URL lands on the app and shows no sign-in form", async ({ browser }) => {
  // There is no client-side sign-in gate: it protected nothing, since tasks live
  // in browser storage and synced data is guarded by the server's bearer tokens.
  // An old bookmark must reach the app, not a dead end, and the boot watchdog
  // must stay quiet on the way.
  test.setTimeout(60_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel("Password")).toHaveCount(0);
    await expect(page.getByText("Auth is off.")).toHaveCount(0);
    await page.waitForTimeout(10_500);
    await expect(page.getByText("Toduck is stuck loading")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("sidebar hosts All Tasks, Workflow, and Projects", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Views" });
  // Wide screens: the menu is pinned open by default, as its own column.
  // The composer sits beside it and is never covered by it.
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  if (wide) {
    await expect(nav).toBeVisible();
    const asideBox = await page.locator("aside").boundingBox();
    const composerBox = await page.getByLabel("New toduck").boundingBox();
    expect(asideBox && composerBox && composerBox.x >= asideBox.x + asideBox.width - 1).toBe(true);
    await page.getByRole("button", { name: "Toggle navigation" }).click();
    await expect(nav).toBeHidden();
    await page.getByRole("button", { name: "Toggle navigation" }).click();
    await expect(nav).toBeVisible();
  } else {
    await openSidebarIfNeeded(page);
  }
  await expect(page.getByRole("button", { name: /^All Tasks/ })).toBeVisible();
  await closeSidebarIfOpen(page);

  const composer = page.locator("form").filter({ has: page.getByLabel("New toduck") });
  await page.getByLabel("New toduck").fill("Sidebar QA toduck");
  await composer.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Sidebar QA toduck", { exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Complete Sidebar QA toduck" }).click();

  // All Tasks shows it even though it is done (the Feed no longer does).
  await clickNav(page, /^All Tasks/);
  await expect(page.getByText("Sidebar QA toduck", { exact: true })).toBeVisible();

  // The Workflow board renders overdue, today, upcoming, and done.
  await clickNav(page, /^Workflow/);
  for (const column of ["Overdue", "Today", "Upcoming", "Done"]) {
    await expect(page.getByRole("heading", { name: new RegExp(`^${column}`) })).toBeVisible();
  }
  await expect(page.getByText("Sidebar QA toduck", { exact: true })).toBeVisible();

  // Projects: create one, assign a toduck from the composer, filter to it.
  await clickNav(page, /^Projects/);
  const main = page.getByRole("main");
  await main.getByLabel("New project").fill("QA Project");
  await main.locator("form").getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: /Show toducks in QA Project/ })).toBeVisible();

  await page.getByLabel("New toduck").fill("Project QA toduck");
  await openComposerOptions(page);
  await page.getByLabel("Project", { exact: true }).selectOption({ label: "QA Project" });
  await composer.getByRole("button", { name: "Add", exact: true }).click();

  await page.getByRole("button", { name: /Show toducks in QA Project/ }).click();
  await expect(page.getByText("Project QA toduck", { exact: true })).toBeVisible();
  await expect(page.getByText("Sidebar QA toduck", { exact: true })).toHaveCount(0);
});

test("multi-user: admin creates a user, shares a toduck, and the user's token sees only the shared one", async ({ page }, testInfo) => {
  const port = 18793 + testInfo.workerIndex;
  const server = await startSyncServer(port);
  try {
    // Connect as admin.
    await openSidebarIfNeeded(page);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Address").fill(`http://127.0.0.1:${port}`);
    await page.getByLabel("Token").fill(token);
    await page.getByRole("button", { name: "Save and sync" }).click();
    await expect(page.getByText(/Connected\./)).toBeVisible();

    // Create a user from the admin Users panel and capture the one-time token.
    await page.getByLabel("New user's name").fill("Teammate");
    await page.getByRole("button", { name: "Create user" }).click();
    const tokenField = page.getByLabel("New user token");
    await expect(tokenField).toBeVisible();
    await expect(page.getByText(/Shown once/)).toBeVisible();
    const userToken = await tokenField.inputValue();
    expect(userToken.length).toBeGreaterThanOrEqual(32);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // On mobile the drawer the Settings button lived in is still open.
    await closeSidebarIfOpen(page);

    // Two toducks as admin (they sync to the server).
    for (const name of ["Shared QA toduck", "Private QA toduck"]) {
      await page.getByLabel("New toduck").fill(name);
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(page.getByText(name, { exact: true })).toBeVisible();
    }

    // Wait until the server holds both, then share one with Teammate.
    const adminHeaders = { authorization: `Bearer ${token}` };
    await expect
      .poll(async () => {
        const remote = await fetch(`http://127.0.0.1:${port}/v1/state`, { headers: adminHeaders });
        const body = (await remote.json()) as { tasks?: Array<{ title?: string }> };
        return body.tasks?.filter((task) => task.title?.endsWith("QA toduck")).length ?? 0;
      })
      .toBe(2);

    await page.getByRole("button", { name: "Details for Shared QA toduck" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/Share with Teammate/).check();
    await page.waitForTimeout(300);
    await dialog.getByRole("button", { name: "Close" }).click();

    // The directory gives Teammate's id; the share must reach the server.
    const directory = (await (await fetch(`http://127.0.0.1:${port}/v1/users`, { headers: adminHeaders })).json()) as Array<{ id: string; name: string }>;
    const teammate = directory.find((user) => user.name === "Teammate");
    if (!teammate) throw new Error("Teammate missing from the directory");
    await expect
      .poll(async () => {
        const remote = await fetch(`http://127.0.0.1:${port}/v1/state`, { headers: adminHeaders });
        const body = (await remote.json()) as { tasks?: Array<{ title?: string; sharedWith?: string[] }> };
        return body.tasks?.find((task) => task.title === "Shared QA toduck")?.sharedWith ?? [];
      })
      .toEqual([teammate.id]);

    // The user's own token sees the shared toduck — and not the private one.
    const asUser = await fetch(`http://127.0.0.1:${port}/v1/state`, {
      headers: { authorization: `Bearer ${userToken}` },
    });
    expect(asUser.status).toBe(200);
    const userBody = (await asUser.json()) as { tasks?: Array<{ title?: string }> };
    const titles = (userBody.tasks ?? []).map((task) => task.title);
    expect(titles).toContain("Shared QA toduck");
    expect(titles).not.toContain("Private QA toduck");
  } finally {
    server.child.kill();
    await rm(server.directory, { recursive: true, force: true });
  }
});

test("multi-user: deleting a user asks first and offers undo", async ({ page }, testInfo) => {
  const port = 18793 + testInfo.workerIndex;
  const server = await startSyncServer(port);
  try {
    // Connect as admin.
    await openSidebarIfNeeded(page);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Address").fill(`http://127.0.0.1:${port}`);
    await page.getByLabel("Token").fill(token);
    await page.getByRole("button", { name: "Save and sync" }).click();
    await expect(page.getByText(/Connected\./)).toBeVisible();

    // Create a user and capture the one-time token.
    await page.getByLabel("New user's name").fill("Removable");
    await page.getByRole("button", { name: "Create user" }).click();
    const tokenField = page.getByLabel("New user token");
    await expect(tokenField).toBeVisible();
    const oldToken = await tokenField.inputValue();
    expect(oldToken.length).toBeGreaterThanOrEqual(32);

    // The trash button asks first: cancelling keeps the user.
    await page.getByRole("button", { name: "Delete user Removable" }).click();
    await expect(page.getByText("Delete Removable?")).toBeVisible();
    await expect(page.getByText(/will lose access at once/)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Delete Removable?")).toHaveCount(0);
    await expect(page.getByText("Removable", { exact: true })).toBeVisible();

    // Confirming removes the user and offers Undo; the old token is dead.
    await page.getByRole("button", { name: "Delete user Removable" }).click();
    await page.getByRole("button", { name: "Delete user", exact: true }).click();
    await expect(page.getByText(/Removable removed\./)).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(page.getByText("Removable", { exact: true })).toHaveCount(0);
    const asOld = await fetch(`http://127.0.0.1:${port}/v1/state`, {
      headers: { authorization: `Bearer ${oldToken}` },
    });
    expect(asOld.status).toBe(401);

    // Undo restores the person with a NEW token.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText(/restored with a new personal token/)).toBeVisible();
    await expect(tokenField).toBeVisible();
    const newToken = await tokenField.inputValue();
    expect(newToken).not.toBe(oldToken);
    await expect(page.getByText("Removable", { exact: true })).toBeVisible();
    const asNew = await fetch(`http://127.0.0.1:${port}/v1/state`, {
      headers: { authorization: `Bearer ${newToken}` },
    });
    expect(asNew.status).toBe(200);

    await page.keyboard.press("Escape");
  } finally {
    server.child.kill();
    await rm(server.directory, { recursive: true, force: true });
  }
});

test("adding works when crypto.randomUUID is unavailable (plain-http LAN origins)", async ({ browser }) => {
  // crypto.randomUUID only exists in secure contexts. The self-host Docker
  // UI is usually opened at a plain-http LAN address, where it is undefined
  // and every add used to throw "crypto.randomUUID is not a function", so
  // neither Enter nor the Add button did anything. Simulate that shape of
  // crypto on an otherwise normal page and prove adds still land.
  const context = await browser.newContext();
  await context.addInitScript(() => {
    try {
      Object.defineProperty(window.crypto, "randomUUID", { value: undefined, configurable: true });
    } catch {
      // A browser that refuses the override cannot simulate the bug.
    }
    localStorage.clear();
  });
  const page = await context.newPage();
  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Feed" })).toBeVisible({ timeout: 30_000 });
    await expect(page.evaluate(() => typeof crypto.randomUUID)).resolves.toBe("undefined");
    await page.getByLabel("New toduck").fill("Added without randomUUID");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Added without randomUUID", { exact: true })).toBeVisible();
    await page.getByLabel("New toduck").fill("Entered without randomUUID");
    await page.getByLabel("New toduck").press("Enter");
    await expect(page.getByText("Entered without randomUUID", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});
