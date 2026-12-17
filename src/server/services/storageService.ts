import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { Storage, Bucket } from '@google-cloud/storage';
import { OAuth2Client } from 'google-auth-library';
import { PROJECT_ROOT, createDatabaseSnapshot, verifyAndRepairDatabase } from '../db/database';

EventEmitter.defaultMaxListeners = Math.max(EventEmitter.defaultMaxListeners, 25);

export const DEFAULT_GCS_BUCKET = 'livros-renovada-app-br';
export const DEFAULT_GCP_PROJECT_ID = 'renovada-app-br';

export interface IBookAssetStorage {
  savePdf(filename: string, buffer: Buffer): Promise<void>;
  saveCover(filename: string, buffer: Buffer): Promise<void>;
  getPdfBuffer(filename: string): Promise<Buffer | null>;
  getCoverBuffer(filename: string): Promise<Buffer | null>;
  deletePdf(filename: string): Promise<void>;
  deleteCover(filename: string): Promise<void>;
  ensureDefaultAssets(
    defaultPdfSource: string,
    defaultPdfFilename: string,
    defaultCoverSource: string,
    defaultCoverFilename: string
  ): Promise<void>;
}

export interface IDatabaseSnapshotStorage {
  restoreDatabaseSnapshot(targetLocalPath: string): Promise<boolean>;
  syncDatabaseSnapshot(sourceLocalPath: string, immediate?: boolean): Promise<void>;
  flushDatabaseSync?(sourceLocalPath: string): Promise<void>;
}

export interface StorageDetails {
  driver: 'gcs' | 'memory';
  bucketName: string;
  isHealthy: boolean;
  pdfCount?: number;
  coverCount?: number;
  hasDbSnapshot?: boolean;
  error?: string;
}

export interface IStorageService extends IBookAssetStorage, IDatabaseSnapshotStorage {
  isGcsEnabled(): boolean;
  getBucketName(): string;
  getStorageDetails(): Promise<StorageDetails>;
}

