import { unzipSync } from 'fflate';
import type { Chapter } from '@client/src/types/book';

export interface ParsedEpub {
  title: string;
  author: string;
  versionId?: string;
  chapters: Pick<Chapter, 'title' | 'paragraphs'>[];
}

const MAX_FILE_SIZE = 32 * 1024 * 1024;
const MAX_TEXT_SIZE = 64 * 1024 * 1024;

function elements(parent: Document | Element, name: string) {
  return Array.from(parent.getElementsByTagNameNS('*', name));
}

export async function parseEpub(file: Blob): Promise<ParsedEpub> {
  if (file.size > MAX_FILE_SIZE) throw new Error('EPUB 文件不能超过 32 MB。');
  let expandedSize = 0;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: ({ name, originalSize }) => {
      if (name !== 'mimetype' && !/\.(xml|opf|xhtml|html|htm)$/i.test(name)) return false;
      expandedSize += originalSize;
      if (expandedSize > MAX_TEXT_SIZE) throw new Error('EPUB 解压后的正文过大。');
      return true;
    },
  });
  const read = (path: string) => {
    if (!Object.prototype.hasOwnProperty.call(files, path)) throw new Error('EPUB 缺少必要文件。');
    return new TextDecoder().decode(files[path]);
  };
  const xml = (path: string) => {
    const doc = new DOMParser().parseFromString(read(path), 'application/xml');
    if (elements(doc, 'parsererror').length) throw new Error('EPUB 的目录或元数据无法解析。');
    return doc;
  };
  if (read('mimetype').trim() !== 'application/epub+zip') throw new Error('文件不是有效的 EPUB。');

  const opfPath = elements(xml('META-INF/container.xml'), 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('EPUB 缺少书籍清单。');
  const opf = xml(opfPath);
  const items = new Map(elements(opf, 'item').map((item) => [item.getAttribute('id'), item]));
  const chapters: ParsedEpub['chapters'] = [];
  const base = new URL(opfPath.split('/').map(encodeURIComponent).join('/'), 'https://epub.invalid/');
  for (const ref of elements(opf, 'itemref')) {
    if (ref.getAttribute('linear') === 'no') continue;
    const item = items.get(ref.getAttribute('idref'));
    const href = item?.getAttribute('href');
    if (!href || !['application/xhtml+xml', 'text/html'].includes(item?.getAttribute('media-type') || '')) continue;
    const url = new URL(href, base.href);
    if (url.origin !== base.origin) continue;

    const markup = read(decodeURIComponent(url.pathname.slice(1)));
    const chapterDoc = new DOMParser().parseFromString(markup, 'application/xhtml+xml');
    let content: Element | DocumentFragment | undefined = elements(chapterDoc, 'body')[0];
    if (!content || elements(chapterDoc, 'parsererror').length) {
      // A template keeps malformed XHTML inert while recovering its plain text.
      const template = document.createElement('template');
      const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(markup);
      template.innerHTML = body?.[1] ?? markup;
      content = template.content;
    }
    content.querySelectorAll('head,script,style,nav,svg,iframe,object,template').forEach((node) => node.remove());
    const blocks = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,pre,blockquote';
    const normalize = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
    const paragraphs = Array.from(content.querySelectorAll(blocks))
      .filter((node) => !node.querySelector(blocks))
      .map((node) => normalize(node.textContent))
      .filter(Boolean);
    if (!paragraphs.length) {
      const text = normalize(content.textContent);
      if (text) paragraphs.push(text);
    }
    if (paragraphs.length) {
      chapters.push({
        title: normalize(content.querySelector('h1,h2,h3,h4,h5,h6')?.textContent ?? null) || `第 ${chapters.length + 1} 节`,
        paragraphs,
      });
    }
  }
  if (!chapters.length) throw new Error('EPUB 中没有可读取的正文。');
  const embeddedVersion = elements(opf, 'identifier')
    .find((item) => item.getAttribute('id') === 'id-zlib-id')?.textContent?.trim();
  return {
    versionId: embeddedVersion && /^\d{1,20}:[a-f0-9]{6,64}$/i.test(embeddedVersion)
      ? embeddedVersion.toLowerCase()
      : undefined,
    title: elements(opf, 'title')[0]?.textContent?.trim() || '',
    author: elements(opf, 'creator').map((item) => item.textContent?.trim()).filter(Boolean).join('、'),
    chapters,
  };
}
