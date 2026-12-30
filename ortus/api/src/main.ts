import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { carregarEnvLocal, conferirConfiguracao } from './configuracao';

/**
 * O corpo do pedido é lido antes de a rota conferir o login. Por isso o grande
 * é só de quem já entrou: a ficha de um paciente antigo, com odontograma e
 * evoluções, passa de 1 MB. Para os outros, 200 kB bastam (a anamnese por link
 * aceita 64 mil letras).
 */
function lerCorpos(app: NestExpressApplication): void {
  const passes = app.get(JwtService, { strict: false });
  const ehJson = (req: IncomingMessage) => String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json');
  const ehAgente = (req: IncomingMessage) => /^\/(api\/)?agente\/whatsapp(\/|\?)/.test(String(req.url ?? ''));
  const entrou = (req: IncomingMessage) => {
    try {
      // Vencido serve: é a rota que responde que o passe venceu, e a tela troca e repete.
      passes.verify(String(req.headers.authorization ?? '').replace(/^Bearer /, ''), { ignoreExpiration: true });
      return true;
    } catch {
      return false;
    }
  };
  // O auxiliar manda respostas de mídia/lista do WhatsApp sem cookie de login; o corpo é do túnel, não do navegador.
  app.useBodyParser('json', { limit: '20mb', type: (req: IncomingMessage) => ehJson(req) && ehAgente(req) });
  app.useBodyParser('json', { limit: '200kb', type: (req: IncomingMessage) => ehJson(req) && !ehAgente(req) && !entrou(req) });
  app.useBodyParser('json', { limit: '6mb', type: (req: IncomingMessage) => ehJson(req) && !ehAgente(req) && entrou(req) });
}

async function subir(): Promise<void> {
  carregarEnvLocal();
  const problemas = conferirConfiguracao();
  if (problemas.length) throw new Error(`Configuração incompleta:\n  - ${problemas.join('\n  - ')}`);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: new ConsoleLogger({ prefix: 'Ortus', logLevels: ['log', 'warn', 'error', 'fatal'], colors: process.stdout.isTTY === true }),
  });
  app.setGlobalPrefix('api');
  // Atrás do Nginx, na mesma máquina.
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  // Dado de clínica não fica guardado no caminho. Rota de arquivo diz o próprio prazo.
  app.set('etag', false);
  app.use((_req: Request, res: Response, seguir: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    seguir();
  });
  // Só JSON e imagem: a política de conteúdo das páginas é a do Next.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } }));
  lerCorpos(app);
  app.enableShutdownHooks();

  const porta = Number(process.env.API_PORT || 3510);
  await app.listen(porta, process.env.API_HOST || '127.0.0.1');
  new Logger('API').log(`no ar em http://127.0.0.1:${porta}/api`);
}

subir().catch((erro: Error) => {
  new Logger('API').fatal(erro.message);
  process.exit(1);
});