function createLocalGcloudOAuthClient(): OAuth2Client {
  const client = new OAuth2Client();
  const refreshToken = () => {
    const token = execFileSync('gcloud', ['auth', 'print-access-token'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    client.setCredentials({
      access_token: token,
      expiry_date: Date.now() + 45 * 60 * 1000,
    });
  };
  refreshToken();
  return client;
}

export class GcsStorageService implements IStorageService {
  private storage: Storage | null = null;
  private bucket: Bucket | null = null;
  private readonly bucketName: string;
  private dbSyncTimer: NodeJS.Timeout | null = null;
  private syncChain: Promise<void> = Promise.resolve();

  constructor(options?: { bucketName?: string }) {
    this.bucketName =
      options?.bucketName ||
      process.env.GCS_BUCKET ||
      DEFAULT_GCS_BUCKET;

    this.initGcsClient();
  }

  private initGcsClient(): void {
    try {
      const projectId =
        process.env.GCP_PROJECT_ID ||
        process.env.GCS_PROJECT_ID ||
        process.env.GOOGLE_CLOUD_PROJECT ||
        DEFAULT_GCP_PROJECT_ID;

      const keyBase64 = process.env.GCS_KEY_FILE_BASE64?.trim();
      const isCloudRun = Boolean(process.env.K_SERVICE);

      if (keyBase64) {
        const credentials = JSON.parse(
          Buffer.from(keyBase64, 'base64').toString('utf-8')
        );
        this.storage = new Storage({ projectId, credentials });
      } else if (isCloudRun || process.env.GOOGLE_APPLICATION_CREDENTIALS) {
        this.storage = new Storage({ projectId });
      } else {
        try {
          const cliAuth = createLocalGcloudOAuthClient();
          this.storage = new Storage({
            projectId,
            authClient: cliAuth as any,
          });
        } catch {
          this.storage = new Storage({ projectId });
        }
      }

      this.bucket = this.storage.bucket(this.bucketName);
    } catch (error) {
      console.error('Aviso ao inicializar cliente Google Cloud Storage:', error);
      this.storage = null;
      this.bucket = null;
    }
  }

  public isGcsEnabled(): boolean {
    return this.bucket !== null;
  }

  public getBucketName(): string {
    return this.bucketName;
  }

  public async savePdf(filename: string, buffer: Buffer): Promise<void> {
    if (!this.bucket) {
      throw new Error('GCS Bucket não está disponível para salvar PDF.');
    }
    const safeName = path.basename(filename);
    await this.bucket.file(`pdfs/${safeName}`).save(buffer, {
      resumable: false,
      contentType: 'application/pdf',
      metadata: {
        cacheControl: 'public, max-age=86400',
      },
    });
  }

  public async saveCover(filename: string, buffer: Buffer): Promise<void> {
    if (!this.bucket) {
      throw new Error('GCS Bucket não está disponível para salvar capa.');
    }
    const safeName = path.basename(filename);
    await this.bucket.file(`covers/${safeName}`).save(buffer, {
      resumable: false,
      contentType: 'image/png',
      metadata: {
        cacheControl: 'public, max-age=3600',
      },
    });
  }

  public async getPdfBuffer(filename: string): Promise<Buffer | null> {
    const safeName = path.basename(filename);

    if (this.bucket) {
      try {
        const file = this.bucket.file(`pdfs/${safeName}`);
        const [exists] = await file.exists();
        if (exists) {
          const [buffer] = await file.download();
          return buffer;
        }
      } catch (err) {
        console.warn(`Aviso ao ler PDF "${safeName}" do GCS:`, err);
      }
    }

    // Fallback to bundled public assets
    const publicAssetPath = path.join(
      PROJECT_ROOT,
      'public',
      'assets',
      'aistudio',
      safeName
    );
    if (fs.existsSync(publicAssetPath)) {
      return fsPromises.readFile(publicAssetPath);
    }

    return null;
  }

  public async getCoverBuffer(filename: string): Promise<Buffer | null> {
    const safeName = path.basename(filename);

    if (this.bucket) {
      try {
        const file = this.bucket.file(`covers/${safeName}`);
        const [exists] = await file.exists();
        if (exists) {
          const [buffer] = await file.download();
          return buffer;
        }
      } catch (err) {
        console.warn(`Aviso ao ler capa "${safeName}" do GCS:`, err);
      }
    }

    // Fallback to bundled default cover
    const publicCoverPath = path.join(
      PROJECT_ROOT,
      'public',
      'assets',
      'aistudio',
      'The_Cell_Church_Cover.png'
    );
    if (
      (safeName.includes('cell-church-larry-stockstill') ||
        safeName === 'The_Cell_Church_Cover.png') &&
      fs.existsSync(publicCoverPath)
    ) {
      return fsPromises.readFile(publicCoverPath);
    }

    return null;
  }

  public async deletePdf(filename: string): Promise<void> {
    if (!this.bucket) return;
    const safeName = path.basename(filename);
    try {
      await this.bucket.file(`pdfs/${safeName}`).delete({ ignoreNotFound: true });
    } catch (err) {
      console.warn(`Aviso ao excluir PDF "${safeName}" do GCS:`, err);
    }
  }

  public async deleteCover(filename: string): Promise<void> {
    if (!this.bucket) return;
    const safeName = path.basename(filename);
    try {
      await this.bucket.file(`covers/${safeName}`).delete({ ignoreNotFound: true });
    } catch (err) {
      console.warn(`Aviso ao excluir capa "${safeName}" do GCS:`, err);
    }
  }

  public async restoreDatabaseSnapshot(targetLocalPath: string): Promise<boolean> {
    if (!this.bucket) return false;

    const shouldRestore =
      !fs.existsSync(targetLocalPath) || process.env.FORCE_GCS_DB_RESTORE === 'true';
    if (!shouldRestore) {
      return false;
    }

    try {
      const remoteDbFile = this.bucket.file('db/library.sqlite');
      const [exists] = await remoteDbFile.exists();
      if (!exists) {
        return false;
      }

      const targetDir = path.dirname(targetLocalPath);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }

      const [buffer] = await remoteDbFile.download();
      await fsPromises.writeFile(targetLocalPath, buffer);
      console.log(
        `Banco de dados SQLite restaurado com sucesso de gs://${this.bucketName}/db/library.sqlite`
      );

      // Valida se o banco baixado está íntegro; se estiver com imagem corrompida, repara automaticamente
      verifyAndRepairDatabase(targetLocalPath);
      return true;
    } catch (err) {
      console.warn('Aviso ao restaurar banco SQLite do GCS:', err);
      return false;
    }
  }

  public async syncDatabaseSnapshot(sourceLocalPath: string, immediate = false): Promise<void> {
    if (!this.bucket) return;

    // Salvaguarda crítica: nunca sincronizar banco de testes ou ambiente local sem opt-in explícito
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      return;
    }
    const isCloudRun = Boolean(process.env.K_SERVICE);
    if (!isCloudRun && process.env.ALLOW_LOCAL_GCS_WRITE !== 'true') {
      console.warn(
        '[Storage] Sincronização de library.sqlite para o GCS bloqueada em ambiente local (defina ALLOW_LOCAL_GCS_WRITE=true para permitir).'
      );
      return;
    }

    if (this.dbSyncTimer) {
      clearTimeout(this.dbSyncTimer);
      this.dbSyncTimer = null;
    }

    const performSync = async () => {
      const tempSnapshotPath = path.join(
        os.tmpdir(),
        `snapshot_${Date.now()}_${Math.random().toString(36).slice(2)}.sqlite`
      );

      try {
        if (!this.bucket) return;

        // Cria snapshot atômico via VACUUM INTO para evitar páginas corrompidas e leituras concorrentes parciais
        const createdSafeSnapshot = createDatabaseSnapshot(tempSnapshotPath);
        const snapshotFile =
          createdSafeSnapshot && fs.existsSync(tempSnapshotPath)
            ? tempSnapshotPath
            : sourceLocalPath;

        if (!fs.existsSync(snapshotFile) || !this.bucket) return;

        const buffer = await fsPromises.readFile(snapshotFile);
        await this.bucket.file('db/library.sqlite').save(buffer, {
          resumable: false,
          contentType: 'application/x-sqlite3',
        });
        console.log(
          `[Storage] Snapshot library.sqlite persistido com sucesso no GCS (${buffer.length} bytes).`
        );
      } catch (err) {
        console.warn('Aviso ao sincronizar library.sqlite para o GCS:', err);
      } finally {
        if (fs.existsSync(tempSnapshotPath)) {
          try {
            await fsPromises.unlink(tempSnapshotPath);
          } catch {
            // ignore
          }
        }
      }
    };

    if (immediate) {
      this.syncChain = this.syncChain.then(performSync, performSync);
      return this.syncChain;
    }

    this.dbSyncTimer = setTimeout(() => {
      this.dbSyncTimer = null;
      this.syncChain = this.syncChain.then(performSync, performSync);
    }, 500);
  }

  public async flushDatabaseSync(sourceLocalPath: string): Promise<void> {
    return this.syncDatabaseSnapshot(sourceLocalPath, true);
  }

  public async ensureDefaultAssets(
    defaultPdfSource: string,
    defaultPdfFilename: string,
    defaultCoverSource: string,
    defaultCoverFilename: string
  ): Promise<void> {
    if (!this.bucket) return;

    try {
      if (fs.existsSync(defaultPdfSource)) {
        const pdfFile = this.bucket.file(`pdfs/${defaultPdfFilename}`);
        const [pdfExists] = await pdfFile.exists();
        if (!pdfExists) {
          const buf = await fsPromises.readFile(defaultPdfSource);
          await pdfFile.save(buf, {
            resumable: false,
            contentType: 'application/pdf',
          });
        }
      }

      if (fs.existsSync(defaultCoverSource)) {
        const coverFile = this.bucket.file(`covers/${defaultCoverFilename}`);
        const [coverExists] = await coverFile.exists();
        if (!coverExists) {
          const buf = await fsPromises.readFile(defaultCoverSource);
          await coverFile.save(buf, {
            resumable: false,
            contentType: 'image/png',
          });
        }
      }
    } catch (err) {
      console.warn('Aviso ao verificar assets padrão no GCS:', err);
    }
  }

  public async getStorageDetails(): Promise<StorageDetails> {
    if (!this.bucket) {
      return {
        driver: 'gcs',
        bucketName: this.bucketName,
        isHealthy: false,
        error: 'Cliente GCS não inicializado',
      };
    }
    try {
      const [exists] = await this.bucket.exists();
      if (!exists) {
        return {
          driver: 'gcs',
          bucketName: this.bucketName,
          isHealthy: false,
          error: `Bucket gs://${this.bucketName} não encontrado`,
        };
      }

      const [pdfFiles] = await this.bucket.getFiles({ prefix: 'pdfs/', maxResults: 1000 });
      const [coverFiles] = await this.bucket.getFiles({ prefix: 'covers/', maxResults: 1000 });
      const [dbFileExists] = await this.bucket.file('db/library.sqlite').exists();

      return {
        driver: 'gcs',
        bucketName: this.bucketName,
        isHealthy: true,
        pdfCount: pdfFiles.filter((f) => !f.name.endsWith('/')).length,
        coverCount: coverFiles.filter((f) => !f.name.endsWith('/')).length,
        hasDbSnapshot: dbFileExists,
      };
    } catch (err: any) {
      return {
        driver: 'gcs',
        bucketName: this.bucketName,
        isHealthy: false,
        error: err?.message || 'Falha ao consultar GCS',
      };
    }
  }
}

