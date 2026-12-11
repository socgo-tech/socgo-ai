import { Router } from 'express';
import multer from 'multer';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';
import { resolveUploadRefs } from '../utils/uploadRefs.js';

export const uploadsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

uploadsRouter.post('/', upload.array('files', 10), async (req, res, next) => {
  try {
    const files = req.files as Express.Multer.File[] | undefined;
    if (!files || files.length === 0) {
      throw new AppError('Chưa có tệp nào được tải lên.', 400, 'NO_FILES');
    }

    const uploaded = await Promise.all(
      files.map((f) => repo.uploadFile(f.originalname, f.buffer, f.mimetype))
    );
    res.status(201).json({ data: uploaded });
  } catch (err) {
    next(err);
  }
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
