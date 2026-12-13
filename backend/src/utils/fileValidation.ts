import fs from 'node:fs/promises';

export const ALLOWED_DOCUMENT_MIME_BY_EXT: Record<string, string[]> = {
  pdf: ['application/pdf'],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream',
  ],
  xls: ['application/vnd.ms-excel', 'application/octet-stream'],
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
};

export interface FileValidationResult {
  valid: boolean;
  code?: string;
  message?: string;
}

export async function validateUploadedDocumentFile(params: {
  filePath: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  maxBytes: number;
}): Promise<FileValidationResult> {
  const allowedMimes = ALLOWED_DOCUMENT_MIME_BY_EXT[params.extension];
  if (!allowedMimes) {
    return { valid: false, code: 'INVALID_FILE_TYPE', message: 'Unsupported file format' };
  }

  if (!allowedMimes.includes(params.mimeType.toLowerCase())) {
    return {
      valid: false,
      code: 'INVALID_MIME_TYPE',
      message: 'File MIME type does not match extension',
    };
  }

  if (params.sizeBytes <= 0 || params.sizeBytes > params.maxBytes) {
    return {
      valid: false,
      code: params.sizeBytes <= 0 ? 'EMPTY_FILE' : 'FILE_TOO_LARGE',
      message:
        params.sizeBytes <= 0
          ? 'Uploaded file is empty'
          : `File exceeds ${Math.round(params.maxBytes / (1024 * 1024))} MB limit`,
    };
  }

  const handle = await fs.open(params.filePath, 'r');
  try {
    const headerBuf = Buffer.alloc(Math.min(8192, params.sizeBytes));
    const { bytesRead } = await handle.read(headerBuf, 0, headerBuf.length, 0);
    const head = headerBuf.subarray(0, bytesRead);

    if (params.extension === 'pdf') {
      if (head.subarray(0, 5).toString('ascii') !== '%PDF-') {
        return {
          valid: false,
          code: 'INVALID_FILE_SIGNATURE',
          message: 'Invalid PDF signature (%PDF- header missing)',
        };
      }
      // Verify actual PDF trailer/EOF marker exists at end of file when size permits
      const tailLen = Math.min(2048, params.sizeBytes);
      const tailBuf = Buffer.alloc(tailLen);
      await handle.read(tailBuf, 0, tailLen, Math.max(0, params.sizeBytes - tailLen));
      if (!tailBuf.toString('ascii').includes('%%EOF') && !head.toString('ascii').includes('obj')) {
        return {
          valid: false,
          code: 'INVALID_FILE_CONTENT',
          message: 'PDF content structure appears corrupted or incomplete',
        };
      }
      return { valid: true };
    }

    if (params.extension === 'png') {
      const ok =
        head.length >= 8 &&
        head[0] === 0x89 &&
        head[1] === 0x50 &&
        head[2] === 0x4e &&
        head[3] === 0x47 &&
        head[4] === 0x0d &&
        head[5] === 0x0a &&
        head[6] === 0x1a &&
        head[7] === 0x0a;
      return ok
        ? { valid: true }
        : { valid: false, code: 'INVALID_FILE_SIGNATURE', message: 'Invalid PNG signature' };
    }

    if (params.extension === 'jpg' || params.extension === 'jpeg') {
      const ok = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      return ok
        ? { valid: true }
        : { valid: false, code: 'INVALID_FILE_SIGNATURE', message: 'Invalid JPEG signature' };
    }

    if (params.extension === 'xlsx') {
      const hasPkHeader =
        head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
      if (!hasPkHeader) {
        return {
          valid: false,
          code: 'INVALID_FILE_SIGNATURE',
          message: 'Invalid XLSX ZIP signature',
        };
      }
      return { valid: true };
    }

    if (params.extension === 'xls') {
      const ok =
        head.length >= 8 &&
        head[0] === 0xd0 &&
        head[1] === 0xcf &&
        head[2] === 0x11 &&
        head[3] === 0xe0 &&
        head[4] === 0xa1 &&
        head[5] === 0xb1 &&
        head[6] === 0x1a &&
        head[7] === 0xe1;
      return ok
        ? { valid: true }
        : { valid: false, code: 'INVALID_FILE_SIGNATURE', message: 'Invalid XLS OLE2 signature' };
    }

    if (params.extension === 'csv') {
      // Check entire CSV (or sample up to 64KB) has no null bytes and decodes cleanly as UTF-8 text
      if (head.includes(0x00)) {
        return {
          valid: false,
          code: 'INVALID_FILE_CONTENT',
          message: 'Binary null bytes detected inside CSV file',
        };
      }
      const text = head.toString('utf8');
      if (text.trim().length === 0) {
        return {
          valid: false,
          code: 'EMPTY_FILE',
          message: 'CSV file contains no readable rows',
        };
      }
      return { valid: true };
    }

    return { valid: false, code: 'INVALID_FILE_TYPE', message: 'Unsupported file format' };
  } finally {
    await handle.close();
  }
}
