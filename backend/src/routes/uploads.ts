import { Router } from 'express';
import multer from 'multer';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { resolveUploadRefs } from '../utils/uploadRefs.js';

export const uploadsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 10 },
});

/** Sửa lỗi font tên file tiếng Việt (Multer giải mã header multipart theo latin1). */
function normalizeUploadedFilename(raw: string): string {
  try {
    if (/[\u00c0-\u00ff]/.test(raw) && !/[\u0100-\u1eff]/.test(raw)) {
      const decoded = Buffer.from(raw, 'latin1').toString('utf8');
      if (!decoded.includes('\ufffd')) return decoded;
    }
  } catch {
    // giữ nguyên tên gốc
  }
  return raw;
}

uploadsRouter.post('/', (req, res, next) => {
  upload.array('files', 10)(req, res, async (multerErr) => {
    if (multerErr) {
      if (multerErr instanceof multer.MulterError) {
        if (multerErr.code === 'LIMIT_FILE_SIZE') {
          next(new AppError('Tệp vượt quá dung lượng tối đa 50MB. Vui lòng chọn tệp nhỏ hơn.', 400, 'FILE_TOO_LARGE'));
          return;
        }
        if (multerErr.code === 'LIMIT_FILE_COUNT') {
          next(new AppError('Tối đa 10 tệp cho mỗi lần tải lên.', 400, 'TOO_MANY_FILES'));
          return;
        }
      }
      next(multerErr);
      return;
    }
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      if (!files || files.length === 0) {
        throw new AppError('Chưa có tệp nào được tải lên.', 400, 'NO_FILES');
      }

      const uploaded = await Promise.all(
        files.map((f) => repo.uploadFile(normalizeUploadedFilename(f.originalname), f.buffer, f.mimetype))
      );
      res.status(201).json({ data: uploaded });
    } catch (err) {
      next(err);
    }
  });
});

// Tìm tệp đã tải lên từ tên gốc (tin nhắn CEO chỉ lưu tên). GET /api/uploads/find?name=a.png&name=b.png&before=<ISO>
uploadsRouter.get('/find', async (req, res, next) => {
  try {
    const q = req.query.name;
    const names = (Array.isArray(q) ? q : q ? [q] : []).map(String).slice(0, 20);
    const before = typeof req.query.before === 'string' ? req.query.before : null;
    const company = await repo.getCompany();
    res.json({ data: resolveUploadRefs(company.id, names, before) });
  } catch (err) {
    next(err);
  }
});
