import { PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { Readable } from 'stream';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createHash, randomUUID } from 'node:crypto';
import { StaleFencingTokenError } from '@knowledge/types';
import { getS3Client, BUCKET_SNAPSHOTS, BUCKET_VERSIONS } from './client';

export { PutObjectCommand, GetObjectCommand, HeadObjectCommand, StaleFencingTokenError };

export interface RecoverySnapshotResult {
  data: Uint8Array;
  fencingToken?: number;
}

function digest(data: Uint8Array) {
  return createHash('sha256').update(data).digest('hex');
}

// Candidates are never used as a database pointer. The caller must merge
// them into the fenced owner's state before acknowledging any revision.
export async function saveCandidate(id: string, epoch: number, node: string, bytes: Uint8Array) {
  const Key = `${id}/candidates/${epoch}/${node}/${randomUUID()}/${digest(bytes)}.yjs`;
  await getS3Client().send(new PutObjectCommand({
    Bucket: BUCKET_SNAPSHOTS, Key, Body: bytes, IfNoneMatch: '*',
  }));
  return Key;
}

export async function* recoveryCandidates(id: string, epoch: number) {
  const client = getS3Client();
  const Bucket = BUCKET_SNAPSHOTS;
  const Prefix = `${id}/candidates/${epoch}/`;
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken: token }));
    for (const { Key } of page.Contents ?? []) {
      if (!Key?.startsWith(Prefix)) throw new Error('Invalid candidate scope');
      const response = await client.send(new GetObjectCommand({ Bucket, Key }));
      const bytes = await response.Body?.transformToByteArray();
      if (!bytes || !Key.endsWith('/' + digest(bytes) + '.yjs')) throw new Error('Invalid candidate digest');
      yield bytes;
    }
    token = page.NextContinuationToken;
  } while (token);
}

function stagedKey(documentId: string, name: string, data: Uint8Array) {
  return `${documentId}/${randomUUID()}/${digest(data)}/${name}.yjs`;
}

// Historical rows sometimes include the bucket prefix. Never follow a key
// into another document, even if the database reference is malformed.
function resolveObject(documentId: string, name: string, bucket: string, stored?: string | null) {
  const legacy = `${documentId}/${name}.yjs`;
  const key = stored?.startsWith(bucket + '/') ? stored.slice(bucket.length + 1) : stored ?? legacy;
  if (key === legacy) return { key };
  const [id, attempt, hash, file, ...extra] = key.split('/');
  if (id !== documentId || file !== name + '.yjs' || extra.length ||
      !/^[a-f0-9-]{36}$/.test(attempt) || !/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error('Invalid snapshot reference');
  }
  return { key, hash };
}

export async function saveRecoverySnapshot(
  documentId: string,
  data: Uint8Array,
  fencingToken?: number,
  immutable = false
): Promise<string> {
  const client = getS3Client();
  const key = immutable ? stagedKey(documentId, 'latest', data) : `${documentId}/latest.yjs`;

  if (!immutable && fencingToken !== undefined && fencingToken > 0) {
    try {
      const headRes = await client.send(
        new HeadObjectCommand({
          Bucket: BUCKET_SNAPSHOTS,
          Key: key,
        })
      );
      const existingTokenStr = headRes.Metadata?.['fencing-token'];
      if (existingTokenStr) {
        const existingToken = parseInt(existingTokenStr, 10);
        if (!isNaN(existingToken) && existingToken > fencingToken) {
          throw new StaleFencingTokenError(
            `Stale recovery snapshot write for ${documentId}: incoming fencing token ${fencingToken} < existing token ${existingToken}`
          );
        }
      }
    } catch (err: any) {
      if (err instanceof StaleFencingTokenError) {
        throw err;
      }
      const isNotFound =
        err.name === 'NoSuchKey' ||
        err.name === 'NotFound' ||
        err.code === 'NoSuchKey' ||
        err.$metadata?.httpStatusCode === 404;
      if (!isNotFound) {
        // Safe warning on transient check failure
        console.warn(`[storage] HeadObject check warning for ${key}: ${err?.message}`);
      }
    }
  }

  await client.send(
    new PutObjectCommand({
      Bucket: BUCKET_SNAPSHOTS,
      Key: key,
      ...(immutable ? { IfNoneMatch: '*' } : {}),
      Body: Buffer.from(data),
      ContentType: 'application/octet-stream',
      Metadata: {
        'fencing-token': String(fencingToken !== undefined && fencingToken > 0 ? fencingToken : 0),
      },
    })
  );
  return key;
}