/**
 * In-memory storage implementation for isolated unit tests or offline local environments.
 */
export class InMemoryStorageService implements IStorageService {
  private pdfs = new Map<string, Buffer>();
  private covers = new Map<string, Buffer>();
  private dbSnapshot: Buffer | null = null;
  private readonly bucketName: string;

  constructor(bucketName: string = DEFAULT_GCS_BUCKET) {
    this.bucketName = bucketName;
  }

  public isGcsEnabled(): boolean {
    return false;
  }

  public getBucketName(): string {
    return this.bucketName;
  }

  public async savePdf(filename: string, buffer: Buffer): Promise<void> {
    this.pdfs.set(path.basename(filename), buffer);
  }

  public async saveCover(filename: string, buffer: Buffer): Promise<void> {
    this.covers.set(path.basename(filename), buffer);
  }

  public async getPdfBuffer(filename: string): Promise<Buffer | null> {
    const safeName = path.basename(filename);
    if (this.pdfs.has(safeName)) {
      return this.pdfs.get(safeName)!;
    }
    const publicAssetPath = path.join(
      PROJECT_ROOT,
      'public',
      'assets',
      'aistudio',
      safeName
    );
    if (fs.existsSync(publicAssetPath)) {
      return fsPromises.readFile(publicAssetPath);
    }
    return null;
  }

