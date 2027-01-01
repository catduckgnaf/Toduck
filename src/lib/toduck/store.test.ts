import assert from "node:assert/strict";
import test from "node:test";

const values = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  } satisfies Storage,
});

const { useToduck, syncNow, bindSync, migrateLegacyPersistKey } = await import("./store.ts");

function resetState() {
  localStorage.clear();
  useToduck.setState({
    tasks: [],
    categories: [],
    projects: [],
    seeded: true,
    hasHydrated: true,
    view: "feed",
    focusDate: "2026-09-28",
    query: "",
    categoryFilter: null,
    projectFilter: null,
    showRepeating: true,
    compact: false,
    serverUrl: "",
    serverToken: "",
    syncStatus: "off",
    syncError: null,
    lastSyncedAt: null,
    notice: null,
  });
}

test("disconnect clears browser credentials without deleting local tasks", () => {
  resetState();
  useToduck.getState().addTask({
    title: "Keep me",
    notes: "",
    categoryId: null,
    projectId: null,
    date: "2026-09-28",
    repeat: { kind: "none" },
  });
  useToduck.getState().setServer("https://tasks.example.com", "session-secret");
  useToduck.getState().setServer("", "");

  const state = useToduck.getState();
  assert.equal(state.serverUrl, "");
  assert.equal(state.serverToken, "");
  assert.equal(state.syncStatus, "off");
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0]?.title, "Keep me");
});

test("legacy persist key migrates to the toduck key exactly once", () => {
  resetState();
  // resetState() re-persists the blank state under the new key; remove it
  // so the fixture below is the only pre-rename data present.
  localStorage.removeItem("toduck");
  localStorage.setItem("cadence", "{\"state\":{\"seeded\":true},\"version\":5}");
  migrateLegacyPersistKey(localStorage);
  assert.equal(localStorage.getItem("toduck"), "{\"state\":{\"seeded\":true},\"version\":5}");
  // A second run must not overwrite data written under the new key.
  localStorage.setItem("toduck", "{\"state\":{\"seeded\":false},\"version\":5}");
  migrateLegacyPersistKey(localStorage);
  assert.equal(localStorage.getItem("toduck"), "{\"state\":{\"seeded\":false},\"version\":5}");
  // The persist store itself is registered under the new name.
  assert.equal(useToduck.persist.getOptions().name, "toduck");
});

test("persisted state excludes the bearer token", () => {
  resetState();
  useToduck.getState().setServer("https://tasks.example.com", "session-secret");
  const options = useToduck.persist.getOptions();
  const persisted = options.partialize?.(useToduck.getState()) as Record<string, unknown>;

  assert.equal(persisted.serverUrl, "https://tasks.example.com");
  assert.equal("serverToken" in persisted, false);
});

test("the server connection survives a restart and Disconnect forgets it", async () => {
  resetState();
  const restart = async () => {
    const list = localStorage.getItem("toduck");
    useToduck.setState({ serverUrl: "", serverToken: "", hasHydrated: false });
    if (list !== null) localStorage.setItem("toduck", list);
    await useToduck.persist.rehydrate();
  };

  useToduck.getState().setServer("https://tasks.example.com", "session-secret");
  await restart();
  assert.equal(useToduck.getState().serverUrl, "https://tasks.example.com");
  assert.equal(useToduck.getState().serverToken, "session-secret");

  // Another tab rewriting the list with an older address must not send this
  // token to that address.
  useToduck.setState({ serverUrl: "https://old.example.com" });
  await restart();
  assert.equal(useToduck.getState().serverUrl, "https://tasks.example.com");

  useToduck.getState().setServer("", "");
  for (let i = 0; i < localStorage.length; i += 1) {
    assert.equal(localStorage.getItem(localStorage.key(i) ?? "")?.includes("session-secret"), false);
  }
  await restart();
  assert.equal(useToduck.getState().serverToken, "");
});

test("Disconnect in another tab disconnects this one without saving its older list", async () => {
  resetState();
  const { bootToduck } = await import("./store.ts");
  const globals = globalThis as unknown as { window?: unknown };
  const win = Object.assign(new EventTarget(), { localStorage });
  globals.window = win;
  try {
    useToduck.getState().setServer("https://tasks.example.com", "session-secret");
    useToduck.setState({ hasHydrated: false });
    await bootToduck();
    assert.equal(useToduck.getState().serverToken, "session-secret");

    // What the other tab does: save a newer list and remove the connection.
    const newer = JSON.stringify({ state: { tasks: [], seeded: true, serverUrl: "", focusDate: "2030-01-01" }, version: 5 });
    localStorage.setItem("toduck", newer);
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "toduck" }));
    assert.equal(useToduck.getState().serverToken, "session-secret");
    localStorage.removeItem("toduck-server");
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "toduck-server" }));

    assert.equal(useToduck.getState().serverUrl, "");
    assert.equal(useToduck.getState().serverToken, "");
    assert.equal(localStorage.getItem("toduck"), newer);

    // Later edits here are saved again.
    useToduck.getState().setView("done");
    assert.notEqual(localStorage.getItem("toduck"), newer);
  } finally {
    delete globals.window;
  }
});

