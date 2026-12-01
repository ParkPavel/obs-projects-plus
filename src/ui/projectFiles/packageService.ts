import { TFile, TFolder, normalizePath, type Plugin } from "obsidian";
import { get } from "svelte/store";
import { settings } from "src/lib/stores/settings";
import { settingsFilePath } from "src/lib/settings/brokenBackup";
import { canonical } from "src/lib/settings/settingsVerify";
import { textDigest, projectFileError } from "src/lib/projectFiles/document";
import { binaryDigest, packageFilePath, PACKAGE_LIMITS, prepareProjectPackage, type PreparedProjectPackage } from "src/lib/projectFiles/package";
import { configuredCopyRoots, isProjectCopyPath, nextCopyPreferences, projectFilesRoot } from "src/lib/projectFiles/paths";
import { createProjectZip } from "src/lib/projectFiles/packageZip";
import { projectVaultStorage } from "src/lib/projectFiles/vaultStorage";
import { ensureProjectFolders } from "src/lib/projectFiles/storage";
import type { LatestProjectsPluginSettings } from "src/settings/settings";
import { inspectProjectPackage, type InspectedProjectPackage } from "src/lib/projectFiles/packageInspect";
import { PackageInspectionError, PackageSelectionError } from "src/lib/projectFiles/packagePolicy";
import { TooManyNotesError } from "src/lib/datasources/helpers";
import { stageProjectPackage, type StageReceipt } from "src/lib/projectFiles/packageStage";
import { stageVaultStorage } from "src/lib/projectFiles/stageVaultStorage";
import type { PackageFilePlan, VaultPathEntry } from "src/lib/projectFiles/packageFilePlan";
import { previewPackageConfigPaths, type PackageConfigPathPreview } from "src/lib/projectFiles/packageConfigPaths";
import { captureConfigPathChoices, type ConfigPathChoice } from "src/lib/projectFiles/packagePathBindings";
import { capturePackageScopeChoices, reviewPackageScopes, type PackageScopeChoice, type PackageScopeReview } from "src/lib/projectFiles/packageScopeChoices";
import type { ProjectCoreCheck } from "src/lib/projectFiles/projectCoreCheck";
import { checkPackageGraph } from "src/lib/projectFiles/packageGraphCheck";
import { isPendingImportPath } from "src/lib/projectFiles/pendingImportIsolation";
import type { InstallationPrimary } from "src/lib/projectFiles/packageInstallation";
import { installProjectPackage, resumeProjectInstallation, rollbackProjectInstallation, type ProjectInstallationPlan, type InstalledProjectConfiguration, type InstalledProjectPackage } from "src/lib/projectFiles/packageInstallation";
import { installationVaultStorage } from "src/lib/projectFiles/installationVaultStorage";
import { createProjectConfiguration, parseProjectConfiguration } from "src/lib/projectFiles/projectConfiguration";
import { previewPackageReferences } from "src/lib/projectFiles/packageRemap";
import type { NativeNoteInspection } from "src/lib/projectFiles/nativeNoteInspection";
import { prepareNativeNoteInspection, recoverNativeNoteInspection } from "src/lib/projectFiles/noteInspectionOperation";
import { previewPackageNoteLinks } from "src/lib/projectFiles/packageNoteLinks";
import { v4 as uuidv4 } from "uuid";
import { canonicalPackageProject } from "src/lib/projectFiles/packageCanonical";
import { preparePackageShare, type PreparedPackageShare } from "src/lib/projectFiles/packageShare";
import { namedProjectPath, packageArchivePath } from "src/lib/projectFiles/packageNaming";
import { packageNameKey } from "src/lib/projectFiles/packageManifest";
import { createDataSource } from "src/lib/datasources";
import { ObsidianFileSystem } from "src/lib/filesystem/obsidian/filesystem";
import type { PackageManifest } from "src/lib/projectFiles/package";

export interface PackageDestinationPreview extends PackageFilePlan { readonly inventoryRevision: string; readonly policy: string; readonly confirmation: string; readonly sourceFolders: readonly string[]; readonly configuration: PackageConfigPathPreview; readonly scopeReview: PackageScopeReview; readonly coreChecks: readonly { readonly projectId: string; readonly name: string; readonly check: ProjectCoreCheck }[] }