  public async getCoverBuffer(filename: string): Promise<Buffer | null> {
    const safeName = path.basename(filename);
    if (this.covers.has(safeName)) {
      return this.covers.get(safeName)!;
    }
    const publicCoverPath = path.join(
      PROJECT_ROOT,
      'public',
      'assets',
      'aistudio',
      'The_Cell_Church_Cover.png'
    );
    if (
      (safeName.includes('cell-church-larry-stockstill') ||
        safeName === 'The_Cell_Church_Cover.png') &&
      fs.existsSync(publicCoverPath)
    ) {
      return fsPromises.readFile(publicCoverPath);
    }
    return null;
  }

  public async deletePdf(filename: string): Promise<void> {
    this.pdfs.delete(path.basename(filename));
  }

  public async deleteCover(filename: string): Promise<void> {
    this.covers.delete(path.basename(filename));
  }

  public async restoreDatabaseSnapshot(targetLocalPath: string): Promise<boolean> {
    if (this.dbSnapshot) {
      await fsPromises.writeFile(targetLocalPath, this.dbSnapshot);
      return true;
    }
    return false;
  }

  public async syncDatabaseSnapshot(sourceLocalPath: string, _immediate = false): Promise<void> {
    if (fs.existsSync(sourceLocalPath)) {
      this.dbSnapshot = await fsPromises.readFile(sourceLocalPath);
    }
  }

  public async flushDatabaseSync(sourceLocalPath: string): Promise<void> {
    return this.syncDatabaseSnapshot(sourceLocalPath, true);
  }

  public async ensureDefaultAssets(
    defaultPdfSource: string,
    defaultPdfFilename: string,
    defaultCoverSource: string,
    defaultCoverFilename: string
  ): Promise<void> {
    if (fs.existsSync(defaultPdfSource) && !this.pdfs.has(defaultPdfFilename)) {
      this.pdfs.set(defaultPdfFilename, await fsPromises.readFile(defaultPdfSource));
    }
    if (fs.existsSync(defaultCoverSource) && !this.covers.has(defaultCoverFilename)) {
      this.covers.set(defaultCoverFilename, await fsPromises.readFile(defaultCoverSource));
    }
  }

  public async getStorageDetails(): Promise<StorageDetails> {
    return {
      driver: 'memory',
      bucketName: this.bucketName,
      isHealthy: true,
      pdfCount: this.pdfs.size,
      coverCount: this.covers.size,
      hasDbSnapshot: Boolean(this.dbSnapshot),
    };
  }
}

let defaultStorageInstance: IStorageService | null = null;

export function getStorageService(): IStorageService {
  if (!defaultStorageInstance) {
    const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    const driver = (process.env.STORAGE_DRIVER || '').toLowerCase();
    const isCloudRun = Boolean(process.env.K_SERVICE);
    const allowLocalGcs =
      process.env.ALLOW_LOCAL_GCS_WRITE === 'true' ||
      Boolean(process.env.GCS_KEY_FILE_BASE64?.trim()) ||
      Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim());

    if (isTest || driver === 'memory' || driver === 'local' || (!isCloudRun && !allowLocalGcs && driver !== 'gcs')) {
      defaultStorageInstance = new InMemoryStorageService();
    } else {
      defaultStorageInstance = new GcsStorageService();
    }
  }
  return defaultStorageInstance;
}
