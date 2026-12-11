import { config } from '../config.js';
import { logInfo } from '../utils/logger.js';
import { PostgresRepository } from './postgresRepo.js';
import type { Repository } from './repository.js';

export const repo: Repository = new PostgresRepository();

logInfo(`Khởi tạo kho dữ liệu ở chế độ: ${repo.mode.toUpperCase()}`, {
  hasDatabaseUrl: Boolean(config.databaseUrl),
});

export type { Repository, TaskFilter } from './repository.js';
