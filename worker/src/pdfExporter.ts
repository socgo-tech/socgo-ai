import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';

function findFontPair(): { regular: string | null; bold: string | null } {
  const candidates: Array<{ regular: string; bold: string }> = [
    // Linux (Debian/Ubuntu Docker với fonts-dejavu-core)
    {
      regular: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      bold: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    },
    {
      regular: '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
      bold: '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    },
    // Windows (local worker)
    {
      regular: 'C:\\Windows\\Fonts\\arial.ttf',
      bold: 'C:\\Windows\\Fonts\\arialbd.ttf',
    },
    {
      regular: 'C:\\Windows\\Fonts\\segoeui.ttf',
      bold: 'C:\\Windows\\Fonts\\segoeuib.ttf',
    },
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.regular)) {
      return { regular: c.regular, bold: fs.existsSync(c.bold) ? c.bold : c.regular };
    }
  }
  return { regular: null, bold: null };
}

export function shouldAutoExportPdf(task: {
  title?: string | null;
  goal?: string | null;
  expected_output?: string | null;
}): boolean {
  const hay = `${task.title || ''} ${task.goal || ''} ${task.expected_output || ''}`;
  // Quy tắc cứng Giám đốc đã ghim: MẶC ĐỊNH xuất PDF cho mọi tài liệu/báo cáo kết quả,
  // chỉ bỏ qua nếu yêu cầu rõ chỉ xuất file markdown/json/csv thô.
  if (/\b(chỉ\s+xuất\s+(?:file\s+)?(?:md|markdown|json|csv)|only\s+markdown)\b/i.test(hay)) {
    return false;
  }
  return true;
}

export function wantsLandscape16x9(task: {
  title?: string | null;
  goal?: string | null;
  expected_output?: string | null;
}): boolean {
  const hay = `${task.title || ''} ${task.goal || ''} ${task.expected_output || ''}`;
  return /16\s*[x:]\s*9|slide|trình\s*chiếu|presentation|landscape/i.test(hay);
}

function cleanInlineMd(line: string): string {
  return line
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .trim();
}

export function makePdfSlug(raw: string): string {
  const s = (raw || 'document')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || 'document';
}

