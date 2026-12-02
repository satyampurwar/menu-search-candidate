import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/api/app.module.js';
import { configureApp } from '../../src/api/app.setup.js';
import { CHAT_CLIENT, EMBEDDER } from '../../src/api/tokens.js';
import { UpstreamError, type Embedder } from '../../src/core/embeddings/embedder.js';
import type { ChatClient, ChatEvent } from '../../src/core/llm/openrouterChat.js';

/**
 * Runs the real Nest app against the local, ingested database. OpenRouter is
 * replaced by fakes: the embedder is "down" (exercises the lexical fallback)
 * and the chat model echoes a fixed cited answer.
 */
const downEmbedder: Embedder = {
  modelTag: 'openai/text-embedding-3-small@512',
  dimensions: 512,
  embed: async () => {
    throw new UpstreamError('embeddings unavailable in tests');
  },
};
const fakeChat: ChatClient = {
  async *stream(): AsyncGenerator<ChatEvent> {
    yield { type: 'token', text: 'Try the first place ' };
    yield { type: 'token', text: '[R1].' };
    yield { type: 'done', model: 'fake/model', usage: { promptTokens: 1, completionTokens: 2, costUsd: 0 }, finishReason: 'stop' };
  },
};

let app: NestExpressApplication;

before(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(EMBEDDER)
    .useValue(downEmbedder)
    .overrideProvider(CHAT_CLIENT)
    .useValue(fakeChat)
    .compile();
  app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ logger: false }));
  await app.init();
});

after(async () => {
  await app?.close();
});

describe('API', () => {
  it('lists only the tenants a user belongs to', async () => {
    const demo = await request(app.getHttpServer()).get('/api/tenants').set('x-user-id', 'usr_demo').expect(200);
    assert.deepEqual(demo.body.tenants.map((t: { id: string }) => t.id).sort(), ['loc_lumen', 'loc_meridian']);

    const alex = await request(app.getHttpServer()).get('/api/tenants').set('x-user-id', 'usr_alex').expect(200);
    assert.deepEqual(alex.body.tenants.map((t: { id: string }) => t.id), ['loc_meridian']);
  });

  it('rejects missing users, foreign tenants and invalid bodies', async () => {
    const server = app.getHttpServer();
    await request(server).get('/api/tenants').expect(401);
    await request(server).post('/api/search').set('x-user-id', 'usr_alex').send({ tenantId: 'loc_lumen', query: 'tacos' }).expect(403);
    await request(server).post('/api/search').set('x-user-id', 'usr_demo').send({ tenantId: 'loc_lumen', query: '' }).expect(400);
  });

  it('falls back to lexical retrieval when a query cannot be embedded', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/search')
      .set('x-user-id', 'usr_demo')
      .send({ tenantId: 'loc_lumen', query: `carnitas e2e${Date.now()}` })
      .expect(200);
    assert.equal(res.body.degraded, true);
  });

  it('enforces dish price caps from structured data', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/search')
      .set('x-user-id', 'usr_demo')
      .send({ tenantId: 'loc_lumen', query: 'tacos under $5', at: '2026-03-12T19:30:00-07:00' })
      .expect(200);
    assert.ok(res.body.results.length > 0);
    for (const r of res.body.results) {
      for (const item of r.items) assert.ok(item.priceCents <= 500, `${item.name} costs ${item.priceCents}`);
    }
  });

  it('streams results, tokens and a cited answer over SSE', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/ask')
      .set('x-user-id', 'usr_demo')
      .send({ tenantId: 'loc_meridian', query: 'oysters', at: '2026-03-12T19:30:00-07:00' })
      .buffer(true)
      .parse((r, cb) => {
        let body = '';
        r.on('data', (c: Buffer) => (body += c.toString()));
        r.on('end', () => cb(null, body));
      })
      .expect(200);
    const events = String(res.body)
      .split('\n\n')
      .filter(Boolean)
      .map((frame) => ({
        event: /^event: (.+)$/m.exec(frame)?.[1],
        data: JSON.parse(/^data: (.+)$/m.exec(frame)?.[1] ?? 'null'),
      }));
    assert.deepEqual([...new Set(events.map((e) => e.event))], ['results', 'token', 'done']);
    const done = events.at(-1)!.data;
    assert.equal(done.answer, 'Try the first place [R1].');
    assert.equal(done.citations.length, 1);
    assert.equal(done.citations[0].ref, 'R1');
  });
});
