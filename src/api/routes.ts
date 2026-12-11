import express, { NextFunction, Request, Response } from 'express';
import { ApiError, BillingService } from './BillingService';
import { verify } from './signature';

export function createApp(service: BillingService, webhookSecret: string) {
  const app = express();

  // Webhook route needs the raw bytes for HMAC verification, so it is registered before json().
  app.post('/webhooks/payment-provider', express.raw({ type: '*/*' }), (req: Request, res: Response, next: NextFunction) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      if (!verify(raw, req.header('X-Provider-Signature'), webhookSecret)) {
        throw new ApiError(401, 'invalid_signature', 'Signature verification failed');
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new ApiError(400, 'malformed_payload', 'Body is not valid JSON');
      }
      res.status(200).json(service.handleWebhook(payload));
    } catch (e) {
      next(e);
    }
  });

  app.use(express.json());

  const wrap = (fn: (req: Request, res: Response) => Promise<void> | void) =>
    (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

  app.post('/subscriptions', wrap(async (req, res) => {
    res.status(201).json(await service.createSubscription(req.body));
  }));
  app.get('/subscriptions/:id', wrap((req, res) => {
    res.json(service.getSubscription(req.params.id));
  }));
  app.post('/subscriptions/:id/cancel', wrap((req, res) => {
    res.json(service.cancel(req.params.id));
  }));
  app.post('/subscriptions/:id/trial-end', wrap(async (req, res) => {
    res.json(await service.endTrial(req.params.id));
  }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ApiError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
    } else if ((err as any)?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'malformed_payload', message: 'Invalid JSON' } });
    } else {
      res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected error' } });
    }
  });

  return app;
}
