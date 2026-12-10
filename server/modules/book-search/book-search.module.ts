import {
  BadRequestException,
  Controller,
  Body,
  Get,
  Header,
  Module,
  Post,
  StreamableFile,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { BookSearchResult } from '../../../shared/book-search';

const runFile = promisify(execFile);

const pendingDownloads = new Map<string, Promise<string>>();

async function checkEpub(path: string) {
  const { stdout } = await runFile('unzip', ['-p', path, 'mimetype'], {
    timeout: 5_000,
    maxBuffer: 1024,
  });
  if (stdout !== 'application/epub+zip') throw new Error('Invalid EPUB');
}

async function getBookFile(id: string): Promise<string> {
  const library = process.env.EPUB_LIBRARY_DIR || join(homedir(), '.local', 'share', 'ai-reader', 'books');
  const target = join(library, `${id.replace(':', '-')}.epub`);
  await mkdir(library, { recursive: true, mode: 0o700 });

  try {
    if ((await stat(target)).isFile()) {
      await checkEpub(target);
      return target;
    }
    throw new Error('Invalid cache path');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const staging = await mkdtemp(join(library, '.download-'));
  try {
    await runFile(process.env.ZLIB_BIN || 'zlib', ['download', id, '--dir', staging, '--json'], {
      timeout: 90_000,
      maxBuffer: 1024 * 1024,
    });
    const files = (await readdir(staging, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.epub'));
    if (files.length !== 1) throw new Error('Expected one EPUB');
    const source = join(staging, files[0].name);
    await checkEpub(source);
    await rename(source, target);
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

@Controller('api/books')
class BookSearchController {
  @Get('search')
  @Header('Cache-Control', 'no-store')
  async search(@Query('title') input: unknown): Promise<BookSearchResult> {
    const title = typeof input === 'string' ? input.trim() : '';
    if (!title || title.length > 200 || /[\u0000-\u001f]/.test(title)) {
      throw new BadRequestException('请输入有效书名（最多 200 字）');
    }

    try {
      const { stdout } = await runFile(
        process.env.ZLIB_BIN || 'zlib',
        ['search', '--ext', 'epub', '--json', '--count', '10', '--', title],
        { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 },
      );
      const { books } = JSON.parse(stdout) as BookSearchResult;
      return {
        books: (books ?? [])
          .filter((book) => book.id && book.name && book.extension === 'epub')
          .map(({ id, name, authors, publisher, year, language, extension, size }) => ({
            id, name, authors, publisher, year, language, extension, size,
          })),
      };
    } catch {
      throw new ServiceUnavailableException('暂时无法搜索书籍，请检查取书服务是否可用后重试');
    }
  }
  @Post('download')
  @Header('Cache-Control', 'no-store')
  async download(@Body('id') input: unknown): Promise<StreamableFile> {
    if (typeof input !== 'string' || !/^\d{1,20}:[a-f0-9]{6,64}$/i.test(input)) {
      throw new BadRequestException('无效的书籍版本标识');
    }
    const id = input.toLowerCase();
    let download = pendingDownloads.get(id);
    if (!download) {
      download = getBookFile(id).finally(() => pendingDownloads.delete(id));
      pendingDownloads.set(id, download);
    }

    try {
      const path = await download;
      return new StreamableFile(createReadStream(path), {
        type: 'application/epub+zip',
        length: (await stat(path)).size,
        disposition: `attachment; filename="${id.replace(':', '-')}.epub"`,
      });
    } catch {
      throw new ServiceUnavailableException('暂时无法下载这本书，请稍后重试');
    }
  }
}

@Module({ controllers: [BookSearchController] })
export class BookSearchModule {}
