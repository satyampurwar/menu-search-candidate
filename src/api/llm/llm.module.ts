import { Inject, Injectable, Module } from '@nestjs/common';
import type { AppConfig } from '../../core/config.js';
import { ask, type AskEvent } from '../../core/llm/answer.js';
import { OpenRouterChat, type ChatClient } from '../../core/llm/openrouterChat.js';
import type { RetrieveOptions } from '../../core/retrieval/retrieve.js';
import { RetrievalModule, RetrievalService } from '../retrieval/retrieval.module.js';
import { APP_CONFIG, CHAT_CLIENT } from '../tokens.js';

@Injectable()
export class AnswerService {
  constructor(
    @Inject(RetrievalService) private readonly retrieval: RetrievalService,
    @Inject(CHAT_CLIENT) private readonly chat: ChatClient,
  ) {}

  ask(tenantId: string, question: string, opts: RetrieveOptions): AsyncGenerator<AskEvent> {
    return ask({ ...this.retrieval.deps, chat: this.chat }, tenantId, question, opts);
  }
}

@Module({
  imports: [RetrievalModule],
  providers: [
    { provide: CHAT_CLIENT, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => new OpenRouterChat(cfg) },
    AnswerService,
  ],
  exports: [AnswerService],
})
export class LlmModule {}