function localNoteLinks(cache: import("obsidian").CachedMetadata): string[] {
  return [...new Set([...(cache.links ?? []), ...(cache.embeds ?? []), ...(cache.frontmatterLinks ?? []), ...(cache.referenceLinks ?? [])]
    .map(item => item.link)
    .filter(link => link.length > 0 && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link)))].sort();
}

/** Metadata only, never query results. Stable ordering avoids unnecessary reconfirmation. */
function scopeInventoryStamp(loaded: readonly import("obsidian").TAbstractFile[]): string {
  if (loaded.length > 100000) throw projectFileError("file preview inventory too large");
  let characters = 0;
  const items = loaded.map(file => {
    if (!(file instanceof TFile) && !(file instanceof TFolder)) throw projectFileError("unknown vault entry");
    if (typeof file.path !== "string" || file.path.length > 4096 || (characters += file.path.length) > 16 * 1024 * 1024) throw projectFileError("file preview inventory too large");
    return file instanceof TFile ? { path: file.path, kind: "file", size: file.stat.size, mtime: file.stat.mtime } : { path: file.path, kind: "folder" };
  });
  items.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
  return JSON.stringify(items);
}

export class ProjectPackageService {
  private busy = false;
  private retired = false;
  private inspectionHash = "";
  private inspectedNotes = new Map<string, NativeNoteInspection>();
  constructor(private readonly host: Plugin, private readonly flush: () => Promise<void>, private readonly confirmed: () => string | null,
    private readonly alive: () => boolean, private readonly primary?: InstallationPrimary) {}

  dispose(): void { this.retired = true; }
  private check = () => { if (this.retired || !this.alive()) throw projectFileError("operation retired"); };
  private loadedFiles() {
    const vault = this.host.app.vault, root = typeof vault.getRoot === "function" ? vault.getRoot() : undefined;
    // Obsidian includes its root TFolder with path "/". It is host metadata,
    // not an absolute recipient path; omit only that exact object identity.
    return vault.getAllLoadedFiles().filter(file => file !== root);
  }
  private operationPrimary(): InstallationPrimary {
    const primary = this.primary;
    if (!primary) throw projectFileError("confirmed installation unavailable");
    return { read: async () => { this.check(); const value = await primary.read(); this.check(); return value; },
      ...(primary.pending ? { pending: (expected: import("src/lib/projectFiles/pendingImportIsolation").PendingProjectImport) => { this.check(); return primary.pending!(expected); } } : {}),
      commit: (expected, candidate) => { this.check(); return primary.commit(expected, candidate, () => !this.retired && this.alive()); } };
  }

  private async snapshot(): Promise<LatestProjectsPluginSettings> {
    this.check(); await this.flush(); this.check();
    const path = settingsFilePath(this.host.manifest.dir);
    if (!path) throw projectFileError("settings unavailable");
    const raw: unknown = JSON.parse(await this.host.app.vault.adapter.read(path));
    this.check();
    const revision = canonical(raw);
    if (revision === null || revision !== this.confirmed() || revision !== canonical(get(settings))) {
      throw new PackageSelectionError("settings-unconfirmed", "settings not confirmed on disk");
    }
    return JSON.parse(JSON.stringify(raw)) as LatestProjectsPluginSettings;
  }

  eligible(path: string): boolean {
    try { packageFilePath(path, this.host.app.vault.configDir); }
    catch { return false; }
    return !isPendingImportPath(path) && !isProjectCopyPath(path, configuredCopyRoots(get(settings).preferences.projectFiles)) && !/\.zip$/i.test(path);
  }

  /** Read-only entry point: no primary flush/save, folders, extraction or config application. */
  async inspect(path: string): Promise<InspectedProjectPackage> {
    if (this.busy) throw projectFileError("package operation busy");
    this.busy = true;
    try { return await this.readPackage(path); } finally { this.busy = false; }
  }

  suggestDestination(name: string): string {
    const vault = this.host.app.vault;
    const occupied = new Set(this.loadedFiles().map(file => packageNameKey(file.path)));
    for (let ordinal = 1; ordinal <= 1000; ordinal++) {
      const path = namedProjectPath("Project imports", name, ordinal === 1 ? "" : ` (${ordinal})`, vault.configDir);
      if (!occupied.has(packageNameKey(path))) return path;
    }
    throw projectFileError("no free import folder");
  }

