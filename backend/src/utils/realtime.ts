import type { Response } from 'express';

export type RealtimeChannel =
  | 'tasks'
  | 'approvals'
  | 'ceo_messages'
  | 'projects'
  | 'agents'
  | 'knowledge'
  | 'skills'
  | 'settings'
  | 'workers'
  | 'task_runs'
  | 'zalo_accounts'
  | 'zalo_campaigns'
  | 'zalo_inbox'
  | 'email_accounts'
  | 'email_campaigns'
  | 'email_contacts'
  | 'email_inbox'
  | 'social_accounts'
  | 'social_targets'
  | 'social_posts'
  | 'social_browser_jobs'
  | 'crm_customers'
  | 'ceo_monitor_logs'
  | 'process_upgrades'
  | 'assets'
  | 'incidents';

export interface RealtimeEvent {
  channel: RealtimeChannel;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  id?: string;
  timestamp: string;
}

const clients = new Set<Response>();

export function registerSseClient(res: Response) {
  clients.add(res);
  res.on('close', () => {
    clients.delete(res);
  });
}

export function broadcastRealtime(channel: RealtimeChannel, action: 'INSERT' | 'UPDATE' | 'DELETE', id?: string) {
  const payload: RealtimeEvent = {
    channel,
    action,
    id,
    timestamp: new Date().toISOString(),
  };
  const data = `event: change\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.write(data);
    } catch {
      clients.delete(client);
    }
  }
}

/** Đóng mọi luồng SSE khi máy chủ tắt để server.close() không bị treo chờ. */
export function closeAllSseClients() {
  for (const client of clients) {
    try {
      client.end();
    } catch {
      /* ignore */
    }
  }
  clients.clear();
}
