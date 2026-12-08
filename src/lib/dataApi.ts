import dayjs from "dayjs";


import { get } from "svelte/store";
import { reserveAutomaticIds, automaticIdProject, reconcileAutomaticIds, isAutomaticIdField } from "src/lib/record/automaticIds";
import { queryProjectRecords } from "src/lib/datasources/queryProjectRecords";
import { getAPI, isPluginEnabled } from "src/lib/datasources/dataview/host";
import { app } from "src/lib/stores/obsidian";
import { v4 as uuidv4 } from "uuid";

import {
  DataFieldType,
  type DataField,
  type DataRecord,
  type DataValue,
  type Optional,
} from "./dataframe/dataframe";
import { nextUniqueProjectName, getNameFromPath, stripTagHash } from "./helpers";
import { decodeFrontMatter, encodeFrontMatter } from "./metadata";
import { i18n } from "./stores/i18n";
import { settings } from "./stores/settings";
import { interpolateTemplate } from "./templates/interpolate";

import { function as F, task as T, either as E, taskEither as TE } from "fp-ts";
import {
  DEFAULT_PROJECT,
  DEFAULT_VIEW,
  type ProjectDefinition,
} from "src/settings/settings";
import type { IFile, IFileSystem } from "./filesystem/filesystem";
import { normalizePath } from "obsidian";

/**
 * Result of a schema write that spans every note in a project (#144).
 * `written` counts notes actually rewritten; `failed` names the ones whose
 * write threw, with the error; `missing` names paths the file system could not
 * resolve at all.
 */
export type BulkFieldWriteOutcome = {
  readonly written: number;
  readonly failed: ReadonlyArray<{ readonly path: string; readonly error: Error }>;
  readonly missing: ReadonlyArray<string>;
};

/**
 * w4-p04 (audit F17) — what a batch of record writes did, note by note.
 * `written` reached the file; `unchanged` had nothing to write; `missing`
 * names records whose note no longer exists; `failed` names the writes that
 * threw. Every record lands in exactly one list. The batch used to resolve the
 * same whether a note was missing or not, and to reject on the first failure
 * while the others went on, so nobody could say which notes were written.
 */
export type RecordsWriteOutcome = {
  readonly written: ReadonlyArray<string>;
  readonly unchanged: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<{ readonly path: string; readonly error: Error }>;
};

/**
 * DataApi writes records to file.
 */
export class DataApi {
  constructor(readonly fileSystem: IFileSystem) {}

  /**
   * Returns false when the note the record points at no longer exists. #144
   * originally treated that as success — the caller kept an optimistic value in
   * the store for a file that could not receive it. Found by cross-model review.
   */
  async updateRecord(
    fields: DataField[],
    record: DataRecord,
    keys?: readonly string[]
  ): Promise<boolean> {
    const file = this.fileSystem.getFile(record.id);
    if (!file) return false;
    // An empty key list means nothing changed: no write, the note still exists.
    if (keys?.length === 0) return true;
    // Phase 3 / F6: prefer Obsidian's processFrontMatter (body-safe,
    // lock-protected) over the legacy read-modify-write path.
    const processed = await file.processFrontMatter((fm) =>
      applyRecordToFrontmatter(fm, fields, record, keys),
    );
    if (processed) return true;
    await this.updateFile(file, (data) =>
      doUpdateRecord(data, fields, record, keys),
    )();
    return true;
  }

  /**
   * `keys[i]` is the list of changed keys for `records[i]`; an entry (or the
   * whole array) left undefined writes that record whole.
   */
  async updateRecords(
    fields: DataField[],
    records: DataRecord[],
    keys?: ReadonlyArray<readonly string[] | undefined>
  ): Promise<RecordsWriteOutcome> {
    const written: string[] = [];
    const unchanged: string[] = [];
    const missing: string[] = [];
    const failed: Array<{ path: string; error: Error }> = [];
    // Each note is settled on its own: one failure neither stops the others
    // nor hides which of them were written.
    await Promise.all(
      records.map(async (record, index) => {
        const file = this.fileSystem.getFile(record.id);
        if (!file) return void missing.push(record.id);
        const recordKeys = keys?.[index];
        if (recordKeys?.length === 0) return void unchanged.push(record.id);
        try {
          const processed = await file.processFrontMatter((fm) =>
            applyRecordToFrontmatter(fm, fields, record, recordKeys),
          );
          if (!processed) {
            await this.updateFile(file, (data) =>
              doUpdateRecord(data, fields, record, recordKeys),
            )();
          }
          written.push(record.id);
        } catch (error) {
          failed.push({ path: record.id, error: E.toError(error) });
        }
      }),
    );
    return { written, unchanged, missing, failed };
  }