  /** Fresh integrity check and placement preview only: never flushes settings or creates folders. */
  async previewFiles(path: string, expectedHash: string, destination: string, inputChoices: readonly ConfigPathChoice[] = [], inputScopes: readonly PackageScopeChoice[] = [], wizard = false): Promise<PackageDestinationPreview> {
    if (this.busy) throw projectFileError("package operation busy");
    const choices = captureConfigPathChoices(inputChoices);
    const scopes = capturePackageScopeChoices(inputScopes);
    this.busy = true;
    try {
      const inspected = await this.readPackage(path);
      if (inspected.archiveHash !== expectedHash) throw projectFileError("archive preview is stale");
      this.check();
      const loaded = this.loadedFiles();
      if (loaded.length > 100000) throw projectFileError("file preview inventory too large");
      const inventory: VaultPathEntry[] = loaded.map(file => {
        if (!(file instanceof TFile) && !(file instanceof TFolder)) throw projectFileError("unknown vault entry");
        return { path: file.path, kind: file instanceof TFile ? "file" : "folder" };
      });
      const state = get(settings);
      const roots = configuredCopyRoots(state.preferences.projectFiles);
      const imported = inspected.documents.map(document => canonicalPackageProject(document.project));
      const emptySources = new Set<string>();
      const sourceFolders: string[] = [];
      if (wizard) {
        const root = projectFilesRoot(destination, this.host.app.vault.configDir);
        const occupied = inventory.map(item => packageNameKey(item.path));
        for (const project of imported) {
          for (const source of [project.dataSource, ...(Array.isArray(project.additionalSources) ? project.additionalSources : [])]) {
            const folder = source?.kind === "folder" ? source.config : source?.kind === "native-query" && source.config?.from?.kind === "folder" ? source.config.from : undefined;
            if (!folder || typeof folder.path !== "string") continue;
            const relative = folder.path === "/" ? "" : folder.path;
            if (emptySources.has(relative)) continue;
            if (inspected.manifest.files.some(file => file.sourcePath && (!relative || file.sourcePath.startsWith(relative + "/")))) continue;
            const target = relative ? `${root}/${relative}` : root;
            const key = packageNameKey(target);
            if (occupied.some(path => path === key || path.startsWith(key + "/"))) continue;
            emptySources.add(relative);
            sourceFolders.push(target);
          }
        }
      }
      const graph = checkPackageGraph(imported);
      const coreChecks = graph.coreChecks;
      const pathConfiguration = previewPackageConfigPaths(imported, inspected.manifest, destination, inventory, this.host.app.vault.configDir, roots, choices.filter(choice => choice.location[0] !== "packageFiles"), [...emptySources], wizard);
      const noteLinks = previewPackageNoteLinks(pathConfiguration, inspected.manifest, this.inspectionHash === inspected.archiveHash ? this.inspectedNotes : new Map(), choices.filter(choice => choice.location[0] === "packageFiles"), inventory, this.host.app.vault.configDir, roots);
      const issues = [...pathConfiguration.issues];
      for (const item of coreChecks) for (const issue of item.check.issues) if (issue.code !== "section-unchecked") {
        if (issues.length >= PACKAGE_LIMITS.dependencies) throw projectFileError("too many configuration diagnostics");
        issues.push(Object.freeze({ projectId: item.projectId, location: issue.location, code: issue.code === "unknown-field" || issue.code === "unknown-kind" ? "schema-unsupported" : "schema-invalid" }));
      }
      for (const issue of graph.issues) {
        if (issues.length >= PACKAGE_LIMITS.dependencies) throw projectFileError("too many configuration diagnostics");
        issues.push(Object.freeze({ projectId: issue.projectId, location: issue.location, code: issue.code === "unsupported-config" || issue.code === "unsupported-context" ? "schema-unsupported" : "schema-invalid" }));
      }
      const configuration = Object.freeze({ ...pathConfiguration, choices, issues: Object.freeze([...issues, ...noteLinks.issues]), bindings: Object.freeze([...pathConfiguration.bindings, ...noteLinks.bindings]), changes: Object.freeze([...pathConfiguration.changes, ...noteLinks.changes]) });
      const stamp = scopeInventoryStamp(loaded), policy = JSON.stringify([this.host.app.vault.configDir, roots]);
      const inventoryRevision = await textDigest(stamp); this.check();
      const basis = await textDigest(JSON.stringify({ archiveHash: inspected.archiveHash, destination, inventoryRevision, policy, choices })); this.check();
      let scopeReview = await reviewPackageScopes(configuration, basis, scopes, this.check);
      const chosenFolders = new Set(configuration.bindings.filter(binding => binding.kind === "folder" && binding.target !== undefined).map(binding => binding.target));
      const finalFolders = sourceFolders.filter(folder => chosenFolders.has(folder));
      const automatic = scopeReview.rows.filter(row => wizard && row.status === "pending" && row.existingCandidates === 0 &&
        (row.kind === "folder" && configuration.bindings.some(binding => binding.projectId === row.projectId && binding.purpose === "source-folder" &&
          binding.origin === "planned" && binding.target === row.value && binding.location.length === row.location.length + 1 &&
          row.location.every((key, index) => key === binding.location[index])) ||
          row.kind === "tag" && row.projectId === inspected.manifest.rootProjectId && row.importFolder !== undefined));
      if (automatic.length && !configuration.files.conflicts.length) {
        scopeReview = await reviewPackageScopes(configuration, basis, [...scopes, ...automatic.map(row => ({ projectId: row.projectId, location: row.location, revision: row.revision, mode: "keep-rule" as const }))], this.check);
      }
      const confirmation = await textDigest(JSON.stringify([basis, canonical(state), scopeReview.choices, configuration.files.configurations, finalFolders, configuration.changes]));
      if (scopeInventoryStamp(this.loadedFiles()) !== stamp || JSON.stringify([this.host.app.vault.configDir, configuredCopyRoots(get(settings).preferences.projectFiles)]) !== policy || wizard && get(settings) !== state) throw projectFileError("source scope preview changed");
      this.check(); return Object.freeze({ ...configuration.files, notesNeedInspection: noteLinks.issues.length > 0, inventoryRevision, policy, confirmation, sourceFolders: Object.freeze(finalFolders), configuration: Object.freeze({ ...configuration, issues: scopeReview.issues }), scopeReview, coreChecks });
    } finally { this.busy = false; }
  }

