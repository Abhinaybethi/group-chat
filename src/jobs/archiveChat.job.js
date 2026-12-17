'use strict';

const DatabaseSync = require('node:sqlite').DatabaseSync;
const cron = require('cron').CronJob;

function createArchiveJob(store) {
  // Ensure ArchivedChat table exists on job initialization
  store.ensureArchivedChatTable();

  const job = new cron.CronJob('0 0 0 * * Asia/Kolkata', async function() {
    try {
      await store.archiveElapsedMessages();
    } catch (error) {
      console.error('[archiveChat] Job failed:', error.message);
    }
  });

  job.start();
  return job;
}

module.exports = { createArchiveJob };