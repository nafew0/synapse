import JSZip from 'jszip';
import { previewChart } from './charts';

const CHART_PART = /^ppt\/charts\/chart\d+\.xml$/;
const SLIDE_PART = /^ppt\/slides\/slide\d+\.xml$/;
const RELS_PART = /^ppt\/(?:slides|slideLayouts|slideMasters)\/_rels\/[^/]+\.rels$/;
const SKIPPED_PICTURE = /^ppt\/media\/(?!image)([^/]+\.(?:png|jpe?g|gif|bmp|webp|svg|emf|wmf))$/i;
const MEDIA_TARGET = /(Target="[^"]*\/media\/)([^"/]+)(?=")/g;
const RAISED_RUN = /<a:rPr\b[^>]*\bbaseline="-?[1-9]\d*"[^>]*>/g;
const RAISED_SCALE = 0.66;

/** pptx-preview loads only pictures whose file name starts with this. */
const PICTURE_PREFIX = 'image-';

/** Superscripts at the size PowerPoint draws them: pptx-preview ignores `baseline`. */
export const shrinkRaisedText = (xml: string): string =>
  xml.replace(RAISED_RUN, (run) =>
    run.replace(/\bsz="(\d+)"/, (_, size: string) => `sz="${Math.round(+size * RAISED_SCALE)}"`),
  );

const editorFor = (
  name: string,
  renamed: ReadonlySet<string>,
): ((xml: string) => string) | undefined => {
  if (CHART_PART.test(name)) {
    return previewChart;
  }
  if (SLIDE_PART.test(name)) {
    return shrinkRaisedText;
  }
  if (renamed.size > 0 && RELS_PART.test(name)) {
    return (xml) =>
      xml.replace(MEDIA_TARGET, (whole: string, path: string, file: string) =>
        renamed.has(file) ? `${path}${PICTURE_PREFIX}${file}` : whole,
      );
  }
  return undefined;
};

/**
 * Copy of a .pptx that pptx-preview 1.0.7 draws the way PowerPoint does.
 *
 * It renames the pictures the renderer skips (pptxgenjs calls a slide's
 * background `Slide-1-image-1.png`), and corrects chart titles, chart labels
 * and superscripts. Returns the original buffer when nothing changes. The
 * delivered file is never touched; this only feeds the preview.
 */
export async function previewDeck(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files);
  const renamed = new Set(
    names.flatMap((name) => {
      const file = SKIPPED_PICTURE.exec(name)?.[1];
      return file ? [file] : [];
    }),
  );
  const edits = await Promise.all(
    names.map(async (name) => {
      const edit = editorFor(name, renamed);
      if (!edit) {
        return false;
      }
      const xml = (await zip.file(name)?.async('string')) ?? '';
      const next = edit(xml);
      if (next === xml) {
        return false;
      }
      zip.file(name, next);
      return true;
    }),
  );
  if (renamed.size === 0 && !edits.includes(true)) {
    return buffer;
  }
  for (const file of renamed) {
    const picture = zip.file(`ppt/media/${file}`);
    if (picture) {
      zip.file(`ppt/media/${PICTURE_PREFIX}${file}`, picture.async('nodebuffer'));
      zip.remove(`ppt/media/${file}`);
    }
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
