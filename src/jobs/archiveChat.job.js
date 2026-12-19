'use strict';

const { CronJob } = require('cron');

/**
 * Default archive schedule: every day at midnight (seconds, minutes, hours).
 */
const DEFAULT_CRON = '0 0 0 * * *';

/**
 * Default archive timezone.
 */
const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/**
 * Create and start the scheduled chat-archiving job.
 *
 * @param {Object} store - the Cove store
 * @param {{cron?: string, timezone?: string}} [options]
 * @returns {import('cron').CronJob}
 */
function createArchiveJob(store, options = {}) {
  // Ensure ArchivedChat table exists on job initialization
  store.ensureArchivedChatTable();

  const expression = options.cron || process.env.CHAT_ARCHIVE_CRON || DEFAULT_CRON;
  const timezone = options.timezone || process.env.CHAT_ARCHIVE_TIMEZONE || DEFAULT_TIMEZONE;

  const onTick = async function () {
    try {
      const result = await store.archiveElapsedMessages();
      if (result && result.archivedCount > 0) {
        console.log(
          '[archiveChat] Archived ' + result.archivedCount + ' message(s) older than '
          + result.retentionHours + 'h (cutoff ' + result.cutoff + ')'
        );
      }
    } catch (error) {
      console.error('[archiveChat] Job failed:', error.message);
    }
  };

  let job;
  try {
    job = CronJob.from({ cronTime: expression, onTick, start: false, timeZone: timezone });
  } catch (error) {
    // An invalid schedule or timezone must never stop the server from booting.
    console.error('[archiveChat] Invalid schedule "' + expression + '" (' + timezone + '): ' + error.message);
    job = CronJob.from({ cronTime: DEFAULT_CRON, onTick, start: false, timeZone: DEFAULT_TIMEZONE });
  }

  job.start();
  return job;
}

module.exports = { createArchiveJob, DEFAULT_CRON, DEFAULT_TIMEZONE };
