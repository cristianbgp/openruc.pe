import { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import type { PadronRecord, SnapshotMetadata } from "../padron/types";
import { readSnapshotMetadata, validateSnapshotDatabase } from "./validate";

const PACKAGED_SNAPSHOT = "/app/data/padron.sqlite";
const VALIDATED_SNAPSHOT = "/app/.validated-padron.sqlite";

function isPackagedSnapshot(path: string): boolean {
  if (path !== PACKAGED_SNAPSHOT) return false;

  // Docker creates the hard link only after validation. An override or bind
  // mount at the default path must still reference that same file.
  try {
    const file = lstatSync(path, { bigint: true });
    const validated = lstatSync(VALIDATED_SNAPSHOT, { bigint: true });
    return (
      file.isFile() &&
      validated.isFile() &&
      file.uid === 0n &&
      (file.mode & 0o222n) === 0n &&
      file.dev === validated.dev &&
      file.ino === validated.ino
    );
  } catch {
    return false;
  }
}

export class SqlitePadronRepository {
  readonly #database: Database;
  readonly #lookup;
  readonly #snapshotMetadata: SnapshotMetadata;
  #ready = true;

  private constructor(path: string) {
    const packaged = isPackagedSnapshot(path);
    this.#database = new Database(path, { readonly: true, strict: true });
    try {
      this.#snapshotMetadata = packaged
        ? readSnapshotMetadata(this.#database)
        : validateSnapshotDatabase(this.#database);
      this.#lookup = this.#database.prepare<PadronRecord, [string]>(`
        SELECT ruc, nombre, estado, condicion, ubigeo, domicilio
        FROM ruc
        WHERE ruc = ?1
      `);
      if (packaged) this.#lookup.get("");
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  static open(path: string): SqlitePadronRepository {
    return new SqlitePadronRepository(path);
  }

  lookup(ruc: string): PadronRecord | null {
    this.#assertReady();
    return this.#lookup.get(ruc);
  }

  metadata(): SnapshotMetadata {
    this.#assertReady();
    return structuredClone(this.#snapshotMetadata);
  }

  isReady(): boolean {
    return this.#ready;
  }

  close(): void {
    if (!this.#ready) return;
    this.#ready = false;
    this.#lookup.finalize();
    this.#database.close();
  }

  #assertReady(): void {
    if (!this.#ready) throw new Error("Repository is closed");
  }
}