  private async readPackage(path: string): Promise<InspectedProjectPackage> {
    this.check(); packageFilePath(path, this.host.app.vault.configDir);
    const file = this.host.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw projectFileError("archive missing");
    if (file.stat.size > PACKAGE_LIMITS.archiveBytes) throw new PackageInspectionError("size-limit");
    const before = { ...file.stat };
    const bytes = new Uint8Array(await this.host.app.vault.readBinary(file));
    this.check();
    if (this.host.app.vault.getAbstractFileByPath(path) !== file || before.size !== file.stat.size || before.mtime !== file.stat.mtime || bytes.length !== before.size) throw projectFileError("archive changed during capture");
    return inspectProjectPackage(bytes, this.host.app.vault.configDir, this.check);
  }

  async stage(path: string, expectedHash: string, expectedRoot: string): Promise<StageReceipt> {
    if (this.busy) throw projectFileError("package operation busy");
    this.busy = true;
    try {
      // Re-read the original ZIP: displayed mutable objects are not write authority.
      const inspected = await this.readPackage(path);
      if (inspected.archiveHash !== expectedHash) throw projectFileError("archive preview is stale");
      const root = projectFilesRoot(expectedRoot, this.host.app.vault.configDir);
      const current = get(settings);
      if (this.confirmed() !== null && !current.preferences.projectFiles) {
        // A known fresh or resolved/defaulted base may have no dirty settings
        // for the primed writer to flush yet. Queue the explicit first binding
        // through that ordinary checked writer, never through a direct save.
        // Unknown/corrupt bases do not authorize this initialization.
        if (root !== "Projects Plus") throw projectFileError("staging destination changed");
        this.check();
        settings.updatePreferences({ ...current.preferences, projectFiles: nextCopyPreferences(undefined, root, false, this.host.app.vault.configDir) });
      }
      let value = await this.snapshot();
      if ((value.preferences.projectFiles?.root ?? "Projects Plus") !== root) throw projectFileError("staging destination changed");
      if (!value.preferences.projectFiles) {
        const expected = canonical(value);
        this.check();
        if (canonical(get(settings)) !== expected || this.confirmed() !== expected) throw projectFileError("settings changed before staging");
        // The explicit first staging action binds its visible namespace so live
        // data sources exclude reserved entries before Vault events arrive.
        settings.updatePreferences({ ...value.preferences, projectFiles: nextCopyPreferences(undefined, root, false, this.host.app.vault.configDir) });
        value = await this.snapshot();
      }
      if (value.preferences.projectFiles?.root !== root) throw projectFileError("staging destination changed");
      const expected = canonical(value);
      const check = () => {
        this.check();
        if (canonical(get(settings)) !== expected || this.confirmed() !== expected) throw projectFileError("settings changed during staging");
      };
      const receipt = await stageProjectPackage(stageVaultStorage(this.host.app.vault, check), root, inspected, this.host.app.vault.configDir, check);
      const notes = typeof this.host.app.metadataCache?.on === "function" && this.primary
        ? await prepareNativeNoteInspection(this.host.app, installationVaultStorage(this.host.app.vault, this.check), this.operationPrimary(), path, inspected, this.check)
        : new Map<string, NativeNoteInspection>();
      this.inspectedNotes = notes; this.inspectionHash = inspected.archiveHash;
      check(); return receipt;
    } finally { this.busy = false; }
  }

