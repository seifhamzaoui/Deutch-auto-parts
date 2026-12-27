import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { resolve } from 'node:path';
import { AppModule } from './app.module';
import { createBackup } from './backup';
import { localBackupDir } from './settings.controller';
import { LocalPostgres, migrate } from './postgres';

const env = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`Variable manquante : ${name}`);
  return v;
};

async function main() {
  const pg = new LocalPostgres(env('DAP_PG_BIN'), env('DAP_DATA_DIR'), Number(process.env.DAP_PG_PORT ?? 5433));
  let app: NestExpressApplication | undefined;
  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    await app?.close().catch(console.error);
    await pg.stop().catch(console.error);
    process.exit(code);
  };
  // Le processus parent (logiciel PC) demande l'arrêt, ou s'est arrêté brutalement.
  if (process.send) {
    process.on('message', (m) => { if (m === 'shutdown') void stop(); });
    process.on('disconnect', () => void stop());
  }
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());

  try {
    process.env.DATABASE_URL = await pg.start();
    await migrate(process.env.DATABASE_URL, process.env.DAP_MIGRATIONS ?? resolve(__dirname, '../prisma/migrations'),
      // Sauvegarde automatique avant toute mise à jour de la base
      () => createBackup(process.env.DATABASE_URL!, localBackupDir(), 'avantmaj'));

    app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'], forceCloseConnections: true });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useBodyParser('json', { limit: '2mb' });
    app.disable('x-powered-by');
    // Interface pour les téléphones ; les PC utilisent celle incluse dans le logiciel.
    app.useStaticAssets(process.env.DAP_WEB ?? resolve(__dirname, '../../web/dist'));
    const port = Number(process.env.PORT ?? 3000);
    await app.listen(port, '0.0.0.0');
    console.log(`Serveur Deutsch Auto Parts : http://localhost:${port}`);
    process.send?.({ type: 'ready' });
  } catch (e) {
    console.error(e);
    const { code, message } = e as NodeJS.ErrnoException;
    const portTaken = (code === 'EADDRINUSE' || code === 'EACCES') && message.startsWith('listen');
    process.send?.({
      type: 'error',
      message: portTaken ? `Le port ${process.env.PORT ?? 3000} est déjà utilisé par un autre logiciel de ce PC. Fermez-le puis réessayez.` : message,
    });
    await stop(1);
  }
}
void main();
