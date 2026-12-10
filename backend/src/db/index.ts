import { config } from '../config.js';
import { logInfo } from '../utils/logger.js';
import { LocalRepository } from './localRepo.js';
import { SupabaseRepository } from './supabaseRepo.js';
import type { Repository } from './repository.js';

export const repo: Repository = config.useSupabase ? new SupabaseRepository() : new LocalRepository();

logInfo(`Khởi tạo kho dữ liệu ở chế độ: ${repo.mode.toUpperCase()}`);
