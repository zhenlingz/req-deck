// Auto-save of generated decks (bundle/lib/works.js) against an in-memory anna.storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { INDEX_KEY, MAX_WORKS, createWorks, workKey } from "../bundle/lib/works.js";
import { sampleDeck } from "../bundle/lib/deck/sample-deck.js";

/** Mimics the dispatcher: get → { value, exists }, set/delete take { key, value }. */
function fakeStorage({ bare = false } = {}) {
  const data = new Map();
  const calls = [];
  return {
    data,
    calls,
    async get({ key }) {
      calls.push(["get", key]);
      if (bare) return data.has(key) ? structuredClone(data.get(key)) : null;
      return data.has(key) ? { value: structuredClone(data.get(key)), exists: true } : { value: null, exists: false };
    },
    async set({ key, value }) {
      calls.push(["set", key]);
      data.set(key, structuredClone(value));
      return { ok: true };
    },
    async delete({ key }) {
      calls.push(["delete", key]);
      data.delete(key);
      return { ok: true };
    },
  };
}

const deckNamed = (title) => ({ ...sampleDeck(), id: `deck-${title}`, title });

test("works: saves the deck and an index entry, newest first", async () => {
  const storage = fakeStorage();
  const statuses = [];
  let t = 0;
  const works = createWorks(storage, { delay: 10_000, now: () => `2026-12-18T08:0${t++}:00.000Z`, onStatus: (s) => statuses.push(s) });
  assert.equal(works.available, true);

  const a = deckNamed("A");
  works.schedule(() => a);
  await works.flush();
  const b = deckNamed("B");
  works.schedule(() => b);
  await works.flush();

  const list = await works.list();
  assert.deepEqual(list.map((w) => w.title), ["B", "A"]);
  assert.equal(list[0].slides, b.slides.length);
  assert.deepEqual(statuses, ["saving", "saved", "saving", "saved"]);
  assert.ok(storage.data.has(workKey(a.id)) && storage.data.has(workKey(b.id)));

  // Saving A again moves it to the top without duplicating it.
  a.title = "A2";
  works.schedule(() => a);
  await works.flush();
  assert.deepEqual((await works.list()).map((w) => w.title), ["A2", "B"]);
});

test("works: only the deck is stored — no source text or context", async () => {
  const storage = fakeStorage();
  const works = createWorks(storage);
  const deck = deckNamed("Private");
  works.schedule(() => deck);
  await works.flush();
  const stored = storage.data.get(workKey(deck.id));
  assert.deepEqual(Object.keys(stored).sort(), ["deck", "v"]);
  assert.deepEqual(Object.keys(storage.data.get(INDEX_KEY)[0]).sort(), ["audience", "id", "savedAt", "slides", "title"]);
});

test("works: debounced saves keep the latest getter and the state at flush time", async () => {
  const storage = fakeStorage();
  const works = createWorks(storage, { delay: 5 });
  const deck = deckNamed("Live");
  works.schedule(() => deck);
  deck.title = "Live v2";
  works.schedule(() => deck);
  await new Promise((r) => setTimeout(r, 30));
  await works.flush(); // nothing pending: resolves after the timer's save
  assert.equal(storage.calls.filter(([op, key]) => op === "set" && key === workKey(deck.id)).length, 1);
  assert.equal(storage.data.get(workKey(deck.id)).deck.title, "Live v2");

  // A later edit doesn't leak into the copy that was already saved.
  deck.title = "Live v3";
  assert.equal(storage.data.get(workKey(deck.id)).deck.title, "Live v2");

  // A getter returning null cancels the save (used when the open work is deleted).
  works.schedule(() => deck);
  works.schedule(() => null);
  await works.flush();
  assert.equal(storage.data.get(workKey(deck.id)).deck.title, "Live v2");
});

test("works: load returns a normalized deck; remove deletes it from storage and the index", async () => {
  const storage = fakeStorage();
  const works = createWorks(storage);
  const deck = deckNamed("Reopen");
  works.schedule(() => deck);
  await works.flush();

  const loaded = await works.load(deck.id);
  assert.equal(loaded.id, deck.id);
  assert.equal(loaded.title, "Reopen");
  assert.equal(loaded.slides.length, deck.slides.length);
  assert.equal(await works.load("missing"), null);

  await works.remove(deck.id);
  assert.equal(storage.data.has(workKey(deck.id)), false);
  assert.deepEqual(await works.list(), []);
});

test("works: keeps at most MAX_WORKS and deletes the oldest", async () => {
  const storage = fakeStorage();
  const works = createWorks(storage);
  for (let i = 0; i < MAX_WORKS + 2; i++) {
    const d = deckNamed(`N${i}`);
    works.schedule(() => d);
    await works.flush();
  }
  const list = await works.list();
  assert.equal(list.length, MAX_WORKS);
  assert.equal(list[0].title, `N${MAX_WORKS + 1}`);
  assert.equal(storage.data.has(workKey("deck-N0")), false);
  assert.equal(storage.data.has(workKey("deck-N1")), false);
  assert.equal(storage.data.has(workKey("deck-N2")), true);
});

test("works: accepts a storage.get that answers with the bare value", async () => {
  const storage = fakeStorage({ bare: true });
  const works = createWorks(storage);
  const deck = deckNamed("Bare");
  works.schedule(() => deck);
  await works.flush();
  assert.deepEqual((await works.list()).map((w) => w.title), ["Bare"]);
  assert.equal((await works.load(deck.id)).title, "Bare");
});

test("works: a failed save reports an error and later saves still run", async () => {
  const storage = fakeStorage();
  const real = storage.set;
  let fail = true;
  storage.set = async (args) => {
    if (fail) { fail = false; throw Object.assign(new Error("quota"), { code: "APP_ERR_QUOTA_EXCEEDED" }); }
    return real(args);
  };
  const statuses = [];
  const works = createWorks(storage, { onStatus: (s) => statuses.push(s) });
  const deck = deckNamed("Retry");
  works.schedule(() => deck);
  await works.flush();
  works.schedule(() => deck);
  await works.flush();
  assert.deepEqual(statuses, ["saving", "error", "saving", "saved"]);
  assert.deepEqual((await works.list()).map((w) => w.title), ["Retry"]);
});

test("works: without anna.storage everything is a no-op", async () => {
  const works = createWorks(null);
  assert.equal(works.available, false);
  works.schedule(() => deckNamed("X"));
  await works.flush();
  assert.deepEqual(await works.list(), []);
  assert.equal(await works.load("x"), null);
});