  /** Rechecks displayed intent, compiles private output, then runs the durable installer. */
  async install(path: string, expectedHash: string, destination: string, choices: readonly ConfigPathChoice[], scopes: readonly PackageScopeChoice[], confirmation?: string) {
    if (!this.primary) throw projectFileError("confirmed installation unavailable");
    const displayedState = get(settings);
    const preview = await this.previewFiles(path, expectedHash, destination, choices, scopes, confirmation !== undefined);
    if (confirmation !== undefined && preview.confirmation !== confirmation) throw projectFileError("installation preview changed");
    if (preview.conflicts.length || preview.configuration.issues.length || preview.scopeReview.rows.some(row => row.status !== "confirmed")) throw projectFileError("installation preview has unresolved decisions");
    this.busy = true;
    try {
      const current = await this.primary.read(); this.check();
      if (confirmation !== undefined && current !== displayedState) throw projectFileError("installation settings changed");
      if (current.preferences.projectFiles?.pendingImport) throw projectFileError("resume or roll back the pending installation first");
      const copyRoot = current.preferences.projectFiles?.root;
      if (!copyRoot) throw projectFileError("prepare the package before installation");
      const archive = await this.readPackage(path);
      if (archive.archiveHash !== expectedHash) throw projectFileError("archive changed before installation");
      const loaded = this.loadedFiles(), stamp = scopeInventoryStamp(loaded);
      if (await textDigest(stamp) !== preview.inventoryRevision || JSON.stringify([this.host.app.vault.configDir, configuredCopyRoots(current.preferences.projectFiles)]) !== preview.policy) throw projectFileError("installation source confirmation changed");
      const inventory: VaultPathEntry[] = loaded.map(file => ({ path: file.path, kind: file instanceof TFile ? "file" : "folder" }));
      const links = previewPackageNoteLinks(preview.configuration, archive.manifest, this.inspectedNotes, choices.filter(choice => choice.location[0] === "packageFiles"), inventory, this.host.app.vault.configDir, configuredCopyRoots(current.preferences.projectFiles));
      if (links.issues.length || this.inspectionHash !== expectedHash && preview.files.some(file => file.role === "note")) throw projectFileError("note inspection changed");
      const remapped = previewPackageReferences(preview.configuration.projects.map(item => item.project), current, () => uuidv4());
      if (remapped.issues.length) throw projectFileError("unresolved project references");
      const owner = uuidv4(), content = new Map<string, Uint8Array>();
      for (const file of preview.files) content.set(file.destination, links.content.get(file.destination) ?? new Uint8Array(archive.entries.get(file.entry)!));
      const projects: ProjectInstallationPlan['projects'] = [];
      for (const [index, item] of preview.configuration.projects.entries()) {
        const project = { ...remapped.projects[index]!, isDefault: false };
        const configurationPath = preview.configurations.find(file => file.projectId === item.project.id)!.destination;
        const text = await createProjectConfiguration(project, owner), document = parseProjectConfiguration(text);
        const configuration: InstalledProjectConfiguration = { projectId: project.id, path: configurationPath, owner, baseRevision: document.baseRevision, sha256: await textDigest(text) };
        content.set(configurationPath, new TextEncoder().encode(text));
        projects.push({ project, archived: item.archived, configuration });
      }
      const files = await Promise.all([...content].map(async ([filePath, bytes]) => ({ path: filePath, bytes: bytes.length, sha256: await binaryDigest(bytes) })));
      const plan: ProjectInstallationPlan = { format: "obs-projects-plus/installation", schemaVersion: 1, owner, archivePath: path, archiveHash: expectedHash, root: preview.root, copyRoot, projects, files, ...(preview.sourceFolders.length ? { sourceFolders: preview.sourceFolders } : {}) };
      this.check();
      if (scopeInventoryStamp(this.loadedFiles()) !== stamp || canonical(await this.primary.read()) !== canonical(current)) throw projectFileError("installation preview changed");
      const receipt = await installProjectPackage(installationVaultStorage(this.host.app.vault, this.check), this.operationPrimary(), plan, content, this.host.app.vault.configDir, this.check);
      const rootIndex = preview.configuration.projects.findIndex(item => item.project.id === archive.manifest.rootProjectId);
      const rootProject = projects[rootIndex];
      return { ...receipt, openProjectId: rootProject && !rootProject.archived ? rootProject.project.id : undefined };
    } finally { this.busy = false; }
  }

