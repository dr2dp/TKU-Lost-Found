'use strict';

// Uploads pending (offline) reports to POST /api/sync/offline-reports, one request per report.
// Safe to retry: the server de-duplicates on (device_id, report_id) and answers 409.
class SyncService {
  constructor({ store, api, logger, onProgress = () => {} }) {
    this.store = store; this.api = api; this.logger = logger; this.onProgress = onProgress;
    this.running = false;
  }

  async run(trigger = 'manual') {
    if (this.running) return { ok: false, reason: 'already-running' };
    const session = this.store.getSession();
    if (!session) return { ok: false, reason: 'login-required' };

    const queue = this.store.listPending().filter(p => p.status === 'pending');
    this.running = true;
    const summary = { total: queue.length, synced: 0, duplicates: 0, rejected: 0, failed: 0, stopped: null };
    this.logger.log('sync.start', { trigger, total: queue.length });
    this.onProgress({ type: 'start', total: queue.length });

    try {
      const baseUrl = this.store.getServerUrl();
      for (const item of queue) {
        const photo = this.store.readPhoto(item);
        const res = await this.api.syncReport(baseUrl, session.token, item, photo, this.store.deviceId);
        const base = { type: 'item', report_id: item.report_id, status: res.status };

        if (res.networkError) {                         // connection lost mid-sync: keep everything, stop
          this.store.markAttempt(item.report_id, 'Network error');
          summary.stopped = 'offline';
          this.onProgress({ ...base, result: 'retry', message: 'Connection lost.' });
          break;
        }
        if (res.status === 401) {                       // token expired: keep queue, ask for login
          this.store.clearSession();
          summary.stopped = 'login-required';
          this.onProgress({ ...base, result: 'retry', message: 'Session expired. Please log in again.' });
          break;
        }
        if (res.status === 200 || res.status === 201) {
          this.store.markSynced(item.report_id);
          summary.synced++;
          this.onProgress({ ...base, result: 'synced', server_report_id: res.data.server_report_id });
        } else if (res.status === 409) {                // already on the server from an earlier attempt
          this.store.markSynced(item.report_id);
          summary.duplicates++;
          this.onProgress({ ...base, result: 'duplicate', message: 'Already on the server.' });
        } else if (res.status === 400) {                // will never succeed as-is: park it for the user
          this.store.markRejected(item.report_id, res.data.message);
          summary.rejected++;
          this.onProgress({ ...base, result: 'rejected', message: res.data.message || 'Invalid report.' });
        } else {                                        // 5xx etc.: retry on the next sync
          this.store.markAttempt(item.report_id, res.data.message || 'Server error ' + res.status);
          summary.failed++;
          this.onProgress({ ...base, result: 'failed', message: res.data.message || 'Server error ' + res.status });
        }
        this.logger.log('sync.item', { report_id: item.report_id, http: res.status });
      }
    } finally {
      this.running = false;
    }
    this.logger.log('sync.done', summary, summary.failed || summary.rejected || summary.stopped ? 'WARN' : 'INFO');
    this.onProgress({ type: 'done', summary });
    return { ok: true, summary };
  }
}

module.exports = { SyncService };
