const crypto = require('crypto');
const fs = require('fs');
const multer = require('multer');
const config = require('./config');

const ALLOWED = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

function makeUploader(dir) {
  return multer({
    storage: multer.diskStorage({
      destination: dir,
      filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + ALLOWED[file.mimetype]),
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 30 },
    fileFilter: (req, file, cb) => {
      if (!ALLOWED[file.mimetype]) {
        const err = new Error('Format non accepté : JPG, PNG ou WEBP uniquement (5 Mo max).');
        err.status = 400;
        return cb(err);
      }
      cb(null, true);
    },
  });
}

/** Vérifie la signature binaire du fichier (on ne se fie pas au type déclaré par le navigateur). */
function isRealImage(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(12);
  fs.readSync(fd, buf, 0, 12, 0);
  fs.closeSync(fd);
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp = buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
  return jpg || png || webp;
}

function validateUploaded(file) {
  if (!file) return true;
  if (isRealImage(file.path)) return true;
  fs.unlink(file.path, () => {});
  return false;
}

module.exports = {
  productUpload: makeUploader(config.productUploads),
  chatUpload: makeUploader(config.chatUploads),
  validateUploaded,
};