  /**
   * #144 — a schema write touches every note in the project, and `Promise.all`
   * rejects on the first failure while the rest keep running. The caller could
   * neither tell how many notes were changed nor which ones were not, so a
   * partial write was indistinguishable from a complete one. Every file is now
   * settled independently and the outcome is returned.
   */
  private async writeAcrossFiles(
    paths: string[],
    mutate: (data: string) => E.Either<Error, string>,
    mutateFrontmatter: (frontmatter: Record<string, unknown>) => void
  ): Promise<BulkFieldWriteOutcome> {
    const targets: IFile[] = [];
    const missing: string[] = [];
    for (const path of paths) {
      const file = this.fileSystem.getFile(path);
      if (file) targets.push(file);
      else missing.push(path);
    }

    const settled = await Promise.allSettled(
      // Catalogue audit C5: the frontmatter is changed in place when the file
      // offers it (body-safe, under Obsidian's lock), else by the old path.
      targets.map(async (file) => {
        if (await file.processFrontMatter(mutateFrontmatter)) return;
        await this.updateFile(file, mutate)();
      })
    );

    const failed = settled.flatMap((result, index) =>
      result.status === "rejected"
        ? [
            {
              path: targets[index]!.path,
              error: E.toError(result.reason),
            },
          ]
        : []
    );

    return { written: settled.length - failed.length, failed, missing };
  }

  async addField(
    paths: string[],
    field: DataField,
    value: Optional<DataValue>
  ): Promise<BulkFieldWriteOutcome> {
    return this.writeAcrossFiles(paths, (data) => doAddField(data, field, value), (fm) => {
      // An absent value removes the key, as encodeFrontMatter does.
      if (value === undefined) delete fm[field.name];
      else applyRecordToFrontmatter(fm, [field], { id: "", values: { [field.name]: value } });
    });
  }

  async renameField(
    paths: string[],
    from: string,
    to: string
  ): Promise<BulkFieldWriteOutcome> {
    return this.writeAcrossFiles(paths, (data) => doRenameField(data, from, to), (fm) => {
      const moved = fm[from];
      delete fm[from];
      if (moved === undefined) delete fm[to];
      else fm[to] = moved;
    });
  }

  async deleteField(paths: string[], name: string): Promise<BulkFieldWriteOutcome> {
    return this.writeAcrossFiles(paths, (data) => doDeleteField(data, name), (fm) => {
      delete fm[name];
    });
  }

