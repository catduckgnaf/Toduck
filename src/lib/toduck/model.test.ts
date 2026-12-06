import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDays,
  buildWorkflow,
  completionPatch,
  dateHorizon,
  makeSeed,
  newId,
  nextOccurrence,
  presetDate,
  repeatLabel,
  shownDate,
  visibleTasks,
  workflowColumnFor,
  type Category,
  type Project,
  type Repeat,
  type Task,
} from "./model.ts";

describe("newId", () => {
  it("uses randomUUID when the context provides it (secure origins)", () => {
    assert.equal(newId({ randomUUID: () => "from-random-uuid" }), "from-random-uuid");
  });

  it("still returns a v4-shaped id when randomUUID is missing (plain-http LAN origins)", () => {
    // Insecure contexts expose getRandomValues but not randomUUID; that is
    // how the self-host Docker UI is normally opened, and adds used to throw.
    const fill = (array: Uint8Array) => {
      array.fill(0xab);
      return array;
    };
    const id = newId({ getRandomValues: fill });
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(id, "abababab-abab-4bab-abab-abababababab");
  });

  it("never throws when crypto is unavailable entirely", () => {
    assert.equal(typeof newId({}), "string");
    assert.ok(newId({}).length > 0);
    assert.notEqual(newId(undefined) ?? "", "");
  });
});

describe("date presets", () => {
  it("lands each quick preset on its named date", () => {
    // Tuesday 2026-11-10; weeks start on Monday.
    assert.equal(presetDate("today", "2026-11-10"), "2026-11-10");
    assert.equal(presetDate("tomorrow", "2026-11-10"), "2026-11-11");
    assert.equal(presetDate("this-week", "2026-11-10"), "2026-11-15");
    assert.equal(presetDate("next-week", "2026-11-10"), "2026-11-22");
    assert.equal(presetDate("next-month", "2026-11-10"), "2026-12-10");
  });

  it("clamps next month to the target month's last day", () => {
    assert.equal(presetDate("next-month", "2026-01-31"), "2026-02-28");
    assert.equal(presetDate("next-month", "2026-12-15"), "2027-01-15");
  });
});

