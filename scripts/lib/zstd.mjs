// Codex compresses older transcripts to .jsonl.zst. Node >= 22.15 decompresses natively.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

export function canZstd() {
  return typeof zlib.zstdDecompressSync === 'function';
}

/** Read a file as a Buffer, decompressing it when the name ends in .zst. */
export function readMaybeZst(file) {
  const buf = fs.readFileSync(file);
  if (!/\.zst$/i.test(file)) return buf;
  if (canZstd()) return zlib.zstdDecompressSync(buf);
  try {
    return execFileSync('zstd', ['-dc', file], { maxBuffer: 1024 * 1024 * 1024 });
  } catch {
    throw new Error(`无法解压 ${file}：需要 Node >= 22.15 或安装 zstd 命令`);
  }
}
