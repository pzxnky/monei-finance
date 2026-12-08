'use strict';
// Local OCR with tesseract.js. Language data ships in node_modules (@tesseract.js-data/eng),
// so nothing is downloaded and no image leaves the computer.
const path = require('node:path');
const fs = require('node:fs');

class OCR {
  constructor(dataDir) {
    this.cacheDir = path.join(dataDir, 'ocr-cache');
    fs.mkdirSync(this.cacheDir, { recursive: true });
    this.langPath = path.dirname(require.resolve('@tesseract.js-data/eng/package.json')) + '/4.0.0_best_int';
    this.worker = null; this.queue = Promise.resolve(); this.idleTimer = null;
  }
  async getWorker() {
    if (!this.worker) {
      const { createWorker } = require('tesseract.js');
      this.worker = createWorker('eng', 1, { langPath: this.langPath, cachePath: this.cacheDir, gzip: true, logger: () => {}, errorHandler: () => {} });
    }
    return this.worker;
  }
  /** Recognize text in an image file. Calls are serialized; the worker is closed after 2 idle minutes. */
  recognize(file) {
    const run = async () => {
      clearTimeout(this.idleTimer);
      const w = await this.getWorker();
      const { data } = await w.recognize(file);
      this.idleTimer = setTimeout(() => this.close(), 120000);
      this.idleTimer.unref?.();
      return { text: data.text || '', confidence: data.confidence };
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
  async close() {
    const w = this.worker; this.worker = null;
    if (w) { try { await (await w).terminate(); } catch { /* ignore */ } }
  }
}
module.exports = { OCR };
