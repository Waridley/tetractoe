import { describe, expect, it } from "vitest";
import { migrateLegacyLocalStorage, type LegacyKeyValueStorage } from "./legacy";

class MemoryStorage implements LegacyKeyValueStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe("legacy local storage", () => {
  it("copies old settings and notification flags to the new names", () => {
    const storage = new MemoryStorage();
    storage.setItem("tetralattice-settings", '{"theme":"dark"}');
    storage.setItem("tetralattice-decline-duration", "1440");
    storage.setItem("tetralattice-sent-remote-move", "1");
    storage.setItem("tetralattice-notification-prompt-handled", "1");

    migrateLegacyLocalStorage(storage);

    expect(storage.getItem("tetractoe-settings")).toBe('{"theme":"dark"}');
    expect(storage.getItem("tetractoe-decline-duration")).toBe("1440");
    expect(storage.getItem("tetractoe-sent-remote-move")).toBe("1");
    expect(storage.getItem("tetractoe-notification-prompt-handled")).toBe("1");
    expect(storage.getItem("tetralattice-settings")).toBeNull();
  });

  it("keeps values already stored under the new names", () => {
    const storage = new MemoryStorage();
    storage.setItem("tetractoe-settings", '{"theme":"contrast"}');
    storage.setItem("tetralattice-settings", '{"theme":"dark"}');

    migrateLegacyLocalStorage(storage);

    expect(storage.getItem("tetractoe-settings")).toBe('{"theme":"contrast"}');
    expect(storage.getItem("tetralattice-settings")).toBe('{"theme":"dark"}');
  });
});
