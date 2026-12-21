import { PDFLIB_VER, PDFJS_VER } from './config.js';
import { setBusy, toast } from './dom.js';
import { drawPaper, drawStroke } from './drawing.js';
import { drawElementsToCanvas } from './elements.js';
import { getNote } from './state.js';
import { flushSaves } from './storage.js';
import {
  blankPage,
  bytesToDataUrl,
  dataUrlToBytes,
  isHighlighterTool,
  pageSize,
} from './utils.js';

const libs = { pdfjs: null, pdfLib: null };

function loadScript(urls) {
  return new Promise((resolve, reject) => {
    let index = 0;
    const loadNext = () => {
      if (index >= urls.length) {
        reject(new Error('No se pudo cargar librería'));
        return;
      }
      const script = document.createElement('script');
      script.src = urls[index++];
      script.async = true;
      script.onload = () => resolve();
      script.onerror = loadNext;
      document.head.appendChild(script);
    };
    loadNext();
  });
}

export async function ensurePdfJs() {
  if (libs.pdfjs) return libs.pdfjs;
  if (!window.pdfjsLib) {
    await loadScript([
      `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VER}/build/pdf.min.js`,
      `https://unpkg.com/pdfjs-dist@${PDFJS_VER}/build/pdf.min.js`,
    ]);
  }
  try {
    const blob = new Blob(
      [`importScripts("https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VER}/build/pdf.worker.min.js");`],
      { type: 'application/javascript' },
    );
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob);
  } catch (err) {
    console.warn('Sin worker:', err);
  }
  libs.pdfjs = window.pdfjsLib;
  return libs.pdfjs;
}

export async function loadPdfDoc(bytes) {
  const pdfjs = await ensurePdfJs();
  try {
    return await pdfjs.getDocument({ data: bytes.slice(0) }).promise;
  } catch {
    return pdfjs.getDocument({ data: bytes.slice(0), disableWorker: true }).promise;
  }
}

async function ensurePdfLib() {
  if (libs.pdfLib) return libs.pdfLib;
  if (!window.PDFLib) {
    await loadScript([
      `https://cdn.jsdelivr.net/npm/pdf-lib@${PDFLIB_VER}/dist/pdf-lib.min.js`,
      `https://unpkg.com/pdf-lib@${PDFLIB_VER}/dist/pdf-lib.min.js`,
    ]);
  }
  libs.pdfLib = window.PDFLib;
  return libs.pdfLib;
}

export async function parsePdf(dataUrl) {
  const pdf = await loadPdfDoc(dataUrlToBytes(dataUrl));

  try {
    const attachments = await pdf.getAttachments();
    if (attachments && attachments['trazo-editable.json']) {
      const meta = JSON.parse(new TextDecoder().decode(attachments['trazo-editable.json'].content));
      const cleanPdf = attachments['trazo-original.pdf']
        ? await bytesToDataUrl(attachments['trazo-original.pdf'].content)
        : null;
      await pdf.destroy();
      return {
        pages: Array.isArray(meta.pages) && meta.pages.length ? meta.pages : [blankPage()],
        pdfDataUrl: cleanPdf,
        paperTemplate: meta.paperTemplate || 'plain',
      };
    }
  } catch (err) {
    console.warn('Sin capas editables:', err);
  }

  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const viewport = (await pdf.getPage(p)).getViewport({ scale: 1 });
    pages.push({
      orientation: viewport.width > viewport.height ? 'landscape' : 'portrait',
      pdfWidth: viewport.width,
      pdfHeight: viewport.height,
      strokes: [],
    });
  }

  await pdf.destroy();
  return {
    pages: pages.length ? pages : [blankPage()],
    pdfDataUrl: dataUrl,
    paperTemplate: 'plain',
  };
}

export async function buildPdfBlob() {
  const note = getNote();
  if (!note) throw new Error('No hay nota activa');
  flushSaves();

  const { PDFDocument, BlendMode } = await ensurePdfLib();
  const out = await PDFDocument.create();

  let src = null;
  let srcBytes = null;
  if (note.pdfDataUrl) {
    srcBytes = dataUrlToBytes(note.pdfDataUrl);
    src = await PDFDocument.load(srcBytes);
  }

  const scale = 2;
  const makeCanvas = (w, h) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    return canvas;
  };
  const embedCanvas = (canvas) => out.embedPng(dataUrlToBytes(canvas.toDataURL('image/png')));

  for (let i = 0; i < note.pages.length; i++) {
    const pageData = note.pages[i];
    const hasSrc = Boolean(src && i < src.getPageCount());
    let page;

    if (hasSrc) {
      const [copied] = await out.copyPages(src, [i]);
      page = out.addPage(copied);
    } else {
      const size = pageSize(pageData);
      page = out.addPage([size.width, size.height]);
    }

    const { width, height } = page.getSize();
    const strokes = pageData.strokes || [];

    if (!hasSrc) {
      const bg = makeCanvas(width, height);
      drawPaper(bg.getContext('2d'), bg.width, bg.height, note.paperTemplate || 'plain');
      page.drawImage(await embedCanvas(bg), { x: 0, y: 0, width, height });
    }

    const elements = pageData.elements || [];
    if (elements.length) {
      const elCanvas = makeCanvas(width, height);
      await drawElementsToCanvas(elCanvas.getContext('2d'), elements, elCanvas.width, elCanvas.height);
      page.drawImage(await embedCanvas(elCanvas), { x: 0, y: 0, width, height });
    }

    const highlighters = strokes.filter((s) => isHighlighterTool(s.tool));
    if (highlighters.length) {
      const canvas = makeCanvas(width, height);
      const ctx = canvas.getContext('2d');
      highlighters.forEach((s) => drawStroke(ctx, s, canvas.width, canvas.height));
      page.drawImage(await embedCanvas(canvas), {
        x: 0,
        y: 0,
        width,
        height,
        blendMode: BlendMode.Multiply,
      });
    }

    const pens = strokes.filter((s) => !isHighlighterTool(s.tool));
    if (pens.length) {
      const canvas = makeCanvas(width, height);
      const ctx = canvas.getContext('2d');
      pens.forEach((s) => drawStroke(ctx, s, canvas.width, canvas.height));
      page.drawImage(await embedCanvas(canvas), { x: 0, y: 0, width, height });
    }
  }

  const editablePayload = JSON.stringify({
    version: 2,
    paperTemplate: note.paperTemplate || 'plain',
    pages: note.pages,
  });
  await out.attach(new TextEncoder().encode(editablePayload), 'trazo-editable.json', {
    mimeType: 'application/json',
  });
  if (srcBytes) {
    await out.attach(srcBytes, 'trazo-original.pdf', { mimeType: 'application/pdf' });
  }

  return new Blob([await out.save()], { type: 'application/pdf' });
}

export async function downloadPdf() {
  const note = getNote();
  if (!note) return;

  setBusy('btn-export', true);
  try {
    toast('Generando PDF...', 8000);
    const url = URL.createObjectURL(await buildPdfBlob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(note.title || 'nota-trazo').replace(/[^a-zA-Z0-9_-]+/g, '-')}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    toast('PDF descargado');
  } catch (err) {
    console.error(err);
    toast('Error al generar el PDF');
  } finally {
    setBusy('btn-export', false);
  }
}
