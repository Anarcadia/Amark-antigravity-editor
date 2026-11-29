#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const releaseDir = path.join(rootDir, 'release');
const latestPath = path.join(releaseDir, 'latest.json');

if (!fs.existsSync(latestPath)) {
  console.error('[release:r2] Missing release/latest.json. Run `pnpm run release:pack` first.');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(latestPath, 'utf8'));

function resolvePicgoBaseDir() {
  if (process.env.PICGO_HOME && fs.existsSync(process.env.PICGO_HOME)) {
    return process.env.PICGO_HOME;
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'picgo');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'picgo');
  }
  return path.join(os.homedir(), '.picgo');
}

const picgoBase = resolvePicgoBaseDir();
const picgoDataPath = path.join(picgoBase, 'data.json');
const picgoNodeModules = path.join(picgoBase, 'node_modules');

if (!fs.existsSync(picgoDataPath) || !fs.existsSync(picgoNodeModules)) {
  console.error(`[release:r2] Local PicGo S3 configuration not found under ${picgoBase}`);
  process.exit(1);
}

const picgoData = JSON.parse(fs.readFileSync(picgoDataPath, 'utf8'));
const s3Cfg = picgoData?.picBed?.['aws-s3'];
if (!s3Cfg?.bucketName) {
  console.error('[release:r2] Missing picBed["aws-s3"] configuration in PicGo data.json');
  process.exit(1);
}

const req = createRequire(import.meta.url);
const { S3Client, PutObjectCommand } = req(path.join(picgoNodeModules, '@aws-sdk/client-s3'));
const directClient = new S3Client({
  region: s3Cfg.region || 'auto',
  endpoint: s3Cfg.endpoint,
  forcePathStyle: Boolean(s3Cfg.pathStyleAccess),
  maxAttempts: 4,
  credentials: {
    accessKeyId: s3Cfg.accessKeyID,
    secretAccessKey: s3Cfg.secretAccessKey,
  },
});
const urlPrefix = (s3Cfg.urlPrefix || 'https://img.chuanban.cc').replace(/\/+$/, '');

// Upload immutable archives FIRST, then `latest.json` LAST so readers never observe a dangling manifest
const uploads = [
  {
    localFile: path.join(releaseDir, manifest.updateBundle.filename),
    r2Key: `plugins/amark/${manifest.updateBundle.filename}`,
    contentType: 'application/gzip',
    cacheControl: 'public, max-age=31536000, immutable',
  },
  {
    localFile: path.join(releaseDir, manifest.fullBundle.filename),
    r2Key: `plugins/amark/${manifest.fullBundle.filename}`,
    contentType: 'application/zip',
    cacheControl: 'public, max-age=31536000, immutable',
  },
  {
    localFile: latestPath,
    r2Key: 'plugins/amark/latest.json',
    contentType: 'application/json; charset=utf-8',
    cacheControl: 'no-cache, max-age=60',
  },
];

for (const item of uploads) {
  const body = fs.readFileSync(item.localFile);
  await directClient.send(
    new PutObjectCommand({
      Bucket: s3Cfg.bucketName,
      Key: item.r2Key,
      Body: body,
      ContentType: item.contentType,
      CacheControl: item.cacheControl,
      ACL: s3Cfg.acl || 'public-read',
    })
  );
  console.log(`[release:r2] ✅ Uploaded ${urlPrefix}/${item.r2Key} (${body.byteLength} bytes)`);
}
