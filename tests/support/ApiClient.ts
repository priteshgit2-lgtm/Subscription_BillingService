import request from 'supertest';
import type { Express } from 'express';
import { SIGNATURE_HEADER, sign } from '../../src/api/signature';

export interface ApiResponse<T = any> { status: number; body: T }

// Typed client: keeps HTTP details out of the specs.
export class ApiClient {
  constructor(private app: Express) {}

  private wrap(res: request.Response): ApiResponse { return { status: res.status, body: res.body }; }

  async createSubscription(payload: unknown): Promise<ApiResponse> {
    return this.wrap(await request(this.app).post('/subscriptions').send(payload as object));
  }
  async getSubscription(id: string): Promise<ApiResponse> {
    return this.wrap(await request(this.app).get(`/subscriptions/${id}`));
  }
  async cancel(id: string): Promise<ApiResponse> {
    return this.wrap(await request(this.app).post(`/subscriptions/${id}/cancel`));
  }
  async endTrial(id: string): Promise<ApiResponse> {
    return this.wrap(await request(this.app).post(`/subscriptions/${id}/trial-end`));
  }
  async postRawWebhook(rawBody: string, signature?: string): Promise<ApiResponse> {
    const req = request(this.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json');
    if (signature !== undefined) req.set(SIGNATURE_HEADER, signature);
    return this.wrap(await req.send(rawBody));
  }
}

// Constructs signed, forged and malformed webhook deliveries.
export class WebhookSimulator {
  constructor(private client: ApiClient, private secret: string) {}

  deliver(payload: object) {
    const raw = JSON.stringify(payload);
    return this.client.postRawWebhook(raw, sign(raw, this.secret));
  }
  deliverWithBadSignature(payload: object) {
    return this.client.postRawWebhook(JSON.stringify(payload), sign('tampered', this.secret));
  }
  deliverUnsigned(payload: object) {
    return this.client.postRawWebhook(JSON.stringify(payload));
  }
  deliverSignedMalformedJson() {
    const raw = '{"event_id": "evt_1", ';
    return this.client.postRawWebhook(raw, sign(raw, this.secret));
  }
}