describe("repeats", () => {
  it("schedules the next day, weekday, week, and month", () => {
    assert.equal(nextOccurrence("2026-09-25", { kind: "daily" }, "2026-09-25"), "2026-09-26");
    assert.equal(nextOccurrence("2026-09-25", { kind: "weekdays" }, "2026-09-25"), "2026-09-28");
    assert.equal(nextOccurrence("2026-09-25", { kind: "weekly" }, "2026-09-25"), "2026-10-02");
    assert.equal(nextOccurrence("2026-01-31", { kind: "monthly" }, "2026-01-31"), "2026-02-28");
  });

  it("keeps an interval on its cadence and honors chosen days", () => {
    assert.equal(
      nextOccurrence("2026-09-01", { kind: "interval", every: 3, unit: "day" }, "2026-09-01"),
      "2026-09-04",
    );
    assert.equal(
      nextOccurrence("2026-01-15", { kind: "interval", every: 2, unit: "month" }, "2026-01-15"),
      "2026-03-15",
    );
    assert.equal(
      nextOccurrence("2026-09-25", { kind: "days", days: [1, 3, 5] }, "2026-09-25"),
      "2026-09-28",
    );
    assert.equal(nextOccurrence("2026-01-01", { kind: "interval", every: 27, unit: "month" }, "2026-01-01"), "2028-04-01");
    assert.equal(repeatLabel({ kind: "days" } as Repeat), "Choose days");
  });

  it("keeps a month-end repeat on its original day", () => {
    const first = completionPatch(
      { date: "2026-01-31", repeat: { kind: "monthly" }, done: false },
      "2026-01-31",
      "2026-01-31T12:00:00.000Z",
    );
    assert.equal(first.date, "2026-02-28");
    assert.equal(first.repeat?.kind === "monthly" && first.repeat.day, 31);
    const second = completionPatch(
      { date: first.date, repeat: first.repeat ?? { kind: "monthly" }, done: false },
      "2026-02-28",
      "2026-02-28T12:00:00.000Z",
    );
    assert.equal(second.date, "2026-03-31");
  });

  it("finishes a future repeat after its due date, and skips missed overdue days", () => {
    const early = completionPatch(
      { date: "2026-10-02", repeat: { kind: "weekly" }, done: false },
      "2026-09-25",
      "2026-09-25T12:00:00.000Z",
    );
    assert.equal(early.date, "2026-10-09");
    assert.equal(early.advanced, true);
    assert.equal(early.done, false);

    const overdue = completionPatch(
      { date: "2026-09-20", repeat: { kind: "daily" }, done: false },
      "2026-09-25",
      "2026-09-25T12:00:00.000Z",
    );
    assert.equal(overdue.date, "2026-09-26");
  });

  it("keeps one row for a repeat, and a click moves that row to the next time", () => {
    const today = "2026-09-26";
    const task = { date: "2026-09-25", repeat: { kind: "weekdays" as const }, done: false };
    assert.equal(shownDate(task, today), "2026-09-25");
    const advanced = completionPatch(task, today, "2026-09-26T12:00:00.000Z");
    assert.equal(advanced.date, "2026-09-28");
    assert.equal(advanced.done, false);

    const daily = {
      id: "d",
      title: "Stretch",
      notes: "",
      categoryId: null,
      projectId: null,
      date: "2026-09-20",
      repeat: { kind: "daily" as const },
      done: false,
      completedAt: null,
      createdAt: "a",
      updatedAt: "a",
      ownerId: null,
      sharedWith: [],
    };
    const refine = { query: "", categoryId: null, projectId: null, showRepeating: true };
    assert.equal(visibleTasks([daily], [], "overdue", "2026-09-25", "2026-09-25", refine).length, 1);
    assert.equal(visibleTasks([daily], [], "day", "2026-09-21", "2026-09-25", refine).length, 0);
    assert.equal(visibleTasks([daily], [], "day", "2026-09-25", "2026-09-25", refine).length, 0);
    assert.equal(visibleTasks([daily], [], "upcoming", "2026-09-25", "2026-09-25", refine).length, 0);
    const open = [
      daily,
      { ...daily, id: "today", date: "2026-09-25" },
      { ...daily, id: "later", date: null, repeat: { kind: "none" as const } },
    ];
    assert.equal(visibleTasks(open, [], "feed", "2026-09-25", "2026-09-25", refine).length, 3);
  });

  it("toggles one-time tasks without moving them", () => {
    const done = completionPatch(
      { date: "2026-09-25", repeat: { kind: "none" }, done: false },
      "2026-09-25",
      "2026-09-25T12:00:00.000Z",
    );
    assert.equal(done.done, true);
    assert.equal(done.date, "2026-09-25");
    assert.equal(done.advanced, false);
  });
});

describe("filters", () => {
  const categories: Category[] = [
    { id: "home", name: "Home", createdAt: "a", updatedAt: "a" },
    { id: "work", name: "Work", createdAt: "b", updatedAt: "b" },
  ];
  const tasks: Task[] = [
    {
      id: "1",
      title: "Pay the water bill",
      notes: "confirmation number goes here",
      categoryId: "home",
      projectId: "house",
      date: "2026-09-23",
      repeat: { kind: "monthly" },
      done: false,
      completedAt: null,
      createdAt: "a",
      updatedAt: "a",
      ownerId: null,
      sharedWith: [],
    },
    {
      id: "2",
      title: "Call the clinic",
      notes: "Thursday opening",
      categoryId: "work",
      projectId: null,
      date: "2026-09-25",
      repeat: { kind: "none" },
      done: false,
      completedAt: null,
      createdAt: "b",
      updatedAt: "b",
      ownerId: null,
      sharedWith: [],
    },
  ];

  it("matches notes and category names, and can hide repeats", () => {
    const today = "2026-09-25";
    const byNote = visibleTasks(tasks, categories, "overdue", today, today, {
      query: "confirmation",
      categoryId: null,
      projectId: null,
      showRepeating: true,
    });
    assert.deepEqual(byNote.map((t) => t.id), ["1"]);

    const byCategory = visibleTasks(tasks, categories, "day", today, today, {
      query: "work",
      categoryId: null,
      projectId: null,
      showRepeating: true,
    });
    assert.deepEqual(byCategory.map((t) => t.id), ["2"]);

    const hidden = visibleTasks(tasks, categories, "overdue", today, today, {
      query: "",
      categoryId: "home",
      projectId: null,
      showRepeating: false,
    });
    assert.equal(hidden.length, 0);
  });
});

