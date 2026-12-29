import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { BUCKET_SNAPSHOTS, BUCKET_VERSIONS, getS3Client } from './client';

export async function checkStorageHealth(): Promise<{ healthy: boolean; error?: string }> {
  try {
    const client = getS3Client();
    const abortSignal = AbortSignal.timeout(1800);
    await Promise.all([BUCKET_SNAPSHOTS, BUCKET_VERSIONS].map(Bucket =>
      client.send(new HeadBucketCommand({ Bucket }), { abortSignal })));
    return { healthy: true };
  } catch (err: any) {
    return { healthy: false, error: err?.message || 'Storage ping failed' };
  }
}