export async function exportMarkdownToPdf(params: {
  title: string;
  subtitle?: string;
  markdown: string;
  outPath: string;
  landscape16x9?: boolean;
}): Promise<string> {
  fs.mkdirSync(path.dirname(params.outPath), { recursive: true });
  const fonts = findFontPair();
  const pageSize: [number, number] | 'A4' = params.landscape16x9 ? [960, 540] : 'A4';

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({
      size: pageSize,
      margins: { top: 48, bottom: 48, left: 52, right: 52 },
      bufferPages: true,
      info: {
        Title: params.title,
        Author: 'SocGO AI',
        Creator: 'SocGO AI Worker PDF Exporter',
      },
    });

    const stream = fs.createWriteStream(params.outPath);
    stream.on('finish', resolve);
    stream.on('error', reject);
    doc.on('error', reject);
    doc.pipe(stream);

    const regularFont = fonts.regular ? 'Regular' : 'Helvetica';
    const boldFont = fonts.bold ? 'Bold' : 'Helvetica-Bold';
    if (fonts.regular) doc.registerFont('Regular', fonts.regular);
    if (fonts.bold) doc.registerFont('Bold', fonts.bold);

    const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    // Header banner tự co giãn chiều cao theo tiêu đề & phụ đề (tuyệt đối không đè chữ)
    const titleFontSize = params.landscape16x9 ? 17 : 14;
    const subFontSize = 9;
    const cleanTitle = (params.title || 'Tài liệu SocGO AI').replace(/\s+/g, ' ').trim();
    const cleanSubtitle = (params.subtitle || '').replace(/\s+/g, ' ').trim();

    doc.font(boldFont).fontSize(titleFontSize);
    const titleHeight = Math.min(
      doc.heightOfString(cleanTitle, { width: contentWidth, lineGap: 2 }),
      titleFontSize * 2.8
    );

    let subtitleHeight = 0;
    if (cleanSubtitle) {
      doc.font(regularFont).fontSize(subFontSize);
      subtitleHeight = Math.min(
        doc.heightOfString(cleanSubtitle, { width: contentWidth, lineGap: 1.5 }),
        subFontSize * 2.6
      );
    }

    const titleY = 33;
    const subtitleY = titleY + titleHeight + 6;
    const headerHeight = Math.max(
      78,
      Math.ceil((cleanSubtitle ? subtitleY + subtitleHeight : titleY + titleHeight) + 14)
    );

    doc.rect(0, 0, doc.page.width, headerHeight).fill('#0f172a');
    doc
      .fillColor('#38bdf8')
      .font(boldFont)
      .fontSize(9.5)
      .text('SOCGO AI · TÀI LIỆU XUẤT BẢN', doc.page.margins.left, 16, {
        width: contentWidth,
        lineBreak: false,
      });
    doc
      .fillColor('#ffffff')
      .font(boldFont)
      .fontSize(titleFontSize)
      .text(cleanTitle, doc.page.margins.left, titleY, {
        width: contentWidth,
        height: titleHeight + 4,
        ellipsis: true,
        lineGap: 2,
      });
    if (cleanSubtitle) {
      doc
        .fillColor('#cbd5e1')
        .font(regularFont)
        .fontSize(subFontSize)
        .text(cleanSubtitle, doc.page.margins.left, subtitleY, {
          width: contentWidth,
          height: subtitleHeight + 4,
          ellipsis: true,
          lineGap: 1.5,
        });
    }

    doc.y = headerHeight + 18;
    doc.fillColor('#0f172a');

    const lines = String(params.markdown || '').replace(/\r\n/g, '\n').split('\n');
    let inCodeBlock = false;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();

      if (trimmed.startsWith('```')) {
        inCodeBlock = !inCodeBlock;
        doc.moveDown(0.3);
        continue;
      }

      if (inCodeBlock) {
        doc
          .fillColor('#334155')
          .font(regularFont)
          .fontSize(9.5)
          .text(rawLine, doc.page.margins.left + 10, doc.y, { width: contentWidth - 10, lineGap: 2 });
        continue;
      }

      if (!trimmed) {
        doc.moveDown(0.45);
        continue;
      }

      // Slide break / horizontal rule
      if (/^---+$/.test(trimmed)) {
        if (params.landscape16x9 && doc.y > 160) {
          doc.addPage();
          doc.y = 48;
        } else {
          const y = doc.y + 4;
          doc
            .moveTo(doc.page.margins.left, y)
            .lineTo(doc.page.width - doc.page.margins.right, y)
            .strokeColor('#cbd5e1')
            .lineWidth(0.75)
            .stroke();
          doc.moveDown(0.6);
        }
        continue;
      }

      if (trimmed.startsWith('# ')) {
        doc.moveDown(0.4);
        doc
          .fillColor('#0f172a')
          .font(boldFont)
          .fontSize(16)
          .text(cleanInlineMd(trimmed.slice(2)), doc.page.margins.left, doc.y, { width: contentWidth, lineGap: 3 });
        doc.moveDown(0.35);
        continue;
      }

      if (trimmed.startsWith('## ')) {
        doc.moveDown(0.35);
        doc
          .fillColor('#1d4ed8')
          .font(boldFont)
          .fontSize(13.5)
          .text(cleanInlineMd(trimmed.slice(3)), doc.page.margins.left, doc.y, { width: contentWidth, lineGap: 2.5 });
        doc.moveDown(0.25);
        continue;
      }

      if (trimmed.startsWith('### ')) {
        doc.moveDown(0.25);
        doc
          .fillColor('#0f172a')
          .font(boldFont)
          .fontSize(11.5)
          .text(cleanInlineMd(trimmed.slice(4)), doc.page.margins.left, doc.y, { width: contentWidth, lineGap: 2 });
        doc.moveDown(0.2);
        continue;
      }

      if (/^[-*•]\s+/.test(trimmed)) {
        const body = cleanInlineMd(trimmed.replace(/^[-*•]\s+/, ''));
        doc
          .fillColor('#1e293b')
          .font(regularFont)
          .fontSize(10.5)
          .text(`•  ${body}`, doc.page.margins.left + 10, doc.y, { width: contentWidth - 10, lineGap: 3 });
        doc.moveDown(0.2);
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        doc
          .fillColor('#1e293b')
          .font(regularFont)
          .fontSize(10.5)
          .text(cleanInlineMd(trimmed), doc.page.margins.left + 6, doc.y, { width: contentWidth - 6, lineGap: 3 });
        doc.moveDown(0.2);
        continue;
      }

      // Bảng Markdown đơn giản
      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        if (/^\|[\s-:|]+\|$/.test(trimmed)) continue;
        const cells = trimmed
          .slice(1, -1)
          .split('|')
          .map((c) => cleanInlineMd(c))
          .join('   |   ');
        doc
          .fillColor('#1e293b')
          .font(regularFont)
          .fontSize(9.5)
          .text(cells, doc.page.margins.left + 4, doc.y, { width: contentWidth - 4, lineGap: 2.5 });
        doc.moveDown(0.15);
        continue;
      }

      doc
        .fillColor('#1e293b')
        .font(regularFont)
        .fontSize(10.5)
        .text(cleanInlineMd(trimmed), doc.page.margins.left, doc.y, { width: contentWidth, lineGap: 3.5 });
      doc.moveDown(0.25);
    }

    // Footer đánh số trang — tạm hạ bottom margin về 0 để PDFKit KHÔNG tự sinh thêm trang trắng thừa!
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const prevBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .fillColor('#94a3b8')
        .font(regularFont)
        .fontSize(8.5)
        .text(
          `SocGO AI · Trang ${i + 1} / ${range.count}`,
          doc.page.margins.left,
          doc.page.height - 28,
          { width: contentWidth, align: 'right', lineBreak: false }
        );
      doc.page.margins.bottom = prevBottom;
    }

    doc.end();
  });

  return params.outPath;
}