  /**
   * Creates the note for a record. `body` is the text that goes under the
   * frontmatter: a copy passes the source's, so it is not created empty. When
   * it is given the template is not read, the body is the whole text.
   */
  async createNote(
    record: DataRecord,
    fields: DataField[],
    templatePath: string,
    body?: string,
    defaults?: Record<string, Optional<DataValue>>,
    onPrepared?: (record: DataRecord) => void,
    completeContent?: (content: string) => string,
  ): Promise<void> {
    // Every creation path, including the general create-note command, crosses
    // this boundary. A view may display only the reconciled record below.
    const projectId = automaticIdProject(record);
    if (projectId) {
      const currentSettings = get(settings), project = currentSettings.projects.find(item => item.id === projectId);
      if (!project) throw new Error("Cannot check automatic IDs: project source unavailable");
      const currentApp = get(app);
      const records = await queryProjectRecords(project, {
        fileSystem: this.fileSystem,
        preferences: currentSettings.preferences,
        dataviewApi: currentApp && isPluginEnabled(currentApp) ? getAPI(currentApp) : undefined,
      });
      record = reconcileAutomaticIds(record, records);
    }
    let content = body ?? "";

    if (templatePath && body === undefined) {
      const file = this.fileSystem.getFile(normalizePath(templatePath));
      if (file) {
        content = await file.read();
        content = interpolateTemplate(content, {
          title: () => getNameFromPath(record.id),
          date: (format) => dayjs().format(format || "YYYY-MM-DD"),
          time: (format) => dayjs().format(format || "HH:mm"),

        });
        if (record.values["tags"] && !isAutomaticIdField(record, "tags")) {
          const templateTags = F.pipe(
            content,
            decodeFrontMatter,
            E.map((frontmatter) => frontmatter["tags"]),
            E.fold(
              (): string[] => [],
              // A list of tags, or a single tag written as a string (which
              // used to be concatenated as text and split into characters).
              (right): string[] =>
                Array.isArray(right)
                  ? right.filter((tag): tag is string => typeof tag === "string")
                  : typeof right === "string"
                    ? [right]
                    : []
            )
          );
          const tagSet: Set<string> = new Set(
            templateTags.concat((record.values["tags"] ?? []) as string[])
          );
          record.values["tags"] = [...tagSet];
        }
      }
    }

    // Prepare the complete note before crossing the filesystem boundary.
    // Creating a body first and writing properties afterwards could leave an
    // incomplete file when the second write failed, blocking a safe retry.
    const prepared = doUpdateRecord(content, fields, record, undefined, defaults);
    if (E.isLeft(prepared)) throw prepared.left;
    const complete = completeContent ? completeContent(prepared.right) : prepared.right;
    onPrepared?.(record);
    await this.fileSystem.create(record.id, complete);
  }

  updateFile(
    file: IFile,
    cb: (data: string) => E.Either<Error, string>
  ): T.Task<void> {
    // Catalogue audit C5: `cb` runs on the contents the file holds when it is
    // written (IFile.process), not on an earlier read an edit may have passed.
    return F.pipe(
      TE.tryCatch(
        () =>
          file.process((data) =>
            E.getOrElse<Error, string>((err) => {
              throw err;
            })(cb(data))
          ),
        E.toError
      ),
      T.map(
        E.fold(
          (err) => {
            throw err;
          },
          () => {
            // new Notice("Updated file");
          }
        )
      )
    );
  }

  async deleteRecord(path: string) {
    const file = this.fileSystem.getFile(path);

    if (file) {
      await file.delete();
    }
  }
}

export function doUpdateRecord(
  data: string,
  fields: DataField[],
  record: DataRecord,
  keys?: readonly string[],
  defaults?: Record<string, Optional<DataValue>>,
): E.Either<Error, string> {
  // encodeFrontMatter lays the given entries over the note's own, so a key list
  // can hand it just the changed entries. Untouched keys are then neither
  // re-read from `values` nor re-formatted.
  const written = keys
    ? Object.fromEntries(
        Object.entries(record.values).filter(([key]) => keys.includes(key))
      )
    : record.values;
  return F.pipe(
    data,
    decodeFrontMatter,
    E.map((frontmatter) => {
      return Object.fromEntries(
        Object.entries(keys ? written : { ...defaults, ...frontmatter, ...written })
          .map(([key, value]) => [key, encodeRecordValue(value, fields.find(field => field.name === key))] as const)
          .filter(
            (entry) =>
              !fields.find((field) => field.name === entry[0] && field.derived)
          )
      );
    }),
    E.chain((updated) =>
      encodeFrontMatter(data, updated, getDefaultStringType())
    )
  );
}

/**
 * Mutate an Obsidian-frontmatter object in place so it reflects the given
 * record's values, using the same field-level rules as `doUpdateRecord`
 * (date formatting, derived-field exclusion). Intended for use inside
 * `app.fileManager.processFrontMatter` callbacks — closes F6. With `keys`,
 * only those keys are written; every other frontmatter key keeps its bytes.
 */