test("a saved connection is not used when the saved list is gone", async () => {
  resetState();
  useToduck.getState().setServer("https://tasks.example.com", "session-secret");
  useToduck.setState({ serverUrl: "", serverToken: "", seeded: false, hasHydrated: false });
  localStorage.removeItem("toduck");
  await useToduck.persist.rehydrate();
  // The list was just filled with samples, which must not reach the server.
  assert.equal(useToduck.getState().seeded, true);
  assert.equal(useToduck.getState().serverToken, "");

  // Nor at the next start, when the samples are themselves the saved list.
  useToduck.setState({ hasHydrated: false });
  await useToduck.persist.rehydrate();
  assert.equal(useToduck.getState().tasks.length > 0, true);
  assert.equal(useToduck.getState().serverToken, "");
});

test("concurrent local edits while sync is in flight are preserved", async () => {
  resetState();
  let releaseServer: () => void = () => {};
  const serverHeld = new Promise<void>((resolve) => {
    releaseServer = resolve;
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/health")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.endsWith("/v1/state") && (!init?.method || init.method === "GET")) {
      await serverHeld;
      return new Response(JSON.stringify({ tasks: [], categories: [] }), {
        status: 200,
        headers: { ETag: '"0"' },
      });
    }
    if (url.endsWith("/v1/state") && init?.method === "PUT") {
      return new Response(JSON.stringify({ ok: true, revision: 1 }), {
        status: 200,
        headers: { ETag: '"1"' },
      });
    }
    return originalFetch(input, init);
  };

  try {
    useToduck.getState().setServer("https://tasks.example.com", "session-secret");
    const syncPromise = syncNow();

    useToduck.getState().addTask({
      title: "Concurrent local task",
      notes: "must not be wiped",
      categoryId: null,
      projectId: null,
      date: "2026-09-28",
      repeat: { kind: "none" },
    });

    releaseServer();
    await syncPromise;

    const state = useToduck.getState();
    assert.equal(state.syncStatus, "ok");
    assert.equal(state.tasks.some((t) => t.title === "Concurrent local task"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("failed synchronization records an actionable connection error", async () => {
  resetState();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("network down");
  };
  try {
    useToduck.getState().setServer("https://tasks.example.com", "session-secret");
    await syncNow();
    const state = useToduck.getState();
    assert.equal(state.syncStatus, "error");
    assert.match(state.syncError ?? "", /Could not reach the server/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("coming back to the app or regaining the network pulls from the server", async () => {
  resetState();
  // The store runs in a browser; give this test the two event targets
  // bindSync listens on, and take them away again afterwards.
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const win = Object.assign(new EventTarget(), {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
  const globals = globalThis as unknown as { window?: unknown; document?: unknown };
  globals.window = win;
  globals.document = page;

  let pulls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/v1/state") && (!init?.method || init.method === "GET")) {
      pulls += 1;
      return new Response(JSON.stringify({ tasks: [], categories: [] }), { status: 200, headers: { ETag: '"0"' } });
    }
    if (url.endsWith("/v1/state") && init?.method === "PUT") {
      return new Response(JSON.stringify({ ok: true, revision: 1 }), { status: 200, headers: { ETag: '"1"' } });
    }
    return originalFetch(input, init);
  };
  const settle = async () => {
    for (let turn = 0; turn < 50 && useToduck.getState().syncStatus !== "ok"; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    useToduck.setState({ syncStatus: "off" });
  };

  let unbind = bindSync({ resumeGapMs: 0 });
  try {
    // Nothing is connected yet: coming back must not call any server.
    page.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("online"));
    assert.equal(pulls, 0);

    useToduck.getState().setServer("https://tasks.example.com", "session-secret");

    // Going to the background does nothing; coming back pulls.
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    assert.equal(pulls, 0);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await settle();
    assert.equal(pulls, 1);

    // The network coming back pulls too.
    win.dispatchEvent(new Event("online"));
    await settle();
    assert.equal(pulls, 2);

    // Also when the app is open in a background tab.
    page.visibilityState = "hidden";
    win.dispatchEvent(new Event("online"));
    await settle();
    assert.equal(pulls, 3);
    page.visibilityState = "visible";

    // Unbinding removes the listeners.
    unbind();
    page.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("online"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(pulls, 3);

    // With the default gap, a burst of resume events starts one sync.
    unbind = bindSync();
    page.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("online"));
    page.dispatchEvent(new Event("visibilitychange"));
    await settle();
    assert.equal(pulls, 4);

    // A resume event while disconnected must not use up the gap: connecting
    // and coming back right after still syncs.
    unbind();
    useToduck.getState().setServer("", "");
    unbind = bindSync();
    page.dispatchEvent(new Event("visibilitychange"));
    useToduck.getState().setServer("https://tasks.example.com", "session-secret");
    page.dispatchEvent(new Event("visibilitychange"));
    await settle();
    assert.equal(pulls, 5);
  } finally {
    unbind();
    globalThis.fetch = originalFetch;
    delete globals.window;
    delete globals.document;
  }
});

test("projects mirror categories: create, dedupe, rename, assign, delete clears tasks", () => {
  resetState();
  const state = () => useToduck.getState();
  const id = state().addProject("House");
  assert.ok(id);
  assert.equal(state().addProject("house"), id);
  assert.equal(state().addProject("  "), null);
  state().renameProject(id!, "Home base");
  assert.equal(state().projects.find((p) => p.id === id)?.name, "Home base");

  state().addTask({
    title: "In a project",
    notes: "",
    categoryId: null,
    projectId: id,
    date: "2026-09-28",
    repeat: { kind: "none" },
  });
  assert.equal(state().tasks[0]?.projectId, id);

  // The assignment survives the persisted (partialized) shape.
  const options = useToduck.persist.getOptions();
  const persisted = options.partialize?.(state()) as { tasks: Array<{ projectId: string | null }>; projects: unknown[] };
  assert.equal(persisted.tasks[0]?.projectId, id);
  assert.equal(persisted.projects.length, 1);

  state().setProjectFilter(id);
  state().deleteProject(id!);
  assert.equal(state().tasks[0]?.projectId, null);
  assert.equal(state().projectFilter, null);
  assert.equal(state().projects[0]?.deleted, true);
});

test("new tasks start unowned and unshared; setTaskSharing updates the share list", () => {
  resetState();
  const state = () => useToduck.getState();
  state().addTask({
    title: "Shareable",
    notes: "",
    categoryId: null,
    projectId: null,
    date: "2026-09-28",
    repeat: { kind: "none" },
  });
  const task = state().tasks[0]!;
  assert.equal(task.ownerId, null);
  assert.deepEqual(task.sharedWith, []);

  state().setTaskSharing(task.id, ["user-1", "user-2", "user-1"]);
  assert.deepEqual(state().tasks[0]?.sharedWith, ["user-1", "user-2"]);
  state().setTaskSharing(task.id, []);
  assert.deepEqual(state().tasks[0]?.sharedWith, []);

  // The sharing fields survive the persisted (partialized) shape.
  state().setTaskSharing(task.id, ["user-1"]);
  const options = useToduck.persist.getOptions();
  const persisted = options.partialize?.(state()) as { tasks: Array<{ ownerId: string | null; sharedWith: string[] }> };
  assert.deepEqual(persisted.tasks[0]?.sharedWith, ["user-1"]);
  assert.equal(persisted.tasks[0]?.ownerId, null);
});

test("migrating a v4 payload adds a null ownerId and an empty sharedWith", () => {
  const options = useToduck.persist.getOptions();
  assert.equal(options.version, 5);
  const migrate = options.migrate as unknown as (state: unknown, version: number) => {
    tasks: Array<{ ownerId: string | null; sharedWith: string[] }>;
  };
  const migrated = migrate(
    {
      tasks: [
        {
          id: "old",
          title: "Old task",
          notes: "",
          categoryId: null,
          projectId: null,
          date: null,
          repeat: { kind: "none" },
          done: false,
          completedAt: null,
          createdAt: "a",
          updatedAt: "a",
        },
      ],
      categories: [],
      projects: [],
    },
    4,
  );
  assert.equal(migrated.tasks[0]?.ownerId, null);
  assert.deepEqual(migrated.tasks[0]?.sharedWith, []);
});

test("migrating a v3 payload adds empty projects and a null projectId", () => {
  const options = useToduck.persist.getOptions();
  const migrate = options.migrate as unknown as (state: unknown, version: number) => {
    projects: unknown[];
    tasks: Array<{ projectId: string | null }>;
  };
  const migrated = migrate(
    {
      tasks: [
        {
          id: "old",
          title: "Old task",
          notes: "",
          categoryId: null,
          date: null,
          repeat: { kind: "none" },
          done: false,
          completedAt: null,
          createdAt: "a",
          updatedAt: "a",
        },
      ],
      categories: [],
    },
    3,
  );
  assert.deepEqual(migrated.projects, []);
  assert.equal(migrated.tasks[0]?.projectId, null);
});