describe("seed", () => {
  it("builds dated examples around today, including notes and categories", () => {
    const today = "2026-09-25";
    const seed = makeSeed(today);
    assert.equal(seed.categories.length, 4);
    assert.ok(seed.tasks.some((t) => t.date === addDays(today, -2) && t.notes.includes("confirmation")));
    assert.ok(seed.tasks.every((t) => t.date));
    assert.ok(seed.tasks.every((t) => t.categoryId));
  });
});

describe("all, workflow, and projects views", () => {
  const today = "2026-09-25";
  const projects: Project[] = [{ id: "house", name: "House", createdAt: "a", updatedAt: "a" }];
  const base = {
    notes: "",
    categoryId: null,
    projectId: null,
    repeat: { kind: "none" as const },
    completedAt: null,
    createdAt: "a",
    updatedAt: "a",
    ownerId: null,
    sharedWith: [] as string[],
  };
  const tasks: Task[] = [
    { ...base, id: "overdue", title: "Overdue one", date: "2026-09-24", done: false },
    { ...base, id: "today", title: "Today one", date: "2026-09-25", done: false, projectId: "house" },
    { ...base, id: "upcoming", title: "Upcoming one", date: "2026-09-27", done: false },
    { ...base, id: "later", title: "Later one", date: "2026-10-20", done: false },
    { ...base, id: "done", title: "Done one", date: "2026-09-25", done: true, completedAt: "2026-09-25T10:00:00Z", projectId: "house" },
    { ...base, id: "gone", title: "Deleted one", date: "2026-09-25", done: false, deleted: true },
  ];
  const refine = { query: "", categoryId: null, projectId: null, showRepeating: true };

  it("all includes open and done exactly once, and never deleted", () => {
    const all = visibleTasks(tasks, [], "all", today, today, refine, projects);
    assert.deepEqual(
      all.map((t) => t.id).sort(),
      ["done", "later", "overdue", "today", "upcoming"],
    );
    assert.equal(new Set(all.map((t) => t.id)).size, all.length);
  });

  it("puts every task in exactly one workflow column", () => {
    assert.equal(workflowColumnFor(tasks[0]!, today), "overdue");
    assert.equal(workflowColumnFor(tasks[1]!, today), "today");
    assert.equal(workflowColumnFor(tasks[2]!, today), "upcoming");
    assert.equal(workflowColumnFor(tasks[3]!, today), "upcoming");
    assert.equal(workflowColumnFor(tasks[4]!, today), "done");
    const columns = buildWorkflow(tasks, [], today, today, refine, projects);
    assert.deepEqual(columns.map((c) => c.id), ["overdue", "today", "upcoming", "done"]);
    const placed = columns.flatMap((c) => c.tasks.map((t) => t.id));
    assert.deepEqual(placed.sort(), ["done", "later", "overdue", "today", "upcoming"]);
    assert.equal(columns.find((c) => c.id === "upcoming")!.tasks.length, 2);
    assert.equal(columns.find((c) => c.id === "today")!.tasks.length, 1);
  });

  it("filters by project across views, and matches project names in search", () => {
    const inProject = visibleTasks(tasks, [], "all", today, today, { ...refine, projectId: "house" }, projects);
    assert.deepEqual(inProject.map((t) => t.id).sort(), ["done", "today"]);
    const bySearch = visibleTasks(tasks, [], "all", today, today, { ...refine, query: "house" }, projects);
    assert.deepEqual(bySearch.map((t) => t.id).sort(), ["done", "today"]);
  });
});

describe("date horizons", () => {
  const today = "2026-11-06";
  it("colors overdue, tomorrow, this week, next week, next month, and future", () => {
    assert.equal(dateHorizon("2026-11-05", today), "overdue");
    assert.equal(dateHorizon("2026-11-07", today), "tomorrow");
    assert.equal(dateHorizon("2026-11-06", today), "this-week");
    assert.equal(dateHorizon("2026-11-08", today), "this-week");
    assert.equal(dateHorizon("2026-11-09", today), "next-week");
    assert.equal(dateHorizon("2026-11-15", today), "next-week");
    assert.equal(dateHorizon("2026-11-16", today), "next-month");
    assert.equal(dateHorizon("2026-12-31", today), "next-month");
    assert.equal(dateHorizon("2027-01-01", today), "future");
  });
});