export function applyRecordToFrontmatter(
  frontmatter: Record<string, unknown>,
  fields: DataField[],
  record: DataRecord,
  keys?: readonly string[],
): void {
  for (const [key, value] of Object.entries(record.values)) {
    // A key list narrows the write to what changed. A listed key that is gone
    // from `values` writes nothing, as an absent key never did.
    if (keys && !keys.includes(key)) continue;
    const field = fields.find((f) => f.name === key);
    if (field?.derived) continue;

    frontmatter[key] = encodeRecordValue(value, field);
  }
}

/** Repeated members use exactly the same local date/time policy as scalars. */
function encodeRecordValue(value: unknown, field?: DataField): unknown {
  if (Array.isArray(value)) return value.map(item => encodeRecordValue(item, field));
  if (!(value instanceof Date)) return value;
  const withTime = field?.type === DataFieldType.Date && (field.typeConfig?.time ||
    value.getHours() || value.getMinutes() || value.getSeconds() || value.getMilliseconds());
  return dayjs(value).format(withTime ? "YYYY-MM-DDTHH:mm" : "YYYY-MM-DD");
}

export function doAddField(
  data: string,
  field: DataField,
  value: Optional<DataValue>
): E.Either<Error, string> {
  return F.pipe(
    data,
    decodeFrontMatter,
    E.map((frontmatter) => ({
      ...frontmatter,
      [field.name]: value,
    })),
    E.chain((frontmatter) =>
      encodeFrontMatter(data, frontmatter, getDefaultStringType())
    )
  );
}

export function doDeleteField(data: string, field: string) {
  return F.pipe(
    data,
    decodeFrontMatter,
    E.map((frontmatter) => ({
      ...frontmatter,
      [field]: undefined,
    })),
    E.chain((frontmatter) =>
      encodeFrontMatter(data, frontmatter, getDefaultStringType())
    )
  );
}

export function doRenameField(
  data: string,
  from: string,
  to: string
): E.Either<Error, string> {
  // Renaming to its own name is no change; the spread below would set the key
  // and then clear it, deleting the property (C5 review).
  if (from === to) return E.right(data);
  return F.pipe(
    data,
    decodeFrontMatter,
    E.map((frontmatter) => ({
      ...frontmatter,
      [to]: frontmatter[from],
      [from]: undefined,
    })),
    E.chain((frontmatter) =>
      encodeFrontMatter(data, frontmatter, getDefaultStringType())
    )
  );
}

export function createProject(): ProjectDefinition {
  return Object.assign({}, DEFAULT_PROJECT, {
    id: uuidv4(),
    name: nextUniqueProjectName(
      get(settings).projects,
      get(i18n).t("modals.project.create.untitled")
    ),
    views: [
      Object.assign({}, DEFAULT_VIEW, {
        id: uuidv4(),
        name: get(i18n).t("views.dashboard.name"),
        type: "dashboard",
      }),
    ],
  });
}

export function createDataRecord(
  name: string,
  project: ProjectDefinition,
  values?: Record<string, Optional<DataValue>>
): DataRecord {
  let path = "";

  if (project.dataSource.kind === "folder") {
    path = project.dataSource.config.path;
  } else if (project.dataSource.kind === "tag") {
    path = project.dataSource.config.folder ?? "";
  }

  if (
    project.dataSource.kind === "native-query" &&
    project.dataSource.config.from.kind === "folder"
  ) {
    path = project.dataSource.config.from.path;
  } else if (project.dataSource.kind === "native-query" && project.dataSource.config.from.kind === "tag") {
    path = project.dataSource.config.from.folder ?? "";
  }

  if (project.newNotesFolder) {
    path = project.newNotesFolder;
  }

  if (project.dataSource.kind == "tag") {
    values = {
      ...values,
      tags: [stripTagHash(project.dataSource.config.tag)],
    };
  }

  if (
    project.dataSource.kind === "native-query" &&
    project.dataSource.config.from.kind === "tag"
  ) {
    values = {
      ...values,
      tags: [stripTagHash(project.dataSource.config.from.tag)],
    };
  }

  return reserveAutomaticIds({
    id: normalizePath(path + "/" + name + ".md"),
    values: values ?? {},
  }, project);
}

function getDefaultStringType() {
  return get(settings).preferences?.frontmatter?.quoteStrings ?? "PLAIN";
}