  async recover(mode: "resume" | "rollback", expectedId: string) {
    if (this.busy || !this.primary) throw projectFileError("installation recovery unavailable");
    this.busy = true;
    try {
      const storage = installationVaultStorage(this.host.app.vault, this.check);
      const current = await this.primary.read(); this.check();
      if (current.preferences.projectFiles?.pendingImport?.id !== expectedId) throw projectFileError("recovery intent changed");
      if (current.preferences.projectFiles.pendingImport.phase === "note-inspection") return await recoverNativeNoteInspection(this.host.app, storage, this.operationPrimary(), this.check);
      return mode === "resume" ? await resumeProjectInstallation(storage, this.operationPrimary(), this.host.app.vault.configDir, this.check)
        : await rollbackProjectInstallation(storage, this.operationPrimary(), this.host.app.vault.configDir, this.check);
    } finally { this.busy = false; }
  }

  /** Prepare bytes before a user clicks Share, retaining the browser's gesture at the actual call. */
  async prepareShare(path: string, expectedHash: string): Promise<PreparedPackageShare> {
    if (this.busy) throw projectFileError("package operation busy");
    this.busy = true;
    try {
      this.check(); packageFilePath(path, this.host.app.vault.configDir);
      const file = this.host.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.stat.size > PACKAGE_LIMITS.archiveBytes) throw projectFileError("saved archive unavailable");
      const before = { ...file.stat }, bytes = new Uint8Array(await this.host.app.vault.readBinary(file));
      this.check();
      if (this.host.app.vault.getAbstractFileByPath(path) !== file || file.stat.mtime !== before.mtime || file.stat.size !== before.size || bytes.length !== before.size || await binaryDigest(bytes) !== expectedHash) throw projectFileError("saved archive changed");
      this.check(); return preparePackageShare(bytes, path.split("/").at(-1)!);
    } finally { this.busy = false; }
  }

  /** Optional, explicit post-success cleanup through Obsidian's configured trash, never permanent deletion. */
  async trashSource(path: string, receipt: InstalledProjectPackage): Promise<void> {
    if (this.busy || !this.primary || !/\.zip$/i.test(path)) throw projectFileError("archive cleanup unavailable");
    this.busy = true;
    try {
      const value = await this.primary.read(); this.check();
      if (!value.preferences.projectFiles?.installations?.some(item => item.id === receipt.id && item.archiveHash === receipt.archiveHash)) throw projectFileError("installation is not confirmed");
      const file = this.host.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw projectFileError("archive missing");
      const stat = { ...file.stat }, inspected = await this.readPackage(path); this.check();
      if (inspected.archiveHash !== receipt.archiveHash || this.host.app.vault.getAbstractFileByPath(path) !== file || file.stat.size !== stat.size || file.stat.mtime !== stat.mtime) throw projectFileError("archive changed before cleanup");
      await this.host.app.fileManager.trashFile(file); this.check();
    } finally { this.busy = false; }
  }

  private async projectFiles(value: LatestProjectsPluginSettings, projectId: string, includeAttachments: boolean): Promise<string[]> {
    const project = [...value.projects, ...value.archives].find(item => item.id === projectId);
    if (!project) throw projectFileError("package project missing");
    const app = this.host.app;
    const sources = [project.dataSource, ...(project.additionalSources ?? []).filter(source => source.kind !== "derived")];
    if (sources.some(source => source.kind !== "folder" && source.kind !== "tag" && source.kind !== "native-query")) throw projectFileError("unproven project file membership");
    const tagFolders = sources.flatMap(source => source.kind === "tag" ? [source.config.folder] :
      source.kind === "native-query" && source.config.from.kind === "tag" ? [source.config.from.folder] : []).map(folder => folder ? normalizePath(folder) : "");
    const inTagScope = (path: string) => tagFolders.some(folder => !folder || folder === "/" || path.startsWith(folder + "/"));
    const excluded = new Set(project.excludedNotes);
    if (tagFolders.length && app.vault.getMarkdownFiles().some(file => inTagScope(file.path) && !excluded.has(file.path) && this.eligible(file.path) && !app.metadataCache.getFileCache(file))) {
      throw new PackageSelectionError("indexing", "project note metadata unavailable");
    }
    const paths = new Set<string>();
    const add = (path: string) => {
      if (!this.eligible(path) || !(app.vault.getAbstractFileByPath(path) instanceof TFile)) throw new PackageSelectionError("file-unavailable", "a project file is unavailable for export");
      paths.add(path);
      if (paths.size >= PACKAGE_LIMITS.files) throw new PackageSelectionError("limit", "too many package files");
    };
    const fileSystem = new ObsidianFileSystem(app);
    for (const dataSource of sources) {
      this.check();
      const resolved = createDataSource({ ...project, dataSource }, { fileSystem, preferences: value.preferences, dataviewApi: undefined });
      if (resolved.kind !== "ok") throw projectFileError("project source unavailable");
      const frame = await resolved.source.queryAll().catch((error: unknown) => {
        if (error instanceof TooManyNotesError) throw new PackageSelectionError("limit", error.message);
        throw error;
      });
      this.check();
      if (frame.errors?.length) throw new PackageSelectionError("file-unavailable", "project contains unreadable notes");
      for (const record of frame.records) add(record.id);
    }
    for (const template of project.templates) add(template);
    if (!includeAttachments) return [...paths].sort();
    for (const path of [...paths]) {
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.extension !== "md") continue;
      const cache = app.metadataCache.getFileCache(file);
      if (!cache) throw new PackageSelectionError("indexing", "project note metadata unavailable");
      for (const link of localNoteLinks(cache)) {
        const target = app.metadataCache.getFirstLinkpathDest(link.split("#", 1)[0]!, path);
        if (target && target.extension !== "md") add(target.path);
      }
    }
    return [...paths].sort();
  }

  async prepare(projectId: string, paths: readonly string[], automaticSelection?: { readonly attachments: boolean }): Promise<PreparedProjectPackage> {
    if (this.busy) throw projectFileError("package operation busy");
    const requested = [...paths];
    const includeAttachments = automaticSelection?.attachments;
    this.busy = true;
    try {
      const value = await this.snapshot();
      const startingInventory = includeAttachments === undefined ? undefined : scopeInventoryStamp(this.loadedFiles());
      const automatic = includeAttachments === undefined ? [] : await this.projectFiles(value, projectId, includeAttachments);
      const selection = [...new Set([...automatic, ...requested])];
      const selected = new Set(selection), links: NonNullable<PackageManifest["links"]> = [];
      const result = await prepareProjectPackage(value, projectId, selection, async path => {
        this.check();
        if (!this.eligible(path)) throw projectFileError("file excluded from package");
        const file = this.host.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new PackageSelectionError("file-unavailable", "file missing");
        if (file.stat.size > PACKAGE_LIMITS.fileBytes) throw new PackageSelectionError("limit", "file too large");
        const before = { ...file.stat };
        const bytes = new Uint8Array(await this.host.app.vault.readBinary(file));
        this.check();
        if (this.host.app.vault.getAbstractFileByPath(path) !== file || before.size !== file.stat.size || before.mtime !== file.stat.mtime || bytes.length !== before.size) throw projectFileError("file changed during capture");
        const metadata = this.host.app.metadataCache;
        const cache = /\.md$/i.test(path) ? metadata?.getFileCache?.(file) : undefined;
        if (cache) for (const link of localNoteLinks(cache)) {
          const target = metadata.getFirstLinkpathDest(link.split("#", 1)[0]!, path);
          if (target && selected.has(target.path) && link.length <= 1024) {
            if (links.length >= PACKAGE_LIMITS.dependencies) throw new PackageSelectionError("limit", "too many package links");
            links.push({ note: path, link, target: target.path });
          }
        }
        return bytes;
      }, this.host.app.vault.configDir, undefined, links);
      const current = await this.snapshot();
      if (await textDigest(JSON.stringify(current)) !== result.settingsRevision) throw projectFileError("settings changed during package preview");
      if (startingInventory !== undefined && scopeInventoryStamp(this.loadedFiles()) !== startingInventory) throw projectFileError("project files changed during selection");
      return result;
    } finally { this.busy = false; }
  }

  async save(prepared: PreparedProjectPackage): Promise<{ path: string; bytes: number; sha256: string }> {
    if (this.busy) throw projectFileError("package operation busy");
    this.busy = true;
    try {
      const value = await this.snapshot();
      if (await textDigest(JSON.stringify(value)) !== prepared.settingsRevision) throw projectFileError("package preview is stale");
      const input = value.preferences.projectFiles?.root ?? "Projects Plus";
      const root = projectFilesRoot(input, this.host.app.vault.configDir);
      const zip = await createProjectZip(prepared, this.check);
      const hash = await binaryDigest(zip);
      // Reconfirm after encoding; a changed configuration requires a new preview.
      if (await textDigest(JSON.stringify(await this.snapshot())) !== prepared.settingsRevision) throw projectFileError("package preview is stale");
      const folder = root + "/Packages";
      await ensureProjectFolders(projectVaultStorage(this.host.app.vault, () => !this.retired && this.alive()), folder);
      this.check();
      const name = prepared.manifest.projects.find(project => project.id === prepared.manifest.rootProjectId)?.name;
      if (name === undefined) throw projectFileError("package root project missing");
      const loaded = this.loadedFiles(); scopeInventoryStamp(loaded);
      const occupied = new Map<string, string[]>();
      for (const item of loaded) {
        const key = packageNameKey(item.path), paths = occupied.get(key) ?? [];
        paths.push(item.path); occupied.set(key, paths);
      }
      const latest = await this.snapshot();
      if (await textDigest(JSON.stringify(latest)) !== prepared.settingsRevision) throw projectFileError("package preview is stale");
      // The final asynchronous preparation is complete. Keep this synchronous
      // guard adjacent to the host write; a UI/confirmed update during mkdir or
      // digest must not authorize writing into the previous destination.
      const expected = canonical(value);
      const checkCurrent = () => {
        this.check();
        if (canonical(get(settings)) !== expected || this.confirmed() !== expected) throw projectFileError("package preview is stale");
      };
      const unaliased = (path: string) => {
        const current = this.loadedFiles(); scopeInventoryStamp(current);
        const key = packageNameKey(path);
        return current.every(item => packageNameKey(item.path) !== key || item.path === path);
      };
      checkCurrent();
      for (let ordinal = 1; ordinal <= 1000; ordinal++) {
        const path = packageArchivePath(folder, name, prepared.manifest.createdAt, ordinal, this.host.app.vault.configDir);
        const aliases = occupied.get(packageNameKey(path));
        if (aliases && (aliases.length !== 1 || aliases[0] !== path)) continue;
        let file = this.host.app.vault.getAbstractFileByPath(path);
        if (file) {
          if (!(file instanceof TFile) || file.stat.size !== zip.length) continue;
          const before = { ...file.stat }, bytes = new Uint8Array(await this.host.app.vault.readBinary(file));
          checkCurrent();
          if (this.host.app.vault.getAbstractFileByPath(path) !== file || file.stat.size !== before.size || file.stat.mtime !== before.mtime) throw projectFileError("existing archive changed during capture");
          if (await binaryDigest(bytes) !== hash) continue;
        } else {
          checkCurrent();
          // Encoding/reads yield to Vault events. Recheck portable aliases next
          // to creation, including collisions introduced since the inventory.
          if (!unaliased(path)) continue;
          file = await this.host.app.vault.createBinary(path, new Uint8Array(zip).buffer);
        }
        if (!(file instanceof TFile) || file.stat.size !== zip.length) throw projectFileError("package destination conflict");
        const before = { ...file.stat }, saved = new Uint8Array(await this.host.app.vault.readBinary(file));
        this.check();
        if (await binaryDigest(saved) !== hash || this.host.app.vault.getAbstractFileByPath(path) !== file || before.size !== file.stat.size || before.mtime !== file.stat.mtime) throw projectFileError("package read-back failed");
        checkCurrent();
        if (!unaliased(path)) throw projectFileError("archive destination became ambiguous");
        return { path, bytes: zip.length, sha256: hash };
      }
      throw projectFileError("too many archive name conflicts");
    } finally { this.busy = false; }
  }
}
