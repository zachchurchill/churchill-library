import {
  GetObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { validateCatalogue } from '../domain.js';
import { CatalogueError, ConflictError, type Catalogue, type CatalogueRepository, type Snapshot, type Version } from '../ports.js';

interface Options {
  bucket: string;
  key?: string;
  endpoint?: string;
  region?: string;
  client?: S3Client;
}

/** S3's conditional PutObject is the commit boundary; process memory is never a lock. */
export class S3Repository implements CatalogueRepository {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly key: string;

  constructor(options: Options) {
    this.bucket = options.bucket;
    this.key = options.key ?? 'catalogue.json';
    this.client = options.client ?? new S3Client({
      region: options.region ?? 'us-east-1',
      ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
    });
  }

  private translate(error: unknown): never {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e.$metadata?.httpStatusCode === 412 || e.name === 'PreconditionFailed' || e.name === 'ConditionalRequestConflict') {
      throw new ConflictError();
    }
    if (e.$metadata?.httpStatusCode === 404 || e.name === 'NoSuchKey' || e.name === 'NoSuchVersion') {
      throw new CatalogueError(404, 'Catalogue or historical version not found.');
    }
    throw error;
  }

  private async get(versionId?: string): Promise<Snapshot> {
    try {
      const response = await this.client.send(new GetObjectCommand({
        Bucket: this.bucket, Key: this.key, ...(versionId ? { VersionId: versionId } : {}),
      }));
      if (!response.Body || !response.ETag) throw new Error('S3 returned an incomplete catalogue object.');
      const catalogue = validateCatalogue(JSON.parse(await response.Body.transformToString()));
      return { catalogue, etag: response.ETag };
    } catch (error) { return this.translate(error); }
  }

  read(): Promise<Snapshot> { return this.get(); }

  async initialize(input: Catalogue): Promise<Snapshot> {
    const catalogue = validateCatalogue(input);
    try {
      const response = await this.client.send(new PutObjectCommand({
        Bucket: this.bucket, Key: this.key, Body: JSON.stringify(catalogue),
        ContentType: 'application/json; charset=utf-8', CacheControl: 'no-store',
        IfNoneMatch: '*',
      }));
      if (!response.ETag) throw new Error('S3 did not return the committed object ETag.');
      return { catalogue, etag: response.ETag };
    } catch (error) { return this.translate(error); }
  }

  async commit(expectedEtag: string, input: Catalogue): Promise<Snapshot> {
    const catalogue = validateCatalogue(input);
    const current = await this.read();
    if (current.etag !== expectedEtag) throw new ConflictError();
    if (current.catalogue.revision === catalogue.revision) {
      throw new CatalogueError(422, 'A commit must have a new catalogue revision.');
    }
    try {
      const response = await this.client.send(new PutObjectCommand({
        Bucket: this.bucket, Key: this.key, Body: JSON.stringify(catalogue),
        ContentType: 'application/json; charset=utf-8', CacheControl: 'no-store',
        IfMatch: expectedEtag,
      }));
      if (!response.ETag) throw new Error('S3 did not return the committed object ETag.');
      return { catalogue, etag: response.ETag };
    } catch (error) { return this.translate(error); }
  }

  async history(): Promise<Version[]> {
    const versions: Version[] = [];
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    do {
      const response = await this.client.send(new ListObjectVersionsCommand({
        Bucket: this.bucket, Prefix: this.key, KeyMarker: keyMarker, VersionIdMarker: versionIdMarker,
      }));
      for (const version of response.Versions ?? []) {
        if (version.Key !== this.key || !version.VersionId || !version.LastModified) continue;
        versions.push({ id: version.VersionId, lastModified: version.LastModified.toISOString(), isLatest: version.IsLatest ?? false });
      }
      keyMarker = response.IsTruncated ? response.NextKeyMarker : undefined;
      versionIdMarker = response.IsTruncated ? response.NextVersionIdMarker : undefined;
    } while (keyMarker);
    return versions.sort((a, b) => Number(b.isLatest) - Number(a.isLatest) || b.lastModified.localeCompare(a.lastModified));
  }

  async readVersion(id: string): Promise<Catalogue> {
    if (!id || id === 'null') throw new CatalogueError(404, 'Historical version not found.');
    return (await this.get(id)).catalogue;
  }

  async close(): Promise<void> { this.client.destroy(); }
}
