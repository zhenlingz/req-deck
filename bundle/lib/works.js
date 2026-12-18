// 作品自动保存：生成的 PPT 存进 Anna 给本 App 的私有存储（anna.storage，app scope）。
// 只存 Deck（页面内容、来源章节名）和一份作品索引，不存上传的文件和原文。
import { normalizeDeck } from "./deck/schema.js";

export const INDEX_KEY = "works/index";
export const workKey = (id) => `works/${id}`;
export const MAX_WORKS = 20;
const SAVE_DELAY = 1500;

/** storage.get may answer { value, exists } (dispatcher) or the bare value. Our values never have those keys. */
function unwrap(res) {
  if (res && typeof res === "object" && !Array.isArray(res) && ("value" in res || "exists" in res)) {
    return res.exists === false ? null : res.value ?? null;
  }
  return res ?? null;
}

const entryOf = (deck, savedAt) => ({
  id: deck.id,
  title: deck.title,
  audience: deck.audience,
  slides: deck.slides.length,
  savedAt,
});

const validEntry = (e) => e && typeof e.id === "string" && e.id && typeof e.title === "string";

/**
 * @param {object|null} storage  anna.storage (get/set/delete with { key, value })
 * @param {{ delay?: number, now?: () => string, onStatus?: (status: "saving"|"saved"|"error", detail?: any) => void }} opts
 */
export function createWorks(storage, { delay = SAVE_DELAY, now = () => new Date().toISOString(), onStatus = () => {} } = {}) {
  const available = typeof storage?.get === "function" && typeof storage?.set === "function";
  let queue = Promise.resolve();
  let index = null; // cached list, newest first
  let timer = 0;
  let pending = null; // () => deck | null

  /** Storage calls run one at a time, in order. */
  const serial = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  async function readIndex() {
    if (index) return index;
    const value = unwrap(await storage.get({ key: INDEX_KEY }));
    index = Array.isArray(value) ? value.filter(validEntry) : [];
    return index;
  }

  async function write(deck) {
    const entry = entryOf(deck, now());
    await storage.set({ key: workKey(deck.id), value: { v: 1, deck } });
    const list = [entry, ...(await readIndex()).filter((e) => e.id !== deck.id)];
    const dropped = list.splice(MAX_WORKS);
    await storage.set({ key: INDEX_KEY, value: list });
    index = list;
    for (const old of dropped) await storage.delete?.({ key: workKey(old.id) }).catch(() => {});
    return entry;
  }

  /** Save now whatever schedule() last asked for. */
  function flush() {
    clearTimeout(timer);
    const get = pending;
    pending = null;
    const deck = get?.();
    if (!available || !deck) return queue;
    const snapshot = JSON.parse(JSON.stringify(deck)); // what the user saw at this moment
    onStatus("saving");
    return serial(async () => {
      try {
        onStatus("saved", await write(snapshot));
      } catch (err) {
        console.warn("[req-deck] auto-save failed", err?.code || err?.message || err);
        onStatus("error", err);
      }
    });
  }

  return {
    available,

    /** Debounced: the latest getter wins; it runs when the timer fires. */
    schedule(getDeck) {
      if (!available) return;
      pending = getDeck;
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },

    flush,

    async list() {
      if (!available) return [];
      return serial(async () => [...(await readIndex())]);
    },

    /** @returns {Promise<object|null>} a normalized deck, or null if it is gone or unreadable */
    async load(id) {
      if (!available) return null;
      return serial(async () => {
        const value = unwrap(await storage.get({ key: workKey(id) }));
        if (!value?.deck || typeof value.deck !== "object") return null;
        const deck = normalizeDeck(value.deck);
        deck.id = id;
        return deck;
      });
    },

    async remove(id) {
      if (!available) return;
      return serial(async () => {
        await storage.delete?.({ key: workKey(id) });
        const list = (await readIndex()).filter((e) => e.id !== id);
        await storage.set({ key: INDEX_KEY, value: list });
        index = list;
      });
    },
  };
}
