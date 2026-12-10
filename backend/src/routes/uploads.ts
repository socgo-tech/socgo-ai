import { Router } from 'express';
import multer from 'multer';
import { repo } from '../db/index.js';
import { AppError } from '../utils/errors.js';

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
