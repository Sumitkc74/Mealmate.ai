import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { BACKUP_RESTORE_LIMIT_BYTES, downloadBackupFile } from '@/lib/backupDownload';

vi.mock('@/lib/api', () => ({
  api: { get: vi.fn() },
}));

const mockedGet = api.get as unknown as ReturnType<typeof vi.fn>;
const MIB = 1024 * 1024;

function blobOfSize(sizeBytes: number): Blob {
  const blob = new Blob(['{}'], { type: 'application/json' });
  Object.defineProperty(blob, 'size', { value: sizeBytes });
  return blob;
}

describe('downloadBackupFile restore-limit warning', () => {
  beforeEach(() => {
    mockedGet.mockReset();
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  it('does not warn when the plain export is over the limit but its gzip fits', async () => {
    mockedGet.mockResolvedValue({
      data: blobOfSize(60 * MIB),
      headers: {
        'content-disposition': 'attachment; filename="mealmate-backup-2026-12-02.json"',
        'x-backup-gzip-size-bytes': String(5 * MIB),
      },
    });

    const result = await downloadBackupFile();

    expect(result.sizeBytes).toBe(60 * MIB);
    expect(result.gzipSizeBytes).toBe(5 * MIB);
    expect(result.exceedsRestoreLimit).toBe(false);
  });

  it('warns when even the gzipped backup exceeds the limit', async () => {
    mockedGet.mockResolvedValue({
      data: blobOfSize(600 * MIB),
      headers: {
        'x-backup-gzip-size-bytes': String(BACKUP_RESTORE_LIMIT_BYTES + 1),
      },
    });

    const result = await downloadBackupFile();

    expect(result.exceedsRestoreLimit).toBe(true);
  });

  it('falls back to the plain size when the server sends no gzip header', async () => {
    mockedGet.mockResolvedValue({
      data: blobOfSize(BACKUP_RESTORE_LIMIT_BYTES + 1),
      headers: {},
    });

    const result = await downloadBackupFile();

    expect(result.gzipSizeBytes).toBeUndefined();
    expect(result.exceedsRestoreLimit).toBe(true);
  });
});