export async function loadRecoverySnapshotWithMetadata(
  documentId: string,
  stored?: string
): Promise<RecoverySnapshotResult | null> {
  const client = getS3Client();
  const { key, hash } = resolveObject(documentId, 'latest', BUCKET_SNAPSHOTS, stored);
  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: BUCKET_SNAPSHOTS,
        Key: key,
      })
    );
    if (!response.Body) return null;

    let data: Uint8Array;
    if (typeof (response.Body as any).transformToByteArray === 'function') {
      data = await (response.Body as any).transformToByteArray();
    } else {
      const stream = response.Body as Readable;
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      data = new Uint8Array(Buffer.concat(chunks));
    }

    if (hash && digest(data) !== hash) throw new Error('Corrupt recovery snapshot');
    const tokenStr = response.Metadata?.['fencing-token'];
    const fencingToken = tokenStr !== undefined ? parseInt(tokenStr, 10) : undefined;

    return {
      data,
      fencingToken: fencingToken !== undefined && !isNaN(fencingToken) ? fencingToken : undefined,
    };
  } catch (err: any) {
    const isNotFound =
      err.name === 'NoSuchKey' ||
      err.name === 'NotFound' ||
      err.code === 'NoSuchKey' ||
      err.$metadata?.httpStatusCode === 404;

    if (isNotFound) {
      return null;
    }
    throw err;
  }
}

export async function loadRecoverySnapshot(documentId: string, stored?: string): Promise<Uint8Array | null> {
  const result = await loadRecoverySnapshotWithMetadata(documentId, stored);
  return result ? result.data : null;
}

export async function saveVersionSnapshot(
  documentId: string,
  versionNumber: number,
  data: Uint8Array,
  immutable = false
): Promise<string> {
  const client = getS3Client();
  const key = immutable ? stagedKey(documentId, String(versionNumber), data) : `${documentId}/${versionNumber}.yjs`;
  await client.send(
    new PutObjectCommand({
      Bucket: BUCKET_VERSIONS,
      Key: key,
      ...(immutable ? { IfNoneMatch: '*' } : {}),
      Body: Buffer.from(data),
      ContentType: 'application/octet-stream',
    })
  );
  return key;
}

export async function loadVersionSnapshot(
  documentId: string,
  versionNumber: number,
  stored?: string | null
): Promise<Uint8Array | null> {
  const client = getS3Client();
  const { key, hash } = resolveObject(documentId, String(versionNumber), BUCKET_VERSIONS, stored);
  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: BUCKET_VERSIONS,
        Key: key,
      })
    );
    if (!response.Body) return null;

    if (typeof (response.Body as any).transformToByteArray === 'function') {
      const bytes = await (response.Body as any).transformToByteArray();
      if (hash && digest(bytes) !== hash) throw new Error('Corrupt version snapshot');
      return bytes;
    }

    const stream = response.Body as Readable;
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const bytes = new Uint8Array(Buffer.concat(chunks));
    if (hash && digest(bytes) !== hash) throw new Error('Corrupt version snapshot');
    return bytes;
  } catch (err: any) {
    const isNotFound =
      err.name === 'NoSuchKey' ||
      err.name === 'NotFound' ||
      err.code === 'NoSuchKey' ||
      err.$metadata?.httpStatusCode === 404;

    if (isNotFound) {
      return null;
    }
    throw err;
  }
}
