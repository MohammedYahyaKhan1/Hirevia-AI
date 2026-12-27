import { mkdir, readFile, readdir, unlink, writeFile, stat } from "node:fs/promises";
import path from "node:path";

const SAFE_KEY = /^[a-f0-9-]{16,80}$/i;

export function assertValidStorageKey(key) {
  if (typeof key !== "string" || !SAFE_KEY.test(key)) {
    throw Error("Invalid storage key.");
  }
}

export function localPrivateStorage(rootDir = process.env.DOCUMENT_STORAGE_DIR || path.resolve(".private-uploads")) {
  const root = path.resolve(rootDir);
  const distRoot = path.resolve("dist");
  if (root === distRoot || root.startsWith(distRoot + path.sep)) {
    throw Error("DOCUMENT_STORAGE_DIR must be outside dist/.");
  }

  function resolveKey(key) {
    assertValidStorageKey(key);
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) {
      throw Error("Storage key escapes root directory.");
    }
    return full;
  }

  return {
    root,
    async put(key, buffer) {
      const target = resolveKey(key);
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(target, buffer, { mode: 0o600, flag: "wx" });
    },
    async get(key) {
      const target = resolveKey(key);
      return readFile(target);
    },
    async remove(key) {
      const target = resolveKey(key);
      try {
        await unlink(target);
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    },
    async exists(key) {
      const target = resolveKey(key);
      try {
        await stat(target);
        return true;
      } catch (err) {
        if (err.code === "ENOENT") return false;
        throw err;
      }
    },
    async listKeys() {
      try {
        const entries = await readdir(root);
        return entries.filter((name) => SAFE_KEY.test(name));
      } catch (err) {
        if (err.code === "ENOENT") return [];
        throw err;
      }
    },
  };
}

export function memoryStorage() {
  const files = new Map();
  return {
    files,
    async put(key, buffer) {
      assertValidStorageKey(key);
      if (files.has(key)) throw Object.assign(Error("Exists"), { code: "EEXIST" });
      files.set(key, Buffer.from(buffer));
    },
    async get(key) {
      assertValidStorageKey(key);
      if (!files.has(key)) throw Object.assign(Error("Not found"), { code: "ENOENT" });
      return Buffer.from(files.get(key));
    },
    async remove(key) {
      assertValidStorageKey(key);
      files.delete(key);
    },
    async exists(key) {
      assertValidStorageKey(key);
      return files.has(key);
    },
    async listKeys() {
      return [...files.keys()];
    },
  };
}
