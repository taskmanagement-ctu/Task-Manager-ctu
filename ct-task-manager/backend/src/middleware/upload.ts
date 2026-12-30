import multer from 'multer';
import path from 'path';

/**
 * Multer configuration for file uploads.
 * Files are stored in memory (buffer) for processing.
 */
const storage = multer.memoryStorage();

const fileFilter = (
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) => {
  const ext = path.extname(file.originalname).toLowerCase();
  const allowedExtensions = ['.xlsx', '.csv'];

  if (allowedExtensions.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error('Only .xlsx and .csv files are allowed'));
  }
};

export const MAX_UPLOAD_FILE_SIZE_MB = 2;
export const MAX_UPLOAD_FILE_SIZE_BYTES = MAX_UPLOAD_FILE_SIZE_MB * 1024 * 1024;

export const uploadFile = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_UPLOAD_FILE_SIZE_BYTES, // Strict 2MB limit for all files
  },
});

export const uploadAny = multer({
  storage,
  limits: {
    fileSize: MAX_UPLOAD_FILE_SIZE_BYTES, // Strict 2MB limit for all files
  },
});
